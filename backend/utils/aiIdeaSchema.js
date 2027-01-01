const {z} = require("zod");

const text = (max) => z.string().trim().min(1).max(max);
const list = (item) => z.array(item).min(1).max(10);

// category is optional 
// a missing, null or blank value falls back to the default in the route.

const ideaRequestSchema = z.object({
    topic: z
        .string({
            required_error: "Topic or theme is required.",
            invalid_type_error: "Topic must be a string.",
        })
        .trim()
        .min(1, "Topic or theme is required")
        .max(200, "Topic cannot exceed 200 chracters."),
        
        category: z
            .string({ invalid_type_error: "Category must be a string."})
            .trim()
            .max(100, "Category cannot exceed 100 chracters.")
            .nullish(),
});

//Mirros the JSON format in the system prompt.

const blueprintSchema = z.object({
    title: text(200),
    tagline: text(300),
    description: text(2000),
    suggestedCategory: text(100),
    tracks: list(
        z.object({
            name: text(200),
            problemStatement: text(2000),
            techStack: list(text(100)),
        }).strict()
    ),
    recommendedPrizes: list(text(300)),
    proTips: list(text(1000)),
}).strict();

/**
 * Reads and validates the blueprint in a chat completion response.
 * Never throws for bad provider output. `reason` is safe to log: it holds
 * field paths and error codes, never the provider's text.
 */

function parseBlueprintResponse(aiResponse){
    const content = aiResponse?.choices?.[0]?.message?.content;
    if(typeof content !== "string" || !content.trim()){
        return{ ok: false , reason: "missing content"};
    }
    const cleaned = content
            .trim()
            .replace(/^```(?:json)?\s*/i, "")
            .replace(/\s*```$/, "");

    
    let parsed;
    try{
        parsed = JSON.parse(cleaned);

    } catch {
        return {ok: false, reason: "invalid JSON"};
    }

    const result = blueprintSchema.safeParse(parsed);
    if(!result.success){
        const issues = result.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.code}`)
        .join(", ");
        return {ok: false, reason: `schema mismatch (${issues})`};
    }
    return{ok:true , idea: result.data};
}
module.exports = { ideaRequestSchema, blueprintSchema, parseBlueprintResponse };