const express = require("express");
const router = express.Router();
const Form = require("../models/Form");
const FormResponse = require("../models/FormResponse");
const Event = require("../models/Event");
const openRouterClient = require("../utils/openRouterClient");
const { protect, authorize } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const { z } = require("zod");
const { AI_MAX_TOKENS } = require("../utils/aiConfig");
const emailService = require("../utils/emailService");

// Zod schema for generating a form
const generateFormSchema = z.object({
  formType: z.enum(["registration", "mentor", "feedback", "custom"]),
  targetAudience: z.enum(["participants", "mentors", "judges", "public"]),
  prompt: z.string().min(3, "Prompt must be at least 3 characters long")
});

// @route   POST /api/forms/event/:eventId/generate
// @desc    Generate a form structure using AI (Organizer only)
router.post("/event/:eventId/generate", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const parseResult = generateFormSchema.safeParse(req.body);
    if (!parseResult.success) {
      const errorMsg = parseResult.error.errors.map(err => err.message).join(", ");
      return next(new AppError(errorMsg, 400));
    }

    const event = await Event.findById(req.params.eventId);
    if (!event) {
      return next(new AppError("Event not found.", 404));
    }

    if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
      return next(new AppError("Not authorized to manage forms for this event.", 403));
    }

    const { formType, targetAudience, prompt } = parseResult.data;

    const systemPrompt = `
You are an expert event organizer. Generate a form structure based on the requirements.
Return a raw JSON object (no markdown code blocks, no backticks, no comments) matching this exact format:
{
  "title": "<form title>",
  "description": "<form description>",
  "fields": [
    {
      "label": "<field label, e.g. T-Shirt Size>",
      "type": "text" | "email" | "dropdown" | "checkbox" | "radio" | "textarea",
      "options": ["<option 1>", "<option 2>"],
      "required": <boolean>,
      "placeholder": "<placeholder text or empty string>"
    }
  ]
}
`;

    const userPrompt = `
Form Type: ${formType}
Target Audience: ${targetAudience}
Event Title: ${event.title}
Key Information Needed: ${prompt}
`;

    let aiResponse;
    try {
      aiResponse = await openRouterClient.chat.completions.create({
        model: "openai/gpt-4o-mini",
        max_tokens: AI_MAX_TOKENS,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt }
        ],
        response_format: { type: "json_object" }
      });
    } catch (aiErr) {
      const status = aiErr?.status || aiErr?.response?.status;
      if (status === 402) return next(new AppError("AI credits exhausted. Please top up your OpenRouter balance.", 402));
      if (status === 429) return next(new AppError("AI rate limit reached. Please try again in a moment.", 429));
      if (aiErr.code === "ECONNABORTED" || aiErr.code === "ETIMEDOUT") return next(new AppError("AI request timed out. Please try again.", 504));
      return next(aiErr);
    }

    const content = aiResponse.choices[0].message.content;
    const cleanedJson = content.replace(/^```json\s*/i, "").replace(/```$/, "").trim();
    const result = JSON.parse(cleanedJson);

    res.status(200).json({
      success: true,
      formStructure: result
    });
  } catch (err) {
    next(err);
  }
});


// @route   POST /api/forms/event/:eventId
// @desc    Save and publish a form (Organizer only)
router.post("/event/:eventId", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const event = await Event.findById(req.params.eventId);
    if (!event) {
      return next(new AppError("Event not found.", 404));
    }

    if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
      return next(new AppError("Not authorized to manage forms for this event.", 403));
    }

    const { title, description, formType, targetAudience, fields, isPublished } = req.body;

    if (!title || !fields || !Array.isArray(fields) || fields.length === 0) {
      return next(new AppError("Form title and fields are required.", 400));
    }

    const form = await Form.create({
      event: event._id,
      title,
      description,
      formType,
      targetAudience,
      fields,
      isPublished
    });

    res.status(201).json({
      success: true,
      message: "Form saved successfully!",
      form
    });
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/forms/event/:eventId
// @desc    Get all forms for an event (Organizer only)
router.get("/event/:eventId", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const event = await Event.findById(req.params.eventId);
    if (!event) {
      return next(new AppError("Event not found.", 404));
    }

    if (req.user.role !== "admin" && event.organizer.toString() !== req.user._id.toString()) {
      return next(new AppError("Not authorized to view forms for this event.", 403));
    }

    const forms = await Form.find({ event: event._id }).sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      forms
    });
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/forms/:formId
// @desc    Get public form structure by ID (Public, no auth needed)
router.get("/:formId", async (req, res, next) => {
  try {
    const form = await Form.findById(req.params.formId).populate("event", "title");
    if (!form) {
      return next(new AppError("Form not found.", 404));
    }

    if (!form.isPublished) {
      return next(new AppError("This form is not currently accepting submissions.", 400));
    }

    res.status(200).json({
      success: true,
      form
    });
  } catch (err) {
    next(err);
  }
});

