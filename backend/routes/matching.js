const express = require("express");
const router = express.Router();
const TeamRequest = require("../models/TeamRequest");
const Event = require("../models/Event");
const User = require("../models/User");
const { hasMatchingEligibility, eligibleParticipantIds, filterEligibleSeekers } = require("../utils/matchingEligibility");
const { protect, authorize } = require("../middlewares/auth");
const { resolveEventTenantContext } = require("../middlewares/rbac");
const { PERMISSIONS } = require("../utils/rbac");
const { AppError } = require("../utils/errorHandler");
const openRouterClient = require("../utils/openRouterClient");
const { parseAiJson, sanitizeAiMatchResult } = require("../utils/aiMatchValidation");
const {
  AI_MATCH_SYSTEM_PROMPT,
  getAiMatchBudget,
  buildAiMatchUserPrompt,
  selectAiMatchCandidates,
  isProviderContextLimitError,
} = require("../utils/aiMatchCandidates");

// @route   POST /api/matching/event/:eventId
// @desc    Create or update a team-seeking request (Participant only)
router.post(
  "/event/:eventId",
  protect,
  authorize("participant"),
  async (req, res, next) => {
    try {
      const event = await Event.findById(req.params.eventId);
      if (!event) {
        return next(new AppError("Event not found.", 404));
      }

      if (!(await hasMatchingEligibility(event._id, req.user))) {
        return next(new AppError("You must be registered for this event to seek teammates.", 403));
      }

      const { skills, lookingFor, experience, bio, preferredTrack } = req.body;

      // Upsert: create or update
      const teamRequest = await TeamRequest.findOneAndUpdate(
        { event: event._id, participant: req.user._id },
        {
          skills: skills || [],
          lookingFor: lookingFor || [],
          experience: experience || "intermediate",
          bio: bio || "",
          preferredTrack: preferredTrack || "",
          status: "seeking"
        },
        { new: true, upsert: true, runValidators: true }
      );

      res.status(200).json({
        success: true,
        message: "Team-seeking profile saved!",
        teamRequest,
      });
    } catch (err) {
      if (err.code === 11000) {
        return next(new AppError("You already have a team request for this event.", 400));
      }
      next(err);
    }
  }
);

