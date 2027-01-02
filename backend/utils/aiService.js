const crypto = require("crypto");
const openRouterClient = require("./openRouterClient");
const { AI_MAX_TOKENS, AI_SHORTLIST_BATCH_SIZE, validateShortlistBatchSize } = require("./aiConfig");
const { z } = require("zod");
const { AppError } = require("./errorHandler");
const {
  resolveEvaluationRubric,
  createRubricSnapshot,
} = require("./rubricResolver");

// Max characters of extracted text to send to AI (~12,500 tokens at 4 chars/token)
const MAX_EXTRACT_CHARS = 50000;
const MAX_SHORTLIST_RATIONALE_CHARS = 2000;
const shortlistResponseSchema = z.object({
  shortlistedIds: z.array(
    z.string().regex(/^[0-9a-f]{24}$/i).transform((id) => id.toLowerCase())
  ),
  rationale: z.string().trim().transform((text) => text.slice(0, MAX_SHORTLIST_RATIONALE_CHARS)),
}).strict();

function validateShortlistResponse(content, candidateIds) {
  const invalidResponse = () => new AppError("Invalid AI shortlist response. Please try again.", 502);

  if (typeof content !== "string" || !content.trim()) {
    throw invalidResponse();
  }

  let parsed;
  try {
    parsed = JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim());
  } catch {
    throw invalidResponse();
  }

  const result = shortlistResponseSchema.safeParse(parsed);
  if (!result.success) throw invalidResponse();

  // Reject malformed entries rather than partially applying their shortlist.
  // Well-formed IDs outside the current batch are discarded, and duplicates are removed.
  const allowedIds = new Set(candidateIds);
  const shortlistedIds = [...new Set(result.data.shortlistedIds.filter((id) => allowedIds.has(id)))];

  // An explicit empty list is valid, but an entirely invented selection is not:
  // treating it as empty could reject all eligible submissions on a status update.
  if (result.data.shortlistedIds.length > 0 && shortlistedIds.length === 0) {
    throw invalidResponse();
  }

  return { shortlistedIds, rationale: result.data.rationale };
}

const evaluationResponseSchema = z.object({
  technicalScore: z.number().finite().min(1).max(10),
  designScore: z.number().finite().min(1).max(10),
  viabilityScore: z.number().finite().min(1).max(10),
  noveltyScore: z.number().finite().min(1).max(10),
  overallScore: z.number().finite().min(1).max(10),
  domain: z.string(),
  trackMatch: z.string(),
  summary: z.string(),
  strengths: z.array(z.string()),
  weaknesses: z.array(z.string()),
  shortlistRecommendation: z.boolean(),
  shortlistReason: z.string(),
}).strict();

function validateEvaluationResponse(response) {
  const result = evaluationResponseSchema.safeParse(response);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");

    throw new Error(`Invalid AI evaluation response: ${details}`);
  }

  return result.data;
}

class AIService {
  constructor(shortlistBatchSize = AI_SHORTLIST_BATCH_SIZE) {
    this.shortlistBatchSize = validateShortlistBatchSize(shortlistBatchSize);
  }

