const express = require("express");
const router = express.Router();
const TeamRequest = require("../models/TeamRequest");
const Event = require("../models/Event");
const { hasMatchingEligibility, filterEligibleSeekers } = require("../utils/matchingEligibility");
const { protect, authorize } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const openRouterClient = require("../utils/openRouterClient");
const { parseAiJson, sanitizeAiMatchResult } = require("../utils/aiMatchValidation");
const {
  AI_FEATURES,
  normalizeIp,
  estimateTokensFromMessages,
  applyAiUsageHeaders,
  getAiUsageStatus,
  executeWithAiQuota,
  mapProviderError,
} = require("../utils/aiUsagePolicy");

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
// @desc    List all seeking participants for an event (any registered user)
router.get(
  "/event/:eventId/seekers",
  protect,
  async (req, res, next) => {
    try {
      const requests = await TeamRequest.find({
        event: req.params.eventId,
        status: "seeking",
      })
        .populate("participant", "name email avatar")
        .sort({ createdAt: -1 });
      const seekers = await filterEligibleSeekers(req.params.eventId, requests);

      res.status(200).json({
        success: true,
        count: seekers.length,
        seekers,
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
        const aiUsage = await getAiUsageStatus({
          feature: AI_FEATURES.TEAMMATE_SUGGESTIONS,
          user: req.user,
          eventId: req.params.eventId,
          ip: normalizeIp(req),
        });
        applyAiUsageHeaders(res, aiUsage);
        return res.status(200).json({
          success: true,
          suggestions: [],
          rationale: "No other participants are currently seeking teammates for this event.",
          aiUsage,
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

      const maxTokens = 1024;
      const messages = [
        {
          role: "system",
          content: `You are an expert hackathon team matchmaker. Given a participant's profile and a list of potential teammates, rank the best matches based on skill complementarity (the user's "lookingFor" should overlap with the candidate's "skills" and vice versa), compatible experience levels, shared track preferences, and overall team synergy.

Return a raw JSON object (no markdown, no code blocks) matching this exact format:
{
  "rankedMatches": [
    {
      "id": "<team request ID>",
      "compatibilityScore": <number 1-100>,
      "reason": "<1-2 sentence explanation of why this is a good match>"
    }
  ],
  "overallAdvice": "<1-2 sentence general advice for the participant>"
}`
        },
        {
          role: "user",
          content: `My Profile:\n${JSON.stringify(myProfile, null, 2)}\n\nAvailable Candidates:\n${JSON.stringify(seekerProfiles, null, 2)}`
        }
      ];
      const { estimatedInputTokens, estimatedOutputTokens } = estimateTokensFromMessages(messages, maxTokens);
      const seekersById = new Map(allSeekers.map(s => [s._id.toString(), s]));

      const { result, aiUsage } = await executeWithAiQuota(
        {
          feature: AI_FEATURES.TEAMMATE_SUGGESTIONS,
          user: req.user,
          eventId: req.params.eventId,
          ip: normalizeIp(req),
          estimatedInputTokens,
          estimatedOutputTokens,
          res,
        },
        async (ctx) => {
          let response;
          try {
            response = await openRouterClient.chat.completions.create({
              model: "openai/gpt-4o",
              max_tokens: maxTokens,
              messages,
              response_format: { type: "json_object" }
            });
          } catch (aiErr) {
            throw mapProviderError(aiErr, {
              rateLimitMessage: "AI rate limit reached. Please try again in a moment.",
            });
          }

          ctx.recordUsage(response, estimatedInputTokens);
          // Validate model output: only candidates we supplied, valid scores, bounded text
          const content = response?.choices?.[0]?.message?.content;
          return sanitizeAiMatchResult(parseAiJson(content), [...seekersById.keys()]);
        }
      );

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
        aiUsage,
      });
    } catch (err) {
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
