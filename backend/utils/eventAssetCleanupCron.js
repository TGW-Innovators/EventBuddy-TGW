const cron = require("node-cron");
const { runPendingEventAssetCleanups } = require("./eventDeletionService");

cron.schedule("* * * * *", async () => {
  try {
    await runPendingEventAssetCleanups();
  } catch (error) {
    console.error("[Event Asset Cleanup] Worker failed:", error);
  }
});

console.log("[Event Asset Cleanup] Retry worker started — checking every minute.");

module.exports = { runPendingEventAssetCleanups };