  /**
   * Evaluates a project submission deliverable using OpenRouter.
   * @param {String} text - Extracted document text
   * @param {String} projectTitle - Project Title
   * @param {String} projectDescription - Project Description
   * @param {String} trackName - Track associated with the submission
   * @param {Array} evaluationCriteria - Optional custom rubric [{name, weight, description}]
   * @returns {Object} Evaluation report matching database properties
   */
  async evaluateSubmissionText(text, projectTitle, projectDescription, trackName = "General", evaluationCriteria = []) {
    // Build custom rubric section if criteria are provided
    const criteriaSection =
      Array.isArray(evaluationCriteria) && evaluationCriteria.length > 0
        ? `\n\nCustom Evaluation Rubric (use these weights and criteria in your scoring):\n${evaluationCriteria.map(c => `- ${c.name} (${c.weight}% weight): ${c.description || "Evaluate based on name"}`).join("\n")}\n`
        : "";

    // Build prompt with original text; safe version applied before API call
    const prompt = `
Project Title: ${projectTitle}
Project Description: ${projectDescription}
Associated Challenge Track: ${trackName}
${criteriaSection}
Extracted Deliverable Document Text Content:
---
${text || "[No document text extracted]"}
---

You are an expert hackathon judge. Evaluate the project submission above and return a raw JSON object (no markdown blocks, no code blocks, just raw JSON) matching this exact format:
{
  "technicalScore": <number 1-10>,
  "designScore": <number 1-10>,
  "viabilityScore": <number 1-10>,
  "noveltyScore": <number 1-10>,
  "overallScore": <number 1-10>,
  "domain": "<string like 'Machine Learning', 'Web App', 'IoT', 'Blockchain' etc>",
  "trackMatch": "<string details of how it fits the associated track>",
  "summary": "<3-4 sentence summary of the project>",
  "strengths": ["<strength 1>", "<strength 2>"],
  "weaknesses": ["<weakness 1>", "<weakness 2>"],
  "shortlistRecommendation": <boolean>,
  "shortlistReason": "<reasoning detail>"
}
`;

    // Pre-screen extracted text to avoid context window overflow
    const safeText = text && text.length > MAX_EXTRACT_CHARS
      ? text.substring(0, MAX_EXTRACT_CHARS) + "\n\n[Content truncated due to length]"
      : text;

    let response;
    try {
      response = await openRouterClient.chat.completions.create({
        model: "openai/gpt-4o-mini",
        max_tokens: AI_MAX_TOKENS,
        messages: [
          {
            role: "system",
            content: "You are an expert hackathon judge. You must return only a valid, parsable JSON structure matching the user's template exactly, with no additional commentary, text, or markdown code blocks."
          },
          {
            role: "user",
            content: prompt.replace(text || "", safeText || "")
          }
        ],
        response_format: { type: "json_object" }
      });
    } catch (aiErr) {
      const status = aiErr?.status || aiErr?.response?.status;
      if (status === 402) throw Object.assign(new Error("AI credits exhausted. Please top up your OpenRouter balance."), { code: "INSUFFICIENT_CREDITS", statusCode: 402 });
      if (status === 429) throw Object.assign(new Error("AI rate limit reached. Please wait a moment before retrying."), { code: "RATE_LIMIT", statusCode: 429 });
      if (aiErr.code === "ECONNABORTED" || aiErr.code === "ETIMEDOUT") throw Object.assign(new Error("AI request timed out. Please try again."), { code: "TIMEOUT", statusCode: 504 });
      throw aiErr;
    }

    const content = response?.choices?.[0]?.message?.content;

    if (typeof content !== "string" || !content.trim()) {
      throw new Error("Invalid AI evaluation response: missing response content.");
    }

    const cleanedJson = content
      .replace(/^```json\s*/i, "")
      .replace(/```$/, "")
      .trim();

    let parsedResponse;

    try {
      parsedResponse = JSON.parse(cleanedJson);
    } catch (error) {
      throw new Error(
        `Invalid AI evaluation response: malformed JSON. ${error.message}`
      );
    }

    return validateEvaluationResponse(parsedResponse);
  }

  /**
   * Wrapper matching legacy evaluateSubmission calls, returning both the 100-point compatibility fields
   * and the structured OpenRouter details. Resolves rubric using round -> event -> default precedence.
   */
  async evaluateSubmission(submission, trackName = "General") {
    const text = submission.extractedText || "";
    const resolvedRubric = await resolveEvaluationRubric(submission);
    const rubricSnapshot = createRubricSnapshot(resolvedRubric);

    const analysis = await this.evaluateSubmissionText(
      text,
      submission.projectTitle,
      submission.projectDescription,
      trackName,
      resolvedRubric.criteria
    );

    const screenedAt = new Date();
    const screeningRunId = crypto.randomUUID();

    return {
      success: true,
      score: analysis.overallScore * 10, // scale 1-10 to 10-100 for legacy compatibility
      feedback: analysis.summary,
      domains: {
        technical: analysis.technicalScore * 10,
        design: analysis.designScore * 10,
        viability: analysis.viabilityScore * 10
      },
      rubricSnapshot,
      aiAnalysis: {
        ...analysis,
        screenedAt,
        screeningRunId,
        rubricSnapshot,
      }
    };
  }

