const mongoose = require("mongoose");

const MONGO_STATE_LABELS = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

/**
 * Evaluates application readiness by inspecting the MongoDB connection state
 * and optionally executing a lightweight ping. Never exposes credentials or
 * connection strings.
 *
 * @param {object} [connection] - Mongoose connection instance (defaults to mongoose.connection)
 * @returns {Promise<{ready: boolean, statusCode: number, payload: object}>}
 */
async function evaluateReadiness(connection = mongoose.connection) {
  const readyState = connection?.readyState ?? 0;
  const dbStateLabel = MONGO_STATE_LABELS[readyState] || "unknown";

  if (readyState !== 1) {
    return {
      ready: false,
      statusCode: 503,
      payload: {
        success: false,
        status: "not_ready",
        dependencies: {
          database: dbStateLabel,
        },
      },
    };
  }

  // Verify active round-trip if db.admin().ping() is available
  try {
    if (connection.db && typeof connection.db.admin === "function") {
      await connection.db.admin().ping();
    }
    return {
      ready: true,
      statusCode: 200,
      payload: {
        success: true,
        status: "ready",
        dependencies: {
          database: "connected",
        },
      },
    };
  } catch {
    return {
      ready: false,
      statusCode: 503,
      payload: {
        success: false,
        status: "not_ready",
        dependencies: {
          database: "unreachable",
        },
      },
    };
  }
}

/**
 * Express handler for GET /api/health (process liveness).
 */
function livenessHandler(req, res) {
  return res.status(200).json({
    success: true,
    status: "alive",
    message: "EventBuddy API is online",
  });
}

/**
 * Creates an Express handler for GET /api/health/ready (dependency readiness).
 */
function createReadinessHandler(connection = mongoose.connection) {
  return async (req, res) => {
    const { statusCode, payload } = await evaluateReadiness(connection);
    return res.status(statusCode).json(payload);
  };
}

module.exports = {
  evaluateReadiness,
  livenessHandler,
  createReadinessHandler,
};