// @route   GET /api/matching/event/:eventId/my-request
// @desc    Get current user's team request for an event
router.get(
  "/event/:eventId/my-request",
  protect,
  authorize("participant"),
  async (req, res, next) => {
    try {
      const teamRequest = await TeamRequest.findOne({
        event: req.params.eventId,
        participant: req.user._id,
      });

      res.status(200).json({
        success: true,
        teamRequest: teamRequest || null,
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   GET /api/matching/event/:eventId/seekers
// @desc    List eligible seeking participants for an event with pagination and filters
router.get(
  "/event/:eventId/seekers",
  protect,
  async (req, res, next) => {
    try {
      const eventRecord = await Event.findById(req.params.eventId).select(
        "_id status visibility"
      );
      if (!eventRecord) {
        return next(new AppError("Event not found.", 404));
      }
      if (
        eventRecord.status === "draft" ||
        eventRecord.status === "cancelled" ||
        eventRecord.visibility === "private"
      ) {
        const tenantContext = await resolveEventTenantContext(
          req.user,
          eventRecord._id
        );
        if (!tenantContext.allowed || !tenantContext.permissions.has(PERMISSIONS.MATCHING_READ)) {
          return next(new AppError(tenantContext.reason || "Forbidden.", tenantContext.status || 403));
        }
      }
      const MAX_LIMIT = 50;
      const parsePositiveInteger = (value, fallback, name) => {
        if (value === undefined) return fallback;
        const parsed = Number(value);
        if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(parsed) || parsed < 1) {
          throw new AppError(`${name} must be a positive safe integer.`, 400);
        }
        return parsed;
      };
      const page = parsePositiveInteger(req.query.page, 1, "page");
      const requestedLimit = parsePositiveInteger(req.query.limit, 20, "limit");
      const limit = Math.min(MAX_LIMIT, requestedLimit);
      const experienceValues = ["beginner", "intermediate", "advanced", "expert"];
      const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const readTextFilter = (name) => {
        const value = req.query[name];
        if (value === undefined || value === "") return "";
        if (typeof value !== "string" || value.trim().length > 100) {
          throw new AppError(`${name} must be a text value of at most 100 characters.`, 400);
        }
        return value.trim();
      };
      const skill = readTextFilter("skill");
      const lookingFor = readTextFilter("lookingFor");
      const preferredTrack = readTextFilter("preferredTrack");
      const experience = readTextFilter("experience");
      if (experience && !experienceValues.includes(experience)) {
        throw new AppError("experience must be beginner, intermediate, advanced, or expert.", 400);
      }

      const seekerFilter = {
        event: req.params.eventId,
        status: "seeking",
      };
      if (skill) seekerFilter.skills = { $regex: `^${escapeRegex(skill)}$`, $options: "i" };
      if (lookingFor) seekerFilter.lookingFor = { $regex: `^${escapeRegex(lookingFor)}$`, $options: "i" };
      if (experience) seekerFilter.experience = experience;
      if (preferredTrack) seekerFilter.preferredTrack = { $regex: escapeRegex(preferredTrack), $options: "i" };

      // Check eligibility only for people who are actually seeking teammates
      // (and match the filters), instead of loading every registration for
      // the event. The registration query is scoped to these seeker ids and
      // their emails, covering main registrants, accepted linked team
      // members, and accepted legacy (email-only) team members.
      const seekerIds = await TeamRequest.distinct("participant", seekerFilter);
      const seekerUsers = seekerIds.length
        ? await User.find({ _id: { $in: seekerIds } }).select("_id email").lean()
        : [];
      const eligibleIds = await eligibleParticipantIds(req.params.eventId, seekerUsers);
      seekerFilter.participant = { $in: [...eligibleIds] };

      const skip = (page - 1) * limit;
      if (!Number.isSafeInteger(skip)) {
        throw new AppError("page is too large.", 400);
      }

      const total = eligibleIds.size
        ? await TeamRequest.countDocuments(seekerFilter)
        : 0;
      const seekers = total ? await TeamRequest.find(seekerFilter)
        .populate("participant", "name email avatar")
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit) : [];

      res.status(200).json({
        success: true,
        count: seekers.length,
        seekers,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
          hasMore: page * limit < total,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// @route   POST /api/matching/event/:eventId/ai-suggest
// @desc    Get AI-powered teammate suggestions based on skill complementarity
router.post(
  "/event/:eventId/ai-suggest",
  protect,
  authorize("participant"),
  async (req, res, next) => {
    try {
      if (!(await hasMatchingEligibility(req.params.eventId, req.user))) {
        return next(new AppError("You must be registered for this event to request teammates.", 403));
      }

      // Get current user's team request
      const myRequest = await TeamRequest.findOne({
        event: req.params.eventId,
        participant: req.user._id,
        status: "seeking"
      });

      if (!myRequest) {
        return next(new AppError("Create your team-seeking profile first.", 400));
      }

      // Get all other seekers
      const requests = await TeamRequest.find({
        event: req.params.eventId,
        status: "seeking",
        participant: { $ne: req.user._id }
      }).populate("participant", "name email");
      const allSeekers = await filterEligibleSeekers(req.params.eventId, requests);

      if (allSeekers.length === 0) {
        return res.status(200).json({
          success: true,
          suggestions: [],
          rationale: "No other participants are currently seeking teammates for this event."
        });
      }

      const seekerProfiles = allSeekers.map(s => ({
        id: s._id.toString(),
        name: s.participant?.name || "Anonymous",
        skills: s.skills,
        lookingFor: s.lookingFor,
        experience: s.experience,
        bio: s.bio,
        preferredTrack: s.preferredTrack
      }));

      const myProfile = {
        skills: myRequest.skills,
        lookingFor: myRequest.lookingFor,
        experience: myRequest.experience,
        bio: myRequest.bio,
        preferredTrack: myRequest.preferredTrack
      };

      const selection = selectAiMatchCandidates(
        myProfile,
        seekerProfiles,
        getAiMatchBudget()
      );
      const evaluatedSeekers = allSeekers.filter((seeker) =>
        selection.candidates.some((candidate) => candidate.id === seeker._id.toString())
      );

      if (selection.candidates.length === 0) {
        return res.status(200).json({
          success: true,
          suggestions: [],
          overallAdvice: "",
          bounded: true,
          evaluatedCount: 0,
          eligibleCount: selection.eligibleCount,
          rationale: "No candidate fit inside the configured prompt budget.",
        });
      }

      const response = await openRouterClient.chat.completions.create({
        model: "openai/gpt-4o",
        max_tokens: 1024,
        messages: [
          {
            role: "system",
            content: AI_MATCH_SYSTEM_PROMPT
          },
          {
            role: "user",
            content: buildAiMatchUserPrompt(myProfile, selection.candidates)
          }
        ],
        response_format: { type: "json_object" }
      });

      // Validate model output: only candidates we supplied, valid scores, bounded text
      const content = response?.choices?.[0]?.message?.content;
      const seekersById = new Map(evaluatedSeekers.map(s => [s._id.toString(), s]));
      const result = sanitizeAiMatchResult(parseAiJson(content), [...seekersById.keys()]);

      if (!result) {
        return next(new AppError("AI returned an invalid matching response. Please try again.", 502));
      }

      // Merge validated AI scores with seeker data
      const rankedSeekers = result.rankedMatches.map(match => {
        const seeker = seekersById.get(match.id);
        return {
          ...match,
          participant: seeker.participant || null,
          skills: seeker.skills || [],
          lookingFor: seeker.lookingFor || [],
          experience: seeker.experience || "intermediate",
          bio: seeker.bio || "",
          preferredTrack: seeker.preferredTrack || ""
        };
      });

      res.status(200).json({
        success: true,
        suggestions: rankedSeekers,
        overallAdvice: result.overallAdvice || "",
        bounded: selection.bounded,
        evaluatedCount: selection.evaluatedCount,
        eligibleCount: selection.eligibleCount,
      });
    } catch (err) {
      if (isProviderContextLimitError(err)) {
        return next(new AppError(
          "AI matching exceeded the provider context limit. Try again after the candidate budget is reduced.",
          502
        ));
      }
      next(err);
    }
  }
);

// @route   PUT /api/matching/:id/withdraw
// @desc    Withdraw team-seeking request
router.put(
  "/:id/withdraw",
  protect,
  authorize("participant"),
  async (req, res, next) => {
    try {
      const teamRequest = await TeamRequest.findById(req.params.id);
      if (!teamRequest) {
        return next(new AppError("Team request not found.", 404));
      }

      if (teamRequest.participant.toString() !== req.user._id.toString()) {
        return next(new AppError("Not authorized.", 403));
      }

      teamRequest.status = "withdrawn";
      await teamRequest.save();

      res.status(200).json({
        success: true,
        message: "Your team-seeking request has been withdrawn.",
        teamRequest
      });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
