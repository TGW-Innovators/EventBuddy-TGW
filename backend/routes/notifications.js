const express = require("express");
const router = express.Router();
const Notification = require("../models/Notification");
const { protect } = require("../middlewares/auth");
const { AppError } = require("../utils/errorHandler");
const { parsePaginationQuery } = require("../utils/pagination");

router.use(protect);

router.get("/", async (req, res, next) => {
  try {
    const pagination = parsePaginationQuery(req.query, {
      defaultLimit: 20,
      maxLimit: 100,
      maxOffset: 10000,
    });
    if (pagination.error) return next(new AppError(pagination.error, 400));

    const unreadOnly =
      req.query.unreadOnly === "true" ||
      req.query.unreadOnly === true;
    const filter = { recipient: req.user._id };
    if (unreadOnly) filter.readAt = null;

    const [totalCount, unreadCount, notifications] = await Promise.all([
      Notification.countDocuments(filter),
      Notification.countDocuments({ recipient: req.user._id, readAt: null }),
      Notification.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit)
        .lean(),
    ]);

    const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / pagination.limit);
    res.status(200).json({
      success: true,
      notifications,
      unreadCount,
      totalCount,
      totalPages,
      currentPage: pagination.page,
      limit: pagination.limit,
      hasMore: pagination.page < totalPages,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/mark-read", async (req, res, next) => {
  try {
    const all = req.body?.all === true;
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    if (!all && ids.length === 0) {
      return next(new AppError("Provide ids or set all to true.", 400));
    }

    const filter = { recipient: req.user._id, readAt: null };
    if (!all) {
      filter._id = { $in: ids };
    }
    const result = await Notification.updateMany(filter, {
      $set: { readAt: new Date() },
    });

    res.status(200).json({
      success: true,
      modifiedCount: result.modifiedCount,
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