  /**
   * Generates a shortlist of submissions for an event based on an organizer's text prompt.
   * Sends the prompt and submission summaries to OpenRouter for criteria extraction and filtering.
   * Processes submissions in batches to avoid context window overflow.
   * @param {Array} submissions - List of submissions with populated scores and tracks
   * @param {String} prompt - Natural language prompt (e.g., "shortlist ML projects with score > 8")
   * @returns {Object} List of shortlisted IDs and selection rationale
   */
  async generateShortlistFromPrompt(submissions, prompt) {
    // Per-field truncation limits to keep each submission payload small
    const MAX_TITLE_CHARS = 80;
    const MAX_DESC_CHARS = 200;
    const MAX_SUMMARY_CHARS = 250;
    // Validated at startup/service construction (default: 5, range: 1-20)
    const BATCH_SIZE = this.shortlistBatchSize;

    const formatSub = (sub) => ({
      id: sub._id.toString(),
      title: (sub.projectTitle || "").substring(0, MAX_TITLE_CHARS),
      description: (sub.projectDescription || "").substring(0, MAX_DESC_CHARS),
      technicalScore: sub.aiAnalysis?.technicalScore ?? (Number.isFinite(sub.aiDomains?.technical) ? sub.aiDomains.technical / 10 : 5),
      designScore: sub.aiAnalysis?.designScore ?? (Number.isFinite(sub.aiDomains?.design) ? sub.aiDomains.design / 10 : 5),
      viabilityScore: sub.aiAnalysis?.viabilityScore ?? (Number.isFinite(sub.aiDomains?.viability) ? sub.aiDomains.viability / 10 : 5),
      overallScore: sub.aiAnalysis?.overallScore ?? (Number.isFinite(sub.aiScore) ? sub.aiScore / 10 : 5),
      domain: (sub.aiAnalysis?.domain || "General").substring(0, 50),
      summary: (sub.aiAnalysis?.summary || sub.projectDescription || "").substring(0, MAX_SUMMARY_CHARS)
    });

    const systemPrompt = `You are an expert hackathon administrator. You are given a list of project submissions and a natural language criteria prompt.
Your task is to filter, rank, and select the projects that match the criteria.
Return only IDs from the supplied submissions. Return an empty shortlistedIds array if no projects match.
Return a raw JSON object (no markdown, no code blocks) matching this exact format:
{
  "shortlistedIds": ["<id 1>", "<id 2>"],
  "rationale": "<general selection rationale explanation string>"
}`;

    const allShortlistedIds = new Set();
    const rationaleLines = [];

    // Split into batches
    for (let batchStart = 0; batchStart < submissions.length; batchStart += BATCH_SIZE) {
      const batch = submissions.slice(batchStart, batchStart + BATCH_SIZE);
      const formattedBatch = batch.map(formatSub);

      const userPrompt = `Organizer criteria prompt: "${prompt}"\n\nProject Submissions (batch ${Math.floor(batchStart / BATCH_SIZE) + 1}):\n${JSON.stringify(formattedBatch)}`;

      console.log(`[AI Shortlist] Processing batch ${Math.floor(batchStart / BATCH_SIZE) + 1} — ${batch.length} submissions, prompt chars: ${userPrompt.length}`);

      let response;
      try {
        response = await openRouterClient.chat.completions.create({
          model: "openai/gpt-4o-mini",
          max_tokens: Math.min(AI_MAX_TOKENS, 512), // shortlist output is small JSON — cap at 512 tokens
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt }
          ],
          response_format: { type: "json_object" }
        });
      } catch (aiErr) {
        const status = aiErr?.status || aiErr?.response?.status;
        if (status === 402) {
          throw Object.assign(
            new Error("AI quota exhausted. Please top up your OpenRouter balance and retry the shortlist."),
            { code: "INSUFFICIENT_CREDITS", statusCode: 402 }
          );
        }
        if (status === 429) {
          throw Object.assign(
            new Error("AI rate limit reached. Please wait a moment and try the shortlist again with a smaller set of submissions."),
            { code: "RATE_LIMIT", statusCode: 429 }
          );
        }
        if (aiErr.code === "ECONNABORTED" || aiErr.code === "ETIMEDOUT") {
          throw Object.assign(
            new Error("AI request timed out. Try again or reduce the number of submissions."),
            { code: "TIMEOUT", statusCode: 504 }
          );
        }
        throw aiErr;
      }

      const result = validateShortlistResponse(
        response?.choices?.[0]?.message?.content,
        formattedBatch.map((sub) => sub.id)
      );

      for (const id of result.shortlistedIds) allShortlistedIds.add(id);
      if (result.rationale) {
        rationaleLines.push(result.rationale);
      }
    }

    return {
      shortlistedIds: [...allShortlistedIds],
      rationale: rationaleLines.join(" | ").slice(0, MAX_SHORTLIST_RATIONALE_CHARS) || "AI shortlisting complete.",
      totalCount: allShortlistedIds.size
    };
  }
}

const aiService = new AIService();
aiService.AIService = AIService;
aiService.validateEvaluationResponse = validateEvaluationResponse;
aiService.evaluationResponseSchema = evaluationResponseSchema;

module.exports = aiService;
