const DEFAULT_PORT = 5000;
const MIN_PORT = 1024;
const MAX_PORT = 65535;

/**
 * Validate and parse the server PORT configuration.
 * Returns DEFAULT_PORT (5000) when PORT is unset or empty, and throws a
 * descriptive Error if configured to a non-integer or out-of-range value.
 */
function validatePort(rawPort) {
  if (rawPort === undefined || rawPort === null || String(rawPort).trim() === "") {
    return DEFAULT_PORT;
  }

  const trimmed = String(rawPort).trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid PORT value "${rawPort}". PORT must be an integer between ${MIN_PORT} and ${MAX_PORT}.`
    );
  }

  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    throw new Error(
      `Invalid PORT value "${rawPort}". PORT must be an integer between ${MIN_PORT} and ${MAX_PORT}.`
    );
  }

  return port;
}

module.exports = {
  DEFAULT_PORT,
  MIN_PORT,
  MAX_PORT,
  validatePort,
};