// @route   POST /api/forms/:formId/respond
// @desc    Submit a response to a form (Public, no auth needed)
router.post("/:formId/respond", async (req, res, next) => {
  try {
    const form = await Form.findById(req.params.formId).populate({
      path: "event",
      populate: { path: "organizer", select: "email title" }
    });
    if (!form) {
      return next(new AppError("Form not found.", 404));
    }

    if (!form.isPublished) {
      return next(new AppError("This form is closed.", 400));
    }

    const { answers } = req.body;
    if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
      return next(new AppError("Response answers must be a valid key-value object.", 400));
    }

    // Basic validation of fields
    for (const field of form.fields) {
      if (field.required && (answers[field.label] === undefined || answers[field.label] === "")) {
        return next(new AppError(`Field '${field.label}' is required.`, 400));
      }
    }

    const response = await FormResponse.create({
      form: form._id,
      answers
    });

    if (form.event && form.event.organizer && form.event.organizer.email) {
      emailService.sendMailHelper({
        to: form.event.organizer.email,
        subject: `New Form Response: ${form.event.title}`,
        text: `Someone submitted a new response to your form: ${form.title}.`
      }).catch(console.error);
    }

    res.status(201).json({
      success: true,
      message: "Form response submitted successfully!",
      response
    });
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/forms/:formId/responses
// @desc    List responses for a form (Organizer only)
router.get("/:formId/responses", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const form = await Form.findById(req.params.formId).populate("event");
    if (!form) {
      return next(new AppError("Form not found.", 404));
    }

    if (req.user.role !== "admin" && form.event.organizer.toString() !== req.user._id.toString()) {
      return next(new AppError("Not authorized to view responses.", 403));
    }

    const responses = await FormResponse.find({ form: form._id }).sort({ submittedAt: -1 });

    res.status(200).json({
      success: true,
      count: responses.length,
      responses
    });
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/forms/:formId/export
// @desc    Export responses as CSV (Organizer only)
router.get("/:formId/export", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const form = await Form.findById(req.params.formId).populate("event");
    if (!form) {
      return next(new AppError("Form not found.", 404));
    }

    if (req.user.role !== "admin" && form.event.organizer.toString() !== req.user._id.toString()) {
      return next(new AppError("Not authorized to export responses.", 403));
    }

    const responses = await FormResponse.find({ form: form._id }).sort({ submittedAt: -1 });

    const fields = form.fields.map(f => f.label);
    
    // Construct header row
    let csvContent = "Response ID,Date Submitted," + fields.map(f => `"${f.replace(/"/g, '""')}"`).join(",") + "\n";

    responses.forEach(resp => {
      let row = `${resp._id},${resp.submittedAt.toISOString()}`;
      fields.forEach(field => {
        const val = resp.answers[field];
        let strVal = "";
        if (val !== undefined && val !== null) {
          if (Array.isArray(val)) {
            strVal = val.join("; ");
          } else {
            strVal = String(val);
          }
        }
        row += `,"${strVal.replace(/"/g, '""')}"`;
      });
      csvContent += row + "\n";
    });

    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename=responses-${req.params.formId}.csv`);
    res.status(200).send(csvContent);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
