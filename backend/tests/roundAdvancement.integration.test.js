const assert = require("node:assert/strict");
const { once } = require("node:events");
const { after, before, beforeEach, describe, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

const roundRoutes = require("../routes/rounds");
const submissionRoutes = require("../routes/submissions");
const { errorHandler } = require("../utils/errorHandler");
const Event = require("../models/Event");
const Round = require("../models/Round");
const RoundAdvancement = require("../models/RoundAdvancement");
const Submission = require("../models/Submission");
const User = require("../models/User");

const mongoUri = process.env.TEST_MONGO_URI;
const models = [Event, Round, RoundAdvancement, Submission, User];

describe(
  "Round Scoring Progression against Live MongoDB (#282)",
  {
    skip: !mongoUri && "Set TEST_MONGO_URI to a disposable MongoDB instance",
  },
  () => {
    let server;
    let baseUrl;
    let organizer;
    let admin;
    let participant1;
    let participant2;
    let participant3;
    let event;
    const originalSecret = process.env.JWT_SECRET;
    const originalLease = process.env.ROUND_ADVANCEMENT_LEASE_MS;
    const originalHeartbeat = process.env.ROUND_ADVANCEMENT_HEARTBEAT_MS;

    function createIsolatedRoundApp() {
      const roundsPath = require.resolve("../routes/rounds");
      const cached = require.cache[roundsPath];
      delete require.cache[roundsPath];
      let isolatedRouter;
      try {
        isolatedRouter = require("../routes/rounds");
      } finally {
        if (cached) {
          require.cache[roundsPath] = cached;
        } else {
          delete require.cache[roundsPath];
        }
      }
      const app = express();
      app.use(express.json());
      app.use("/api/rounds", isolatedRouter);
      app.use(errorHandler);
      return app;
    }

    function tokenFor(user) {
      return jwt.sign({ id: user._id.toString() }, process.env.JWT_SECRET, {
        expiresIn: "1h",
      });
    }

    async function createUser(name, role) {
      const { insertedId } = await User.collection.insertOne({
        name,
        email: `${name.toLowerCase().replace(/\s+/g, ".")}.${new mongoose.Types.ObjectId()}@eb.test`,
        password: "Password123!",
        role,
        isVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      return { _id: insertedId, name, role };
    }

    async function createSub(overrides) {
      return Submission.create({
        event: event._id,
        projectTitle: "Project",
        projectDescription: "Description",
        fileUrl: "/uploads/test.pdf",
        fileName: "test.pdf",
        fileSize: 1024,
        fileType: "application/pdf",
        ...overrides,
      });
    }

    before(async () => {
      process.env.JWT_SECRET ||= "round-progression-live-mongo-test-secret";
      await mongoose.connect(mongoUri, {
        dbName:
          "round_progression_test_" + new mongoose.Types.ObjectId().toString(),
      });
      await Promise.all(models.map((m) => m.init()));

      const app = express();
      app.use(express.json());
      app.use("/api/rounds", roundRoutes);
      app.use("/api/submissions", submissionRoutes);
      app.use(errorHandler);
      server = app.listen(0, "127.0.0.1");
      await once(server, "listening");
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    beforeEach(async () => {
      delete process.env.ROUND_ADVANCEMENT_LEASE_MS;
      delete process.env.ROUND_ADVANCEMENT_HEARTBEAT_MS;
      await Promise.all(models.map((m) => m.deleteMany({})));
      organizer = await createUser("Org", "organizer");
      admin = await createUser("Admin", "admin");
      participant1 = await createUser("Part One", "participant");
      participant2 = await createUser("Part Two", "participant");
      participant3 = await createUser("Part Three", "participant");

      const { insertedId: evtId } = await Event.collection.insertOne({
        title: "Live Progression Hack",
        description: "Test event",
        category: "hackathon",
        eventStart: new Date("2026-07-01T09:00:00Z"),
        eventEnd: new Date("2026-07-03T18:00:00Z"),
        organizer: organizer._id,
        status: "published",
        visibility: "public",
        judges: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      event = { _id: evtId };
    });

    after(async () => {
      try {
        if (server) {
          server.closeAllConnections?.();
          await new Promise((resolve, reject) => {
            server.close((err) => (err ? reject(err) : resolve()));
          });
        }
        if (mongoose.connection.readyState === 1) {
          await mongoose.connection.dropDatabase();
        }
      } finally {
        await mongoose.disconnect();
        if (originalSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalSecret;
        if (originalLease === undefined) delete process.env.ROUND_ADVANCEMENT_LEASE_MS;
        else process.env.ROUND_ADVANCEMENT_LEASE_MS = originalLease;
        if (originalHeartbeat === undefined) delete process.env.ROUND_ADVANCEMENT_HEARTBEAT_MS;
        else process.env.ROUND_ADVANCEMENT_HEARTBEAT_MS = originalHeartbeat;
      }
    });

    test("enforces RoundAdvancement partial unique index for in_progress while permitting multiple completed/failed audits", async () => {
      const round = await Round.create({
        event: event._id,
        name: "Round 1",
        order: 1,
        status: "completed",
      });

      const firstClaim = await RoundAdvancement.create({
        event: event._id,
        round: round._id,
        roundOrder: 1,
        scoringMode: "elimination",
        autoAdvanceThreshold: 75,
        actor: organizer._id,
        status: "in_progress",
      });

      await assert.rejects(
        () =>
          RoundAdvancement.create({
            event: event._id,
            round: round._id,
            roundOrder: 1,
            scoringMode: "elimination",
            autoAdvanceThreshold: 75,
            actor: organizer._id,
            status: "in_progress",
          }),
        (err) => err && err.code === 11000
      );

      await RoundAdvancement.findByIdAndUpdate(firstClaim._id, {
        $set: { status: "completed", executedAt: new Date() },
      });

      const secondCompleted = await RoundAdvancement.create({
        event: event._id,
        round: round._id,
        roundOrder: 1,
        scoringMode: "elimination",
        autoAdvanceThreshold: 75,
        actor: organizer._id,
        status: "completed",
        executedAt: new Date(),
      });
      assert.equal(secondCompleted.status, "completed");
    });

    test("executes multi-round elimination -> accumulative progression, manual override preservation, and idempotent replay in real MongoDB", async () => {
      const t1 = new Date("2026-07-01T10:00:00Z");
      const t2 = new Date("2026-07-01T12:00:00Z");

      const r1 = await Round.create({
        event: event._id,
        name: "Qualifier",
        order: 1,
        status: "completed",
        scoringMode: "elimination",
        autoAdvanceThreshold: 70,
      });
      const r2 = await Round.create({
        event: event._id,
        name: "Semis",
        order: 2,
        status: "completed",
        scoringMode: "accumulative",
        autoAdvanceThreshold: 75,
      });

      // Round 1 submissions
      await createSub({
        round: r1._id,
        participant: participant1._id,
        status: "screened",
        screeningStatus: "completed",
        aiScore: 70,
        aiProcessedAt: t1,
      });
      const sub1p2 = await createSub({
        round: r1._id,
        participant: participant2._id,
        status: "screened",
        screeningStatus: "completed",
        aiScore: 50,
        aiProcessedAt: t1,
      });

      // Advance Round 1 -> p1 shortlisted, p2 rejected
      const adv1 = await fetch(`${baseUrl}/api/rounds/${r1._id}/advance`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenFor(organizer)}` },
      });
      assert.equal(adv1.status, 200);
      const json1 = await adv1.json();
      assert.equal(json1.qualifiedCount, 1);
      assert.equal(json1.eliminatedCount, 1);

      // Organizer manually overrides sub1p2 via PUT /api/submissions/:id/status AFTER adv1 -> preserved
      const manualRes = await fetch(
        `${baseUrl}/api/submissions/${sub1p2._id}/status`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokenFor(organizer)}`,
          },
          body: JSON.stringify({ status: "shortlisted" }),
        }
      );
      assert.equal(manualRes.status, 200);

      // Round 2 submissions: p1 gets 80 (mean 75), p2 had R1=50 + manual shortlisted & gets R2=90 (mean 70 -> eliminated in R2), p3 skipped R1 -> skipped
      const sub2p1 = await createSub({
        round: r2._id,
        participant: participant1._id,
        status: "screened",
        screeningStatus: "completed",
        aiScore: 80,
        aiProcessedAt: t2,
      });
      const sub2p2 = await createSub({
        round: r2._id,
        participant: participant2._id,
        status: "screened",
        screeningStatus: "completed",
        aiScore: 90,
        aiProcessedAt: t2,
      });
      const sub2p3 = await createSub({
        round: r2._id,
        participant: participant3._id,
        status: "screened",
        screeningStatus: "completed",
        aiScore: 99,
        aiProcessedAt: t2,
      });

      const adv2 = await fetch(`${baseUrl}/api/rounds/${r2._id}/advance`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenFor(admin)}` },
      });
      assert.equal(adv2.status, 200);
      const json2 = await adv2.json();
      assert.equal(json2.qualifiedCount, 1);
      assert.equal(json2.eliminatedCount, 1);
      assert.equal(json2.skippedCount, 1);

      // Verify actual MongoDB documents updated & next-round submissions NOT created
      const persisted2p1 = await Submission.findById(sub2p1._id);
      const persisted2p2 = await Submission.findById(sub2p2._id);
      const persisted2p3 = await Submission.findById(sub2p3._id);
      assert.equal(persisted2p1.status, "shortlisted");
      assert.equal(persisted2p2.status, "rejected");
      assert.equal(persisted2p3.status, "screened");
      assert.equal(await Submission.countDocuments({ event: event._id }), 5);

      // Replay Round 2 -> idempotentReplay: true, still only 1 completed audit for r2
      const replay2 = await fetch(`${baseUrl}/api/rounds/${r2._id}/advance`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenFor(organizer)}` },
      });
      assert.equal(replay2.status, 200);
      const replayJson = await replay2.json();
      assert.equal(replayJson.idempotentReplay, true);
      assert.equal(
        await RoundAdvancement.countDocuments({
          round: r2._id,
          status: "completed",
        }),
        1
      );
    });

    test("recovers stale in_progress claims after crash and blocks active concurrent MongoDB claims with 409", async () => {
      const round = await Round.create({
        event: event._id,
        name: "Recovery Round",
        order: 1,
        status: "completed",
      });
      await createSub({
        round: round._id,
        participant: participant1._id,
        status: "screened",
        screeningStatus: "completed",
        aiScore: 85,
        aiProcessedAt: new Date(),
      });

      // Fresh in_progress claim blocks concurrent server instance with 409
      const freshClaim = await RoundAdvancement.create({
        event: event._id,
        round: round._id,
        roundOrder: 1,
        scoringMode: "elimination",
        autoAdvanceThreshold: 75,
        actor: organizer._id,
        status: "in_progress",
      });

      const blockedRes = await fetch(
        `${baseUrl}/api/rounds/${round._id}/advance`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenFor(organizer)}` },
        }
      );
      assert.equal(blockedRes.status, 409);

      // Age the crashed claim past short lease window -> recovered as failed and retry succeeds
      process.env.ROUND_ADVANCEMENT_LEASE_MS = "10";
      await RoundAdvancement.collection.updateOne(
        { _id: freshClaim._id },
        { $set: { createdAt: new Date(Date.now() - 5000) } }
      );

      const recoveredRes = await fetch(
        `${baseUrl}/api/rounds/${round._id}/advance`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenFor(organizer)}` },
        }
      );
      assert.equal(recoveredRes.status, 200);
      const recoveredClaim = await RoundAdvancement.findById(freshClaim._id);
      assert.equal(recoveredClaim.status, "failed");

      // Invalid roundId returns 400 CastError in real Mongoose
      const invalidIdRes = await fetch(
        `${baseUrl}/api/rounds/not-a-valid-objectid/advance`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenFor(organizer)}` },
        }
      );
      assert.equal(invalidIdRes.status, 400);
    });

    test("serializes simultaneous HTTP POST /advance requests against live MongoDB with 1 success and 409 conflict", async () => {
      const round = await Round.create({
        event: event._id,
        name: "Race Round",
        order: 1,
        status: "completed",
      });
      await createSub({
        round: round._id,
        participant: participant1._id,
        status: "screened",
        screeningStatus: "completed",
        aiScore: 88,
        aiProcessedAt: new Date(),
      });
      await createSub({
        round: round._id,
        participant: participant2._id,
        status: "screened",
        screeningStatus: "completed",
        aiScore: 45,
        aiProcessedAt: new Date(),
      });

      const [resA, resB] = await Promise.all([
        fetch(`${baseUrl}/api/rounds/${round._id}/advance`, {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenFor(organizer)}` },
        }),
        fetch(`${baseUrl}/api/rounds/${round._id}/advance`, {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenFor(admin)}` },
        }),
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 409]);
      assert.equal(
        await RoundAdvancement.countDocuments({
          round: round._id,
          status: "completed",
        }),
        1
      );
      assert.equal(
        await Submission.countDocuments({
          round: round._id,
          status: "shortlisted",
        }),
        1
      );
      assert.equal(
        await Submission.countDocuments({
          round: round._id,
          status: "rejected",
        }),
        1
      );
    });

    test("renews active advancement lease beyond initial lease duration while concurrent instances receive 409", async () => {
      process.env.ROUND_ADVANCEMENT_LEASE_MS = "120";
      process.env.ROUND_ADVANCEMENT_HEARTBEAT_MS = "35";

      const round = await Round.create({
        event: event._id,
        name: "Long-Running Active Lease Round",
        order: 1,
        status: "completed",
      });
      await createSub({
        round: round._id,
        participant: participant1._id,
        status: "screened",
        screeningStatus: "completed",
        aiScore: 86,
        aiProcessedAt: new Date(),
      });
      await createSub({
        round: round._id,
        participant: participant2._id,
        status: "screened",
        screeningStatus: "completed",
        aiScore: 42,
        aiProcessedAt: new Date(),
      });

      const secondServer = createIsolatedRoundApp().listen(0, "127.0.0.1");
      await once(secondServer, "listening");
      const secondBaseUrl = `http://127.0.0.1:${secondServer.address().port}`;

      const origSubmissionFind = Submission.find;
      let releaseSlowWorker;
      const slowWorkerStarted = new Promise((resolve) => {
        let pausedOnce = false;
        Submission.find = function (...args) {
          if (!pausedOnce) {
            pausedOnce = true;
            const queryResult = origSubmissionFind.apply(this, args);
            return new Promise((resolveQuery, rejectQuery) => {
              resolve();
              releaseSlowWorker = () =>
                Promise.resolve(queryResult).then(resolveQuery, rejectQuery);
            });
          }
          return origSubmissionFind.apply(this, args);
        };
      });

      try {
        const worker1Promise = fetch(`${baseUrl}/api/rounds/${round._id}/advance`, {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenFor(organizer)}` },
        });
        await slowWorkerStarted;

        const initialClaim = await RoundAdvancement.findOne({
          round: round._id,
          status: "in_progress",
        });
        assert.ok(initialClaim?.leaseOwnerToken);
        assert.ok(initialClaim?.leaseExpiresAt instanceof Date);

        // Wait well past initial 120ms lease while heartbeat renews it
        await new Promise((r) => setTimeout(r, 220));

        const renewedClaim = await RoundAdvancement.findById(initialClaim._id);
        assert.equal(renewedClaim.status, "in_progress");
        assert.ok(
          renewedClaim.leaseExpiresAt.getTime() >
            initialClaim.leaseExpiresAt.getTime(),
          "Heartbeat must extend leaseExpiresAt while worker is active"
        );

        // Concurrent requests on BOTH the same instance and a separate backend instance must get 409
        const [sameInstanceConflict, secondInstanceConflict] = await Promise.all([
          fetch(`${baseUrl}/api/rounds/${round._id}/advance`, {
            method: "POST",
            headers: { Authorization: `Bearer ${tokenFor(admin)}` },
          }),
          fetch(`${secondBaseUrl}/api/rounds/${round._id}/advance`, {
            method: "POST",
            headers: { Authorization: `Bearer ${tokenFor(admin)}` },
          }),
        ]);
        assert.equal(sameInstanceConflict.status, 409);
        assert.equal(secondInstanceConflict.status, 409);

        // Original claim must still be in_progress with original owner token
        const stillOwned = await RoundAdvancement.findById(initialClaim._id);
        assert.equal(stillOwned.status, "in_progress");
        assert.equal(stillOwned.leaseOwnerToken, initialClaim.leaseOwnerToken);

        releaseSlowWorker();
        const worker1Res = await worker1Promise;
        assert.equal(worker1Res.status, 200);
        const body = await worker1Res.json();
        assert.equal(body.qualifiedCount, 1);
        assert.equal(body.eliminatedCount, 1);

        const completedClaim = await RoundAdvancement.findById(initialClaim._id);
        assert.equal(completedClaim.status, "completed");
        assert.equal(
          await RoundAdvancement.countDocuments({ round: round._id }),
          1
        );
      } finally {
        Submission.find = origSubmissionFind;
        secondServer.closeAllConnections?.();
        await new Promise((resolve) => secondServer.close(resolve));
      }
    });

    test("recovers genuinely expired lease conditionally on ownership/expiry and fences out stale worker", async () => {
      process.env.ROUND_ADVANCEMENT_LEASE_MS = "120";
      process.env.ROUND_ADVANCEMENT_HEARTBEAT_MS = "40";

      const round = await Round.create({
        event: event._id,
        name: "Expired Lease Fencing Round",
        order: 1,
        status: "completed",
      });
      await createSub({
        round: round._id,
        participant: participant1._id,
        status: "screened",
        screeningStatus: "completed",
        aiScore: 91,
        aiProcessedAt: new Date(),
      });

      const secondServer = createIsolatedRoundApp().listen(0, "127.0.0.1");
      await once(secondServer, "listening");
      const secondBaseUrl = `http://127.0.0.1:${secondServer.address().port}`;

      const origSubmissionFind = Submission.find;
      const origFindOneAndUpdate = RoundAdvancement.findOneAndUpdate;
      let releaseStalledWorker1;
      const worker1ClaimedAndStalled = new Promise((resolve) => {
        let firstCall = true;
        Submission.find = function (...args) {
          if (firstCall) {
            firstCall = false;
            const queryResult = origSubmissionFind.apply(this, args);
            return new Promise((resolveQuery, rejectQuery) => {
              resolve();
              releaseStalledWorker1 = () =>
                Promise.resolve(queryResult).then(resolveQuery, rejectQuery);
            });
          }
          return origSubmissionFind.apply(this, args);
        };
      });

      try {
        const worker1Promise = fetch(`${baseUrl}/api/rounds/${round._id}/advance`, {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenFor(organizer)}` },
        });
        await worker1ClaimedAndStalled;

        const claim1 = await RoundAdvancement.findOne({
          round: round._id,
          status: "in_progress",
        });
        assert.ok(claim1?.leaseOwnerToken);

        // Simulate worker 1 stalling/losing its heartbeat and letting its lease expire in MongoDB:
        // block worker 1's renewal updates for claim1 and backdate leaseExpiresAt past now.
        RoundAdvancement.findOneAndUpdate = function (filter, update, options) {
          if (
            filter &&
            String(filter._id) === String(claim1._id) &&
            filter.leaseOwnerToken === claim1.leaseOwnerToken &&
            update?.$set?.leaseExpiresAt
          ) {
            return Promise.resolve(null);
          }
          return origFindOneAndUpdate.call(this, filter, update, options);
        };
        await RoundAdvancement.collection.updateOne(
          { _id: claim1._id },
          { $set: { leaseExpiresAt: new Date(Date.now() - 1000) } }
        );

        // Worker 2 on an independent instance recovers the genuinely expired claim and completes
        const worker2Res = await fetch(
          `${secondBaseUrl}/api/rounds/${round._id}/advance`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${tokenFor(admin)}` },
          }
        );
        assert.equal(worker2Res.status, 200);
        const worker2Body = await worker2Res.json();
        assert.equal(worker2Body.qualifiedCount, 1);

        const claim1AfterRecovery = await RoundAdvancement.findById(claim1._id);
        assert.equal(claim1AfterRecovery.status, "failed");

        const claim2 = await RoundAdvancement.findById(worker2Body.advancementId);
        assert.equal(claim2.status, "completed");
        assert.notEqual(claim2.leaseOwnerToken, claim1.leaseOwnerToken);

        // Now stalled Worker 1 resumes: ownership verification must fence it out with 409
        // without altering submissions, claim1, or claim2.
        releaseStalledWorker1();
        const worker1Res = await worker1Promise;
        assert.equal(worker1Res.status, 409);

        assert.equal((await RoundAdvancement.findById(claim1._id)).status, "failed");
        assert.equal((await RoundAdvancement.findById(claim2._id)).status, "completed");
        assert.equal(
          await Submission.countDocuments({
            round: round._id,
            status: "shortlisted",
          }),
          1
        );
      } finally {
        Submission.find = origSubmissionFind;
        RoundAdvancement.findOneAndUpdate = origFindOneAndUpdate;
        secondServer.closeAllConnections?.();
        await new Promise((resolve) => secondServer.close(resolve));
      }
    });

    test("fences stale worker at finalization and cleans up renewal timers on client cancellation", async () => {
      process.env.ROUND_ADVANCEMENT_LEASE_MS = "150";
      process.env.ROUND_ADVANCEMENT_HEARTBEAT_MS = "40";

      const round = await Round.create({
        event: event._id,
        name: "Finalization Fence & Cancel Round",
        order: 1,
        status: "completed",
      });
      await createSub({
        round: round._id,
        participant: participant1._id,
        status: "screened",
        screeningStatus: "completed",
        aiScore: 84,
        aiProcessedAt: new Date(),
      });

      const origFindOneAndUpdate = RoundAdvancement.findOneAndUpdate;
      const origSubmissionFind = Submission.find;

      // 1. Late ownership loss right before finalization -> 409, claim cannot be completed by old worker
      try {
        RoundAdvancement.findOneAndUpdate = async function (filter, update, options) {
          if (
            filter &&
            filter.leaseOwnerToken &&
            update?.$set?.status === "completed"
          ) {
            // Simulate another worker having marked the claim failed right before finalization
            await RoundAdvancement.collection.updateOne(
              { _id: filter._id },
              { $set: { status: "failed" } }
            );
          }
          return origFindOneAndUpdate.call(this, filter, update, options);
        };

        const lateLossRes = await fetch(
          `${baseUrl}/api/rounds/${round._id}/advance`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${tokenFor(organizer)}` },
          }
        );
        assert.equal(lateLossRes.status, 409);
        assert.equal(
          await RoundAdvancement.countDocuments({
            round: round._id,
            status: "completed",
          }),
          0
        );
      } finally {
        RoundAdvancement.findOneAndUpdate = origFindOneAndUpdate;
      }

      // 2. Client cancellation mid-flight cleans up renewal timer and lock cleanly
      let releaseCancelled;
      const cancelledEntered = new Promise((resolve) => {
        let pausedOnce = false;
        Submission.find = function (...args) {
          if (!pausedOnce) {
            pausedOnce = true;
            const queryResult = origSubmissionFind.apply(this, args);
            return new Promise((resolveQuery, rejectQuery) => {
              resolve();
              releaseCancelled = () =>
                Promise.resolve(queryResult).then(resolveQuery, rejectQuery);
            });
          }
          return origSubmissionFind.apply(this, args);
        };
      });

      try {
        const ac = new AbortController();
        const cancelReq = fetch(`${baseUrl}/api/rounds/${round._id}/advance`, {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenFor(organizer)}` },
          signal: ac.signal,
        }).catch(() => null);

        await cancelledEntered;
        ac.abort();
        await cancelReq;
        releaseCancelled();

        // Allow finally cleanup to settle; round should be immediately claimable again
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(
          await RoundAdvancement.countDocuments({
            round: round._id,
            status: "in_progress",
          }),
          0
        );

        const afterCancelRes = await fetch(
          `${baseUrl}/api/rounds/${round._id}/advance`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${tokenFor(organizer)}` },
          }
        );
        assert.equal(afterCancelRes.status, 200);
      } finally {
        Submission.find = origSubmissionFind;
      }
    });

    test("fails closed on heartbeat lease-renewal DB error: stops heartbeat, blocks progression writes and overlapping claims, and recovers expired claims", async () => {
      process.env.ROUND_ADVANCEMENT_LEASE_MS = "450";
      process.env.ROUND_ADVANCEMENT_HEARTBEAT_MS = "35";

      const round = await Round.create({
        event: event._id,
        name: "Lease Renewal DB Error Round",
        order: 1,
        status: "completed",
      });
      await createSub({
        round: round._id,
        participant: participant1._id,
        status: "screened",
        screeningStatus: "completed",
        aiScore: 92,
        aiProcessedAt: new Date(),
      });
      await createSub({
        round: round._id,
        participant: participant2._id,
        status: "screened",
        screeningStatus: "completed",
        aiScore: 35,
        aiProcessedAt: new Date(),
      });

      const secondServer = createIsolatedRoundApp().listen(0, "127.0.0.1");
      await once(secondServer, "listening");
      const secondBaseUrl = `http://127.0.0.1:${secondServer.address().port}`;

      const origSubmissionFind = Submission.find;
      const origFindOneAndUpdate = RoundAdvancement.findOneAndUpdate;
      const origSubmissionUpdateMany = Submission.updateMany;

      let releaseWorker1;
      const worker1Paused = new Promise((resolve) => {
        let firstCall = true;
        Submission.find = function (...args) {
          if (firstCall) {
            firstCall = false;
            const queryResult = origSubmissionFind.apply(this, args);
            return new Promise((resolveQuery, rejectQuery) => {
              resolve();
              releaseWorker1 = () =>
                Promise.resolve(queryResult).then(resolveQuery, rejectQuery);
            });
          }
          return origSubmissionFind.apply(this, args);
        };
      });

      let renewalCalls = 0;
      let updateManyCalls = 0;
      let claim1Id = null;

      Submission.updateMany = function (...args) {
        updateManyCalls += 1;
        return origSubmissionUpdateMany.apply(this, args);
      };

      const firstRenewalErrored = new Promise((resolve) => {
        RoundAdvancement.findOneAndUpdate = function (filter, update, options) {
          if (
            claim1Id &&
            filter &&
            String(filter._id) === String(claim1Id) &&
            update?.$set?.leaseExpiresAt
          ) {
            renewalCalls += 1;
            resolve();
            return Promise.reject(
              new Error("Simulated MongoDB lease renewal error")
            );
          }
          return origFindOneAndUpdate.call(this, filter, update, options);
        };
      });

      try {
        const worker1Promise = fetch(`${baseUrl}/api/rounds/${round._id}/advance`, {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenFor(organizer)}` },
        });
        await worker1Paused;

        const claim1 = await RoundAdvancement.findOne({
          round: round._id,
          status: "in_progress",
        });
        assert.ok(claim1);
        claim1Id = claim1._id;

        await firstRenewalErrored;

        // Wait across several heartbeat intervals: heartbeat must have stopped after the first error
        await new Promise((r) => setTimeout(r, 140));
        assert.equal(renewalCalls, 1);

        // Competing worker cannot acquire an overlapping valid claim while claim1's lease has not expired
        const competingRes = await fetch(
          `${secondBaseUrl}/api/rounds/${round._id}/advance`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${tokenFor(admin)}` },
          }
        );
        assert.equal(competingRes.status, 409);
        assert.equal(
          await RoundAdvancement.countDocuments({
            round: round._id,
            status: "in_progress",
          }),
          1
        );

        // Resume Worker 1 -> fails closed (409) without making progression writes or completing
        releaseWorker1();
        const worker1Res = await worker1Promise;
        assert.equal(worker1Res.status, 409);
        assert.equal(updateManyCalls, 0);
        assert.equal(
          await Submission.countDocuments({
            round: round._id,
            status: "screened",
          }),
          2
        );
        assert.equal(
          await RoundAdvancement.countDocuments({
            round: round._id,
            status: "completed",
          }),
          0
        );

        // Genuinely expired claim remains recoverable by a competing worker
        RoundAdvancement.findOneAndUpdate = origFindOneAndUpdate;
        const expiredClaim = await RoundAdvancement.create({
          event: event._id,
          round: round._id,
          roundOrder: 1,
          scoringMode: "elimination",
          autoAdvanceThreshold: 75,
          actor: organizer._id,
          status: "in_progress",
          leaseOwnerToken: "expired-token",
          leaseExpiresAt: new Date(Date.now() - 2000),
        });

        const recoveredRes = await fetch(
          `${secondBaseUrl}/api/rounds/${round._id}/advance`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${tokenFor(admin)}` },
          }
        );
        assert.equal(recoveredRes.status, 200);
        assert.equal((await RoundAdvancement.findById(expiredClaim._id)).status, "failed");
        assert.equal(
          await RoundAdvancement.countDocuments({
            round: round._id,
            status: "completed",
          }),
          1
        );
      } finally {
        Submission.find = origSubmissionFind;
        RoundAdvancement.findOneAndUpdate = origFindOneAndUpdate;
        Submission.updateMany = origSubmissionUpdateMany;
        secondServer.closeAllConnections?.();
        await new Promise((resolve) => secondServer.close(resolve));
      }
    });
  }
);
