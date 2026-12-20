const { describe, test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const net = require("node:net");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const mongoose = require("mongoose");

const mongoUri = process.env.TEST_MONGO_URI;
const STARTUP_TIMEOUT_MS = 30000;

function uriForDatabase(uri, dbName) {
  const url = new URL(uri);
  url.pathname = `/${dbName}`;
  return url.toString();
}

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/**
 * Starts the real backend entry point (server.js) in a child process and resolves when it
 * either reports that it is listening or exits.
 */
function startBackend(dbName, port) {
  // Run as a normal process, not as a node:test subprocess.
  const { NODE_TEST_CONTEXT, ...parentEnv } = process.env;
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...parentEnv,
      NODE_ENV: "test",
      PORT: String(port),
      MONGO_URI: uriForDatabase(mongoUri, dbName),
      REDIS_URL: "",
      JWT_SECRET: process.env.JWT_SECRET || "startup-migration-test-secret-minimum-32-chars",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Backend neither listened nor exited in time:\n${output}`));
    }, STARTUP_TIMEOUT_MS);
    child.stdout.on("data", () => {
      if (output.includes("Server listening on port")) {
        clearTimeout(timer);
        resolve({ child, listening: true, exitCode: null, output });
      }
    });
    child.on("exit", (exitCode) => {
      clearTimeout(timer);
      resolve({ child, listening: output.includes("Server listening on port"), exitCode, output });
    });
  });
}

async function stopBackend(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await exited;
}

function canConnect(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

describe(
  "Backend startup requires the submission index migration (#186)",
  { skip: !mongoUri && "Set TEST_MONGO_URI to a test MongoDB server" },
  () => {
    let connection;
    const databases = [];

    before(async () => {
      connection = await mongoose.createConnection(mongoUri, { serverSelectionTimeoutMS: 5000 }).asPromise();
    });

    after(async () => {
      for (const dbName of databases) {
        await connection.useDb(dbName).dropDatabase().catch(() => {});
      }
      await connection.close();
    });

    function freshDatabase() {
      // MongoDB database names are limited to 63 characters; the UUID adds 36.
      const dbName = `startup_migration_${randomUUID()}`;
      databases.push(dbName);
      return { dbName, db: connection.useDb(dbName).db };
    }

    test("a failed migration stops startup before the server accepts requests", async () => {
      const { dbName, db } = freshDatabase();
      // Two event-level submissions from the same participant: the round-scoped unique
      // index cannot be built, so the migration fails.
      const event = new mongoose.Types.ObjectId();
      const participant = new mongoose.Types.ObjectId();
      await db.collection("submissions").insertMany([
        { event, participant, round: null, projectTitle: "A" },
        { event, participant, round: null, projectTitle: "B" },
      ]);
      const port = await freePort();

      const result = await startBackend(dbName, port);
      try {
        assert.equal(result.exitCode, 1, result.output);
        assert.equal(result.listening, false, result.output);
        assert.match(result.output, /Submission index migration failed; refusing to start/);
        assert.equal(await canConnect(port), false);
      } finally {
        await stopBackend(result.child);
      }
    });

    test("a successful migration replaces legacy indexes before the server listens", async () => {
      const { dbName, db } = freshDatabase();
      const submissions = db.collection("submissions");
      await submissions.insertOne({
        event: new mongoose.Types.ObjectId(),
        participant: new mongoose.Types.ObjectId(),
        round: null,
        projectTitle: "Existing",
      });
      await submissions.createIndex({ event: 1, participant: 1 }, { unique: true });
      const port = await freePort();

      const result = await startBackend(dbName, port);
      try {
        assert.equal(result.listening, true, result.output);
        assert.match(result.output, /Replaced legacy one-submission-per-event indexes \(event_1_participant_1\)/);
        assert.ok(
          result.output.indexOf("Replaced legacy") < result.output.indexOf("Server listening on port"),
          "the migration completes before the server listens"
        );
        const names = (await submissions.indexes()).map((index) => index.name);
        assert.ok(!names.includes("event_1_participant_1"));
        assert.ok(names.includes("event_1_participant_1_round_1"));
        assert.ok(names.includes("event_1_registration_1_round_1"));
      } finally {
        await stopBackend(result.child);
      }
    });
  }
);
