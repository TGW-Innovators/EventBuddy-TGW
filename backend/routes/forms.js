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
const { formDefinition } = require("../utils/formDefinition");
const { validateFormAnswers } = require("../utils/formResponseValidation");
const { summarizeFormResponses } = require("../utils/formResponseAnalytics");
const { validateAiFormStructure, INVALID_AI_FORM_MESSAGE } = require("../utils/aiFormValidation");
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
Return a raw JSON object (no markdown code blocks, no backticks, no comments) matching this exact format.
Include 1 to 50 fields with unique labels. Only dropdown, checkbox and radio fields have options (at least one each); other fields use an empty options array.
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

    // Model output is untrusted: only a schema-valid, saveable form structure is returned.
    const validation = validateAiFormStructure(aiResponse?.choices?.[0]?.message?.content);
    if (!validation.success) {
      return next(new AppError(INVALID_AI_FORM_MESSAGE, 502));
    }

    res.status(200).json({
      success: true,
      formStructure: validation.data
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

    const result = formDefinition.safeParse(req.body);
    if (!result.success) return next(new AppError(result.error.issues[0].message, 400));
    const form = await Form.create({ ...result.data, event: event._id });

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

// Answers are keyed by label. Keep the original fields once submissions start.
async function ownedForm(req) {
  const form = await Form.findById(req.params.formId).populate("event", "organizer");
  if (!form?.event) throw new AppError("Form not found.", 404);
  if (req.user.role !== "admin" && String(form.event.organizer) !== String(req.user._id)) {
    throw new AppError("Not authorized to manage forms for this event.", 403);
  }
  return form;
}

router.patch("/:formId", protect, authorize("organizer", "admin"), async (req, res) => {
  const form = await ownedForm(req);
  if (form.archivedAt) throw new AppError("Archived forms cannot be edited.", 409);
  const result = formDefinition.partial().extend({
    version: z.number().int().nonnegative().optional(),
  }).safeParse(req.body);
  if (!result.success) throw new AppError(result.error.issues[0].message, 400);
  const { version, fields, isPublished } = result.data;
  // Keep MongoDB update keys under server control even if the schema grows.
  const changes = {};
  for (const key of ["title", "description", "formType", "targetAudience"]) {
    if (result.data[key] !== undefined) changes[key] = String(result.data[key]);
  }
  if (isPublished !== undefined) changes.isPublished = Boolean(isPublished);
  if (fields) {
    changes.fields = fields.map(field => ({
      label: String(field.label),
      type: String(field.type),
      required: Boolean(field.required),
      placeholder: String(field.placeholder),
      options: field.options.map(option => String(option)),
    }));
  }
  if (!Object.keys(changes).length) throw new AppError("No form changes supplied.", 400);

  if (version !== undefined && version !== form.__v) {
    throw new AppError("Form changed. Refresh before editing again.", 409);
  }
  const filter = { _id: form._id, archivedAt: null, __v: form.__v };
  if (changes.fields) {
    if (form.fieldsLocked || await FormResponse.exists({ form: form._id })) {
      throw new AppError("Fields are locked after submissions start. Create a new form to change questions.", 409);
    }
    filter.fieldsLocked = { $ne: true };
  } else if (changes.isPublished) {
    const checked = formDefinition.shape.fields.safeParse(form.fields);
    if (!checked.success) throw new AppError(checked.error.issues[0].message, 400);
  }

  const updated = await Form.findOneAndUpdate(filter, {
    $set: changes, $inc: { __v: 1 },
  }, { new: true, runValidators: true });
  if (!updated) throw new AppError("Form changed. Refresh before editing again.", 409);
  res.json({ success: true, form: updated });
});

// Soft deletion retains the form and its response/export links for organizers.
router.delete("/:formId", protect, authorize("organizer", "admin"), async (req, res) => {
  const form = await ownedForm(req);
  await Form.updateOne({ _id: form._id, archivedAt: null }, {
    $set: { archivedAt: new Date(), isPublished: false }, $inc: { __v: 1 },
  });
  res.json({ success: true });
});

// @route   GET /api/forms/:formId
// @desc    Get public form structure by ID (Public, no auth needed)
router.get("/:formId", async (req, res, next) => {
  try {
    const form = await Form.findById(req.params.formId).populate("event", "title");
    if (!form) {
      return next(new AppError("Form not found.", 404));
    }

    if (form.archivedAt || !form.isPublished) {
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

    if (form.archivedAt || !form.isPublished) {
      return next(new AppError("This form is closed.", 400));
    }

    const answers = req.body?.answers;
    const validation = validateFormAnswers(form.fields, answers);

    if (!validation.success) {
      return next(new AppError(validation.message, 400));
    }

    // Atomically verify the form is still published and unarchived at commit
    // time even when fields are already locked, preventing responses from
    // slipping through a concurrent close/archive (TOCTOU).
    const commitFilter = form.fieldsLocked
      ? { _id: form._id, isPublished: true, archivedAt: null }
      : { _id: form._id, __v: form.__v, isPublished: true, archivedAt: null };
    const guard = await Form.updateOne(
      commitFilter,
      { $set: { fieldsLocked: true } }
    );
    if (!guard.matchedCount) {
      return next(new AppError("Form changed or closed. Reload before submitting.", 409));
    }

    const response = await FormResponse.create({
      form: form._id,
      answers: validation.data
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

// Keep response pages bounded so the organizer endpoint never returns an
// unbounded response collection.
const DEFAULT_RESPONSE_PAGE_SIZE = 20;
const MAX_RESPONSE_PAGE_SIZE = 100;
const CSV_CURSOR_BATCH_SIZE = 250;

const parsePositiveQueryInteger = (value, fallback) => {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    return fallback;
  }

  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
};

const csvValue = (value) => {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.join("; ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
};

// Prefix formula-like values so spreadsheet applications treat participant input as text.
const sanitizeCsvValue = (value) => {
  const text = csvValue(value);
  return /^[\s\uFEFF]*[=+\-@]/u.test(text) ? "'" + text : text;
};

const csvCell = (value) => `"${sanitizeCsvValue(value).replace(/"/g, '""')}"`;

const csvDate = (value) => {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
};

const waitForDrain = (stream) =>
  new Promise((resolve, reject) => {
    const cleanup = () => {
      stream.removeListener("drain", onDrain);
      stream.removeListener("error", onError);
      stream.removeListener("close", onClose);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const onClose = () => {
      cleanup();
      reject(new Error("CSV client disconnected before export completed."));
    };

    stream.once("drain", onDrain);
    stream.once("error", onError);
    stream.once("close", onClose);
  });

// @route   GET /api/forms/:formId/responses
// @desc    List a bounded page of responses for a form (Organizer only)
router.get("/:formId/responses", protect, authorize("organizer", "admin"), async (req, res, next) => {
  try {
    const form = await Form.findById(req.params.formId).populate("event");
    if (!form) {
      return next(new AppError("Form not found.", 404));
    }

    const eventOrganizerId = form.event?.organizer?._id || form.event?.organizer;
    if (
      req.user.role !== "admin" &&
      (!eventOrganizerId || eventOrganizerId.toString() !== req.user._id.toString())
    ) {
      return next(new AppError("Not authorized to view responses.", 403));
    }

    const page = parsePositiveQueryInteger(req.query.page, 1);
    const requestedLimit = parsePositiveQueryInteger(
      req.query.limit,
      DEFAULT_RESPONSE_PAGE_SIZE
    );
    const limit = Math.min(requestedLimit, MAX_RESPONSE_PAGE_SIZE);
    const skip = (page - 1) * limit;

    // Avoid passing an unsafe offset to MongoDB for excessively large page
    // numbers; these still return a predictable empty page.
    const safeSkip = Number.isSafeInteger(skip) ? skip : Number.MAX_SAFE_INTEGER;

    const [totalCount, responses] = await Promise.all([
      FormResponse.countDocuments({ form: form._id }),
      FormResponse.find({ form: form._id })
        .sort({ submittedAt: -1, _id: -1 })
        .skip(safeSkip)
        .limit(limit)
        .lean(),
    ]);

    res.status(200).json({
      success: true,
      count: totalCount,
      totalCount,
      responses,
      pagination: {
        page,
        currentPage: page,
        limit,
        totalPages: Math.ceil(totalCount / limit),
        totalCount,
      },
    });
  } catch (err) {
    next(err);
  }
});

// @route   GET /api/forms/:formId/analytics
// @desc    Summarize all responses, including archived forms (owner/admin only)
router.get("/:formId/analytics", protect, authorize("organizer", "admin"), async (req, res, next) => {
  let cursor;
  try {
    const form = await ownedForm(req);
    // A bounded cursor keeps memory proportional to the configured form, not
    // the response count. Calculate totals from the same scan as distributions.
    cursor = FormResponse.find({ form: form._id })
      .select({ answers: 1, _id: 0 })
      .lean()
      .cursor({ batchSize: CSV_CURSOR_BATCH_SIZE });

    async function* connectedResponses() {
      for await (const response of cursor) {
        if (res.destroyed) return;
        yield response;
      }
    }
    const analytics = await summarizeFormResponses(form.fields, connectedResponses());
    if (res.destroyed) return;

    // A schema edit before the first submission may race the scan. Never pair
    // an old field definition with responses to changed questions.
    const current = await ownedForm(req);
    if (current.__v !== form.__v) {
      throw new AppError("Form changed. Refresh analytics to try again.", 409);
    }
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ success: true, ...analytics });
  } catch (err) {
    if (!res.destroyed) next(err);
  } finally {
    if (cursor) {
      try {
        await cursor.close();
      } catch (closeErr) {
        console.error("Failed to close form analytics cursor:", closeErr);
      }
    }
  }
});

// @route   GET /api/forms/:formId/export
// @desc    Stream all form responses as CSV (Organizer only)
router.get("/:formId/export", protect, authorize("organizer", "admin"), async (req, res, next) => {
  let cursor;

  try {
    const form = await Form.findById(req.params.formId).populate("event");
    if (!form) {
      return next(new AppError("Form not found.", 404));
    }

    const eventOrganizerId = form.event?.organizer?._id || form.event?.organizer;
    if (
      req.user.role !== "admin" &&
      (!eventOrganizerId || eventOrganizerId.toString() !== req.user._id.toString())
    ) {
      return next(new AppError("Not authorized to export responses.", 403));
    }

    const fields = form.fields.map((field) => field.label);
    const header = [
      "Response ID",
      "Date Submitted",
      ...fields,
    ].map(csvCell).join(",") + "\r\n";

    // QueryCursor streams bounded batches from MongoDB rather than hydrating
    // and retaining every response in application memory.
    cursor = FormResponse.find({ form: form._id })
      .sort({ submittedAt: -1, _id: -1 })
      .lean()
      .cursor({ batchSize: CSV_CURSOR_BATCH_SIZE });

    const safeFormId = String(req.params.formId).replace(/[^a-zA-Z0-9_-]/g, "");
    res.status(200);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="responses-${safeFormId || "form"}.csv"`
    );

    res.write(header);

    for await (const response of cursor) {
      const row = [
        response._id,
        csvDate(response.submittedAt),
        ...fields.map((field) => response.answers?.[field]),
      ].map(csvCell).join(",") + "\r\n";

      // Honor Node's writable backpressure so a slow client cannot cause the
      // entire export to accumulate in the server's response buffer.
      if (!res.write(row)) {
        await waitForDrain(res);
      }
    }

    res.end();
  } catch (err) {
    if (res.headersSent) {
      console.error("Form response CSV stream failed:", err);
      res.destroy();
      return;
    }
    next(err);
  } finally {
    if (cursor && typeof cursor.close === "function") {
      try {
        await cursor.close();
      } catch (closeErr) {
        console.error("Failed to close form response CSV cursor:", closeErr);
      }
    }
  }
});

module.exports = router;
