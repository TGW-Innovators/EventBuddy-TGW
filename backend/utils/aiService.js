const openRouterClient = require("./openRouterClient");
const { AI_MAX_TOKENS, AI_SHORTLIST_BATCH_SIZE, validateShortlistBatchSize } = require("./aiConfig");
const { z } = require("zod");

// Max characters of extracted text to send to AI (~12,500 tokens at 4 chars/token)
const MAX_EXTRACT_CHARS = 50000;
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
    const criteriaSection = evaluationCriteria.length > 0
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
   * and the structured OpenRouter details. Fetches event's custom rubric if defined.
   */
  async evaluateSubmission(submission, trackName = "General") {
    const text = submission.extractedText || "";

    // Fetch custom evaluation criteria from the event (D2)
    let evaluationCriteria = [];
    if (submission.event) {
      try {
        const Event = require("../models/Event");
        const ev = await Event.findById(submission.event).select("evaluationCriteria");
        if (ev?.evaluationCriteria?.length > 0) {
          evaluationCriteria = ev.evaluationCriteria;
        }
      } catch (_) { /* ignore — fallback to default */ }
    }

    const analysis = await this.evaluateSubmissionText(
      text,
      submission.projectTitle,
      submission.projectDescription,
      trackName,
      evaluationCriteria
    );

    return {
      success: true,
      score: analysis.overallScore * 10, // scale 1-10 to 10-100 for legacy compatibility
      feedback: analysis.summary,
      domains: {
        technical: analysis.technicalScore * 10,
        design: analysis.designScore * 10,
        viability: analysis.viabilityScore * 10
      },
      aiAnalysis: {
        ...analysis,
        screenedAt: new Date()
      }
    };
  }

  /**
   * Formats a submission for prompt-based shortlisting with strict truncation limits.
   */
  _formatShortlistSubmission(sub) {
    const MAX_TITLE_CHARS = 80;
    const MAX_DESC_CHARS = 200;
    const MAX_SUMMARY_CHARS = 250;
    return {
      id: sub._id.toString(),
      title: (sub.projectTitle || "").substring(0, MAX_TITLE_CHARS),
      description: (sub.projectDescription || "").substring(0, MAX_DESC_CHARS),
      technicalScore: sub.aiAnalysis?.technicalScore ?? (Number.isFinite(sub.aiDomains?.technical) ? sub.aiDomains.technical / 10 : 5),
      designScore: sub.aiAnalysis?.designScore ?? (Number.isFinite(sub.aiDomains?.design) ? sub.aiDomains.design / 10 : 5),
      viabilityScore: sub.aiAnalysis?.viabilityScore ?? (Number.isFinite(sub.aiDomains?.viability) ? sub.aiDomains.viability / 10 : 5),
      overallScore: sub.aiAnalysis?.overallScore ?? (Number.isFinite(sub.aiScore) ? sub.aiScore / 10 : 5),
      domain: (sub.aiAnalysis?.domain || "General").substring(0, 50),
      summary: (sub.aiAnalysis?.summary || sub.projectDescription || "").substring(0, MAX_SUMMARY_CHARS)
    };
  }

  _getShortlistSystemPrompt() {
    return `You are an expert hackathon administrator. You are given a list of project submissions and a natural language criteria prompt.
Your task is to filter, rank, and select the projects that match the criteria.
Return a raw JSON object (no markdown, no code blocks) matching this exact format:
{
  "shortlistedIds": ["<id 1>", "<id 2>"],
  "rationale": "<general selection rationale explanation string>"
}`;
  }

  /**
   * Estimates total input + output tokens across all batches for shortlisting quota reservation.
   */
  estimateShortlistTokens(submissions, prompt) {
    if (!Array.isArray(submissions) || submissions.length === 0) {
      return { batchCount: 0, estimatedInputTokens: 0, estimatedOutputTokens: 0, estimatedTotalTokens: 0 };
    }
    const BATCH_SIZE = parseInt(process.env.AI_SHORTLIST_BATCH_SIZE, 10) || 5;
    const systemPrompt = this._getShortlistSystemPrompt();
    const maxOutputPerBatch = Math.min(AI_MAX_TOKENS, 512);
    let batchCount = 0;
    let estimatedInputTokens = 0;

    for (let batchStart = 0; batchStart < submissions.length; batchStart += BATCH_SIZE) {
      batchCount += 1;
      const batch = submissions.slice(batchStart, batchStart + BATCH_SIZE);
      const formattedBatch = batch.map((sub) => this._formatShortlistSubmission(sub));
      const userPrompt = `Organizer criteria prompt: "${prompt}"\n\nProject Submissions (batch ${batchCount}):\n${JSON.stringify(formattedBatch)}`;
      estimatedInputTokens += Math.max(1, Math.ceil((systemPrompt.length + userPrompt.length) / 4));
    }

    const estimatedOutputTokens = batchCount * maxOutputPerBatch;
    return {
      batchCount,
      estimatedInputTokens,
      estimatedOutputTokens,
      estimatedTotalTokens: estimatedInputTokens + estimatedOutputTokens,
    };
  }

  /**
   * Generates a shortlist of submissions for an event based on an organizer's text prompt.
   * Sends the prompt and submission summaries to OpenRouter for criteria extraction and filtering.
   * Processes submissions in batches to avoid context window overflow.
   * @param {Array} submissions - List of submissions with populated scores and tracks
   * @param {String} prompt - Natural language prompt (e.g., "shortlist ML projects with score > 8")
   * @param {Object} options - Optional hooks ({ onProviderResponse })
   * @returns {Object} List of shortlisted IDs and selection rationale
   */
  async generateShortlistFromPrompt(submissions, prompt, options = {}) {
    // Batch size — max 5 submissions per LLM call to prevent token exhaustion and rate limits
    const BATCH_SIZE = parseInt(process.env.AI_SHORTLIST_BATCH_SIZE, 10) || 5;
    const systemPrompt = this._getShortlistSystemPrompt();
    const onProviderResponse = typeof options.onProviderResponse === "function"
      ? options.onProviderResponse
      : null;

    const allShortlistedIds = [];
    const rationaleLines = [];

    // Split into batches
    for (let batchStart = 0; batchStart < submissions.length; batchStart += BATCH_SIZE) {
      const batchNumber = Math.floor(batchStart / BATCH_SIZE) + 1;
      const batch = submissions.slice(batchStart, batchStart + BATCH_SIZE);
      const formattedBatch = batch.map((sub) => this._formatShortlistSubmission(sub));

      const userPrompt = `Organizer criteria prompt: "${prompt}"\n\nProject Submissions (batch ${batchNumber}):\n${JSON.stringify(formattedBatch)}`;
      const fallbackInputTokens = Math.max(1, Math.ceil((systemPrompt.length + userPrompt.length) / 4));

      const promptCharCount = Math.trunc(Number(userPrompt.length) || 0);
      console.log("[AI Shortlist] Processing batch %d — %d submissions, prompt chars: %d", batchNumber, batch.length, promptCharCount);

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
            { code: "AI_PROVIDER_RATE_LIMIT", statusCode: 429 }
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

      if (onProviderResponse) {
        onProviderResponse(response, fallbackInputTokens);
      }

      const content = response.choices[0].message.content;
      const cleanedJson = content.replace(/^```json\s*/i, "").replace(/```$/, "").trim();
      const result = JSON.parse(cleanedJson);

      if (Array.isArray(result.shortlistedIds)) {
        allShortlistedIds.push(...result.shortlistedIds);
      }
      if (result.rationale) {
        rationaleLines.push(result.rationale);
      }
    }

    return {
      shortlistedIds: allShortlistedIds,
      rationale: rationaleLines.join(" | ") || "AI shortlisting complete.",
      totalCount: allShortlistedIds.length
    };
  }
}

const aiService = new AIService();
aiService.AIService = AIService;
aiService.validateEvaluationResponse = validateEvaluationResponse;
aiService.evaluationResponseSchema = evaluationResponseSchema;

module.exports = aiService;
