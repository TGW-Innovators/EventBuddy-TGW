process.env.NODE_ENV = "test";

const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");
const Event = require("../models/Event");
const Round = require("../models/Round");
const Registration = require("../models/Registration");
const Submission = require("../models/Submission");
const openRouterClient = require("../utils/openRouterClient");
const storageService = require("../utils/storageService");
const screeningQueue = require("../utils/screeningQueue");
const { ScreeningQueue } = require("../utils/screeningQueue");
const emailService = require("../utils/emailService");
const emailTemplates = require("../templates/emails/emailTemplates");
const roundsRouter = require("../routes/rounds");
const submissionsRouter = require("../routes/submissions");

const mongoUri = process.env.TEST_MONGO_URI;

const getRouteHandler = (router, routePath, method) =>
  router.stack
    .find(({ route }) => route?.path === routePath && route.methods[method])
    .route.stack.at(-1).handle;

const createRoundHandler = getRouteHandler(roundsRouter, "/event/:eventId", "post");
const updateRoundHandler = getRouteHandler(roundsRouter, "/:roundId", "put");
const createSubmissionHandler = getRouteHandler(submissionsRouter, "/event/:eventId", "post");
const screenHandler = getRouteHandler(submissionsRouter, "/:id/screen", "post");
const reScreenHandler = getRouteHandler(submissionsRouter, "/:id/re-screen", "post");
const batchScreenHandler = getRouteHandler(submissionsRouter, "/event/:eventId/batch-screen", "post");

async function invokeHandler(handler, req) {
  const result = {};
  const res = {
    status(code) {
      result.status = code;
      return this;
    },
    json(data) {
      result.data = data;
    },
  };
  await handler(req, res, (error) => {
    result.error = error;
  });
  return result;
}

describe(
  "Round-aware AI evaluation & immutable rubric snapshots (MongoDB integration)",
  { skip: !mongoUri && "Set TEST_MONGO_URI to a test MongoDB server" },
  () => {
    const dbName = `round_eval_${randomUUID()}`;
    const originalTemplate = Object.getOwnPropertyDescriptor(
      emailTemplates,
      "submissionConfirmationTemplate"
    );

    let organizer;
    let participantA;
    let participantB;
    let event;
    let queue;
    let capturedPrompts;
    let aiCallIndex;

    before(async () => {
      await mongoose.connect(mongoUri, { dbName, serverSelectionTimeoutMS: 5000 });
      await Promise.all([
        Event.init(),
        Round.init(),
        Registration.init(),
        Submission.init(),
      ]);
      Object.defineProperty(emailTemplates, "submissionConfirmationTemplate", {
        value: () => "<p>Submission received</p>",
        configurable: true,
      });
    });

    after(async () => {
      if (originalTemplate) {
        Object.defineProperty(
          emailTemplates,
          "submissionConfirmationTemplate",
          originalTemplate
        );
      } else {
        delete emailTemplates.submissionConfirmationTemplate;
      }
      if (mongoose.connection.readyState === 1) {
        try {
          await mongoose.connection.dropDatabase();
        } finally {
          await mongoose.disconnect();
        }
      }
    });

    beforeEach(async (t) => {
      await Promise.all(
        [Event, Round, Registration, Submission].map((model) =>
          model.deleteMany({})
        )
      );

      organizer = {
        _id: new mongoose.Types.ObjectId(),
        role: "organizer",
        name: "Organizer",
        email: "org@example.test",
      };
      participantA = {
        _id: new mongoose.Types.ObjectId(),
        role: "participant",
        name: "Participant A",
        email: "a@example.test",
      };
      participantB = {
        _id: new mongoose.Types.ObjectId(),
        role: "participant",
        name: "Participant B",
        email: "b@example.test",
      };

      capturedPrompts = [];
      aiCallIndex = 0;

      t.mock.method(
        openRouterClient.chat.completions,
        "create",
        async (request) => {
          aiCallIndex += 1;
          capturedPrompts.push(request.messages[1].content);
          const score = Math.min(10, 6 + aiCallIndex);
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    technicalScore: score,
                    designScore: score,
                    viabilityScore: score,
                    noveltyScore: score,
                    overallScore: score,
                    domain: "Web Platform",
                    trackMatch: "Good fit",
                    summary: `Evaluation run #${aiCallIndex}`,
                    strengths: [`Strength ${aiCallIndex}`],
                    weaknesses: [`Weakness ${aiCallIndex}`],
                    shortlistRecommendation: score >= 8,
                    shortlistReason: `Reason #${aiCallIndex}`,
                  }),
                },
              },
            ],
          };
        }
      );

      let uploadCounter = 0;
      t.mock.method(
        storageService,
        "upload",
        async () => `https://files.example.test/doc-${++uploadCounter}.pdf`
      );
      t.mock.method(storageService, "delete", async () => true);
      t.mock.method(emailService, "sendMailHelper", async () => {});
      t.mock.method(screeningQueue, "enqueue", () => {});

      queue = new ScreeningQueue({
        autoStart: false,
        autoDrain: false,
        extractText: async () => ({
          success: true,
          text: "Extracted project proposal detailing architecture, UX, and feasibility.",
          error: null,
        }),
      });

      const axios = require("axios");
      t.mock.method(axios, "get", async () => ({
        data: Buffer.from("fake pdf bytes"),
      }));

      event = await Event.create({
        organizer: organizer._id,
        title: "Hackathon 2099",
        description: "Multi-round hackathon",
        eventStart: new Date("2099-01-01"),
        eventEnd: new Date("2099-01-05"),
        status: "published",
        evaluationCriteria: [
          { name: "Event Technical", description: "Event code quality", weight: 60 },
          { name: "Event Pitch", description: "Event presentation", weight: 40 },
        ],
      });

      await Registration.create([
        {
          event: event._id,
          participant: participantA._id,
          registrationType: "solo",
          status: "registered",
        },
        {
          event: event._id,
          participant: participantB._id,
          registrationType: "solo",
          status: "registered",
        },
      ]);
    });

    async function createTestSubmission(user, roundId = null, title = "Project") {
      return invokeHandler(createSubmissionHandler, {
        params: { eventId: String(event._id) },
        user,
        body: {
          projectTitle: title,
          projectDescription: "Submission description",
          repoUrl: "https://github.com/example/project",
          ...(roundId ? { roundId: String(roundId) } : {}),
        },
        file: { originalname: "proposal.pdf", size: 128 },
      });
    }

    test("uses different round-specific rubrics across rounds and falls back to event rubric when round has none", async () => {
      const [round1, round2, round3] = await Round.create([
        {
          event: event._id,
          name: "Round 1 - Ideation",
          order: 1,
          status: "active",
          rubrics: [
            { name: "Problem Fit", weight: 75, description: "Clarity of problem" },
            { name: "Feasibility", weight: 25, description: "Initial scope" },
          ],
        },
        {
          event: event._id,
          name: "Round 2 - Finals",
          order: 2,
          status: "active",
          rubrics: [
            { name: "Working Build", weight: 80, description: "Live prototype" },
            { name: "Scalability", weight: 20, description: "Architecture" },
          ],
        },
        {
          event: event._id,
          name: "Round 3 - No Custom Rubric",
          order: 3,
          status: "active",
          rubrics: [],
        },
      ]);

      const sub1Res = await createTestSubmission(participantA, round1._id, "R1 Sub");
      const sub2Res = await createTestSubmission(participantA, round2._id, "R2 Sub");
      const sub3Res = await createTestSubmission(participantA, round3._id, "R3 Sub");
      assert.equal(sub1Res.status, 201);
      assert.equal(sub2Res.status, 201);
      assert.equal(sub3Res.status, 201);

      await queue.processNext();
      await queue.processNext();
      await queue.processNext();

      assert.equal(capturedPrompts.length, 3);
      assert.match(capturedPrompts[0], /Problem Fit \(75% weight\)/);
      assert.match(capturedPrompts[1], /Working Build \(80% weight\)/);
      assert.match(capturedPrompts[2], /Event Technical \(60% weight\)/);

      const [saved1, saved2, saved3] = await Promise.all([
        Submission.findById(sub1Res.data.submission._id).lean(),
        Submission.findById(sub2Res.data.submission._id).lean(),
        Submission.findById(sub3Res.data.submission._id).lean(),
      ]);

      assert.equal(saved1.aiAnalysis.rubricSnapshot.source, "round");
      assert.equal(saved1.aiAnalysis.rubricSnapshot.roundId, String(round1._id));
      assert.equal(saved2.aiAnalysis.rubricSnapshot.source, "round");
      assert.equal(saved2.aiAnalysis.rubricSnapshot.roundId, String(round2._id));
      assert.notEqual(
        saved1.aiAnalysis.rubricSnapshot.version,
        saved2.aiAnalysis.rubricSnapshot.version
      );
      assert.equal(saved3.aiAnalysis.rubricSnapshot.source, "event");
      assert.equal(saved3.aiAnalysis.rubricSnapshot.roundId, null);
    });

    test("preserves immutable historical snapshot when round rubric is edited and submission is re-screened", async () => {
      const round = await Round.create({
        event: event._id,
        name: "Qualifier",
        order: 1,
        status: "active",
        rubrics: [
          { name: "Original Criterion A", weight: 50, description: "V1 desc" },
          { name: "Original Criterion B", weight: 50, description: "V1 desc B" },
        ],
      });

      const created = await createTestSubmission(participantA, round._id, "Iterative App");
      const subId = created.data.submission._id;
      await queue.processNext();

      const afterFirst = await Submission.findById(subId).lean();
      const firstVersion = afterFirst.aiAnalysis.rubricSnapshot.version;
      assert.equal(afterFirst.aiAnalysis.rubricSnapshot.source, "round");
      assert.equal(afterFirst.aiAnalysis.screeningHistory.length, 0);

      // Modify the round rubric in place
      await Round.findByIdAndUpdate(round._id, {
        $set: {
          rubrics: [
            { name: "Updated Criterion A", weight: 85, description: "V2 desc" },
            { name: "Updated Criterion B", weight: 15, description: "V2 desc B" },
          ],
        },
      });

      // Trigger re-screen twice (simulating accidental retry before queue runs)
      const rescreen1 = await invokeHandler(reScreenHandler, {
        params: { id: String(subId) },
        user: organizer,
      });
      const rescreen2 = await invokeHandler(reScreenHandler, {
        params: { id: String(subId) },
        user: organizer,
      });
      assert.equal(rescreen1.status, 200);
      assert.equal(rescreen2.status, 200);

      // Only one history entry should be archived for run 1
      const pendingDoc = await Submission.findById(subId).lean();
      assert.equal(pendingDoc.aiAnalysis.screeningHistory.length, 1);

      await queue.processNext();

      const afterSecond = await Submission.findById(subId).lean();
      assert.equal(afterSecond.status, "screened");
      assert.equal(afterSecond.aiAnalysis.screeningHistory.length, 1);

      const archivedSnapshot = afterSecond.aiAnalysis.screeningHistory[0].rubricSnapshot;
      const currentSnapshot = afterSecond.aiAnalysis.rubricSnapshot;

      // Historical snapshot remained completely immutable despite Round edit
      assert.equal(archivedSnapshot.version, firstVersion);
      assert.deepEqual(archivedSnapshot.criteria, [
        { name: "Original Criterion A", description: "V1 desc", weight: 50 },
        { name: "Original Criterion B", description: "V1 desc B", weight: 50 },
      ]);

      // New snapshot reflects updated round rubric and distinguishable version
      assert.notEqual(currentSnapshot.version, firstVersion);
      assert.deepEqual(currentSnapshot.criteria, [
        { name: "Updated Criterion A", description: "V2 desc", weight: 85 },
        { name: "Updated Criterion B", description: "V2 desc B", weight: 15 },
      ]);
      assert.match(capturedPrompts[1], /Updated Criterion A \(85% weight\)/);
    });

    test("single and batch screening produce consistent round-aware evaluations and preserve history", async () => {
      const round = await Round.create({
        event: event._id,
        name: "Batch Round",
        order: 1,
        status: "active",
        rubrics: [
          { name: "Code Rigor", weight: 65, description: "Tests and structure" },
          { name: "UX Polish", weight: 35, description: "Usability" },
        ],
      });

      const subA = await createTestSubmission(participantA, round._id, "Alpha");
      const subB = await createTestSubmission(participantB, round._id, "Beta");
      const idA = subA.data.submission._id;
      const idB = subB.data.submission._id;

      // Single initial screening via queue
      await queue.processNext();
      await queue.processNext();

      const beforeBatchA = await Submission.findById(idA).lean();
      const beforeBatchB = await Submission.findById(idB).lean();
      assert.equal(
        beforeBatchA.aiAnalysis.rubricSnapshot.version,
        beforeBatchB.aiAnalysis.rubricSnapshot.version
      );

      // Update round rubric, then trigger batch-screen
      await Round.findByIdAndUpdate(round._id, {
        $set: {
          rubrics: [
            { name: "Code Rigor", weight: 50, description: "Tests and structure" },
            { name: "UX Polish", weight: 50, description: "Usability" },
          ],
        },
      });

      const batchRes = await invokeHandler(batchScreenHandler, {
        params: { eventId: String(event._id) },
        user: organizer,
      });
      assert.equal(batchRes.status, 200);
      assert.equal(batchRes.data.count, 2);

      // Process both queued jobs
      await queue.processNext();
      await queue.processNext();

      const [afterBatchA, afterBatchB] = await Promise.all([
        Submission.findById(idA).lean(),
        Submission.findById(idB).lean(),
      ]);

      assert.equal(afterBatchA.aiAnalysis.screeningHistory.length, 1);
      assert.equal(afterBatchB.aiAnalysis.screeningHistory.length, 1);
      assert.equal(
        afterBatchA.aiAnalysis.screeningHistory[0].rubricSnapshot.version,
        beforeBatchA.aiAnalysis.rubricSnapshot.version
      );
      assert.equal(
        afterBatchA.aiAnalysis.rubricSnapshot.version,
        afterBatchB.aiAnalysis.rubricSnapshot.version
      );
      assert.notEqual(
        afterBatchA.aiAnalysis.rubricSnapshot.version,
        beforeBatchA.aiAnalysis.rubricSnapshot.version
      );
    });

    test("handles legacy submissions without round or snapshot metadata and rejects cross-event round rubrics", async () => {
      const otherEvent = await Event.create({
        organizer: organizer._id,
        title: "Foreign Event",
        description: "Other",
        eventStart: new Date("2099-02-01"),
        eventEnd: new Date("2099-02-02"),
        status: "published",
      });
      const foreignRound = await Round.create({
        event: otherEvent._id,
        name: "Foreign Round",
        order: 1,
        status: "active",
        rubrics: [{ name: "Foreign Only", weight: 100, description: "Secret" }],
      });

      // Remove event evaluationCriteria so default fallback is exercised on cross-event mismatch
      await Event.findByIdAndUpdate(event._id, { $set: { evaluationCriteria: [] } });

      // Legacy submission with no round, prior aiAnalysis lacking rubricSnapshot/screeningRunId
      const legacySub = await Submission.create({
        event: event._id,
        participant: participantA._id,
        round: null,
        projectTitle: "Legacy Sub",
        projectDescription: "Created before snapshots",
        fileUrl: "https://files.example.test/legacy.pdf",
        fileName: "legacy.pdf",
        fileSize: 100,
        fileType: "pdf",
        status: "screened",
        aiScore: 70,
        aiProcessedAt: new Date("2025-12-01T00:00:00.000Z"),
        aiAnalysis: {
          technicalScore: 7,
          designScore: 7,
          viabilityScore: 7,
          noveltyScore: 7,
          overallScore: 7,
          summary: "Legacy AI report",
          screenedAt: new Date("2025-12-01T00:00:00.000Z"),
          screeningHistory: [],
        },
      });

      // Submission pointing to a foreign event's round
      const crossEventSub = await Submission.create({
        event: event._id,
        participant: participantB._id,
        round: foreignRound._id,
        projectTitle: "Cross-Event Ref Sub",
        projectDescription: "Should never use foreign round rubric",
        fileUrl: "https://files.example.test/cross.pdf",
        fileName: "cross.pdf",
        fileSize: 100,
        fileType: "pdf",
        status: "screening_pending",
      });

      // Re-screen legacy submission via /screen route
      const screenRes = await invokeHandler(screenHandler, {
        params: { id: String(legacySub._id) },
        user: organizer,
      });
      assert.equal(screenRes.status, 200);

      await queue.processNext();
      await queue.processNext();

      const [updatedLegacy, updatedCross] = await Promise.all([
        Submission.findById(legacySub._id).lean(),
        Submission.findById(crossEventSub._id).lean(),
      ]);

      // Legacy history preserved without fabricated snapshot; new run has default snapshot
      assert.equal(updatedLegacy.aiAnalysis.screeningHistory.length, 1);
      assert.equal(updatedLegacy.aiAnalysis.screeningHistory[0].summary, "Legacy AI report");
      assert.equal(updatedLegacy.aiAnalysis.screeningHistory[0].rubricSnapshot, null);
      assert.equal(updatedLegacy.aiAnalysis.rubricSnapshot.source, "default");
      assert.deepEqual(updatedLegacy.aiAnalysis.rubricSnapshot.criteria, []);

      // Cross-event submission fell back to default rather than using foreignRound's rubric
      assert.equal(updatedCross.aiAnalysis.rubricSnapshot.source, "default");
      assert.equal(updatedCross.aiAnalysis.rubricSnapshot.roundId, null);
      assert.doesNotMatch(capturedPrompts.join("\n"), /Foreign Only/);
    });

    test("concurrent workers, mid-flight rubric edits, retries, and active-lease re-screens preserve snapshot & history integrity", async (t) => {
      const round = await Round.create({
        event: event._id,
        name: "Concurrency Round",
        order: 1,
        status: "active",
        rubrics: [
          { name: "InFlight V1", weight: 70, description: "Initial rubric" },
          { name: "Clarity", weight: 30, description: "Initial clarity" },
        ],
      });

      const subARes = await createTestSubmission(participantA, round._id, "Concurrent A");
      const subBRes = await createTestSubmission(participantB, round._id, "Concurrent B");
      const subAId = subARes.data.submission._id;
      const subBId = subBRes.data.submission._id;

      // 1. Two workers run concurrently on two queued submissions; neither loses its own evaluation
      const worker1 = new ScreeningQueue({
        autoStart: false,
        autoDrain: false,
        extractText: async () => ({
          success: true,
          text: "Concurrent project A extracted content.",
          error: null,
        }),
      });
      const worker2 = new ScreeningQueue({
        autoStart: false,
        autoDrain: false,
        extractText: async () => ({
          success: true,
          text: "Concurrent project B extracted content.",
          error: null,
        }),
      });

      await Promise.all([worker1.processNext(), worker2.processNext()]);

      const [afterFirstA, afterFirstB] = await Promise.all([
        Submission.findById(subAId).lean(),
        Submission.findById(subBId).lean(),
      ]);
      assert.equal(afterFirstA.status, "screened");
      assert.equal(afterFirstB.status, "screened");
      const v1Hash = afterFirstA.aiAnalysis.rubricSnapshot.version;
      assert.equal(afterFirstB.aiAnalysis.rubricSnapshot.version, v1Hash);

      // 2. Re-screen A while modifying the round rubric mid-flight during AI call
      await invokeHandler(reScreenHandler, {
        params: { id: String(subAId) },
        user: organizer,
      });

      const aiStarted = Promise.withResolvers();
      const allowAiFinish = Promise.withResolvers();
      let failOnce = true;

      t.mock.method(
        openRouterClient.chat.completions,
        "create",
        async (request) => {
          if (failOnce) {
            failOnce = false;
            throw new Error("Transient OpenRouter error");
          }
          capturedPrompts.push(request.messages[1].content);
          aiStarted.resolve();
          await allowAiFinish.promise;
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    technicalScore: 9,
                    designScore: 9,
                    viabilityScore: 9,
                    noveltyScore: 9,
                    overallScore: 9,
                    domain: "Web Platform",
                    trackMatch: "Good fit",
                    summary: "Mid-flight evaluation",
                    strengths: ["Resilient"],
                    weaknesses: ["None"],
                    shortlistRecommendation: true,
                    shortlistReason: "Strong",
                  }),
                },
              },
            ],
          };
        }
      );

      // First attempt fails transiently; history must not be duplicated and retryAt is cleared for immediate test retry
      await worker1.processNext();
      const afterTransientFail = await Submission.findById(subAId).lean();
      assert.equal(afterTransientFail.status, "screening_pending");
      assert.equal(afterTransientFail.aiAnalysis.screeningHistory.length, 1);

      await Submission.findByIdAndUpdate(subAId, { $set: { screeningRetryAt: new Date(Date.now() - 1000) } });

      // Start second attempt and pause while AI call is in flight
      const inFlightRun = worker1.processNext();
      await aiStarted.promise;

      // Active-lease re-screen request during processing must be rejected with 409 without clobbering lease/history
      const activeRescreenRes = await invokeHandler(reScreenHandler, {
        params: { id: String(subAId) },
        user: organizer,
      });
      assert.equal(activeRescreenRes.error?.statusCode, 409);

      // Edit round rubric in MongoDB WHILE AI call is still in flight
      await Round.findByIdAndUpdate(round._id, {
        $set: {
          rubrics: [
            { name: "PostEdit V2", weight: 90, description: "Edited mid-flight" },
            { name: "Clarity", weight: 10, description: "Edited clarity" },
          ],
        },
      });

      allowAiFinish.resolve();
      await inFlightRun;

      const afterMidFlightEdit = await Submission.findById(subAId).lean();
      assert.equal(afterMidFlightEdit.status, "screened");
      // Snapshot must match V1 (the rubric actually sent in the prompt), NOT PostEdit V2
      assert.equal(afterMidFlightEdit.aiAnalysis.rubricSnapshot.version, v1Hash);
      assert.equal(afterMidFlightEdit.aiAnalysis.rubricSnapshot.criteria[0].name, "InFlight V1");
      // Retry did not duplicate history
      assert.equal(afterMidFlightEdit.aiAnalysis.screeningHistory.length, 1);

      // 3. Subsequent re-screen picks up PostEdit V2 and preserves both prior snapshots
      t.mock.restoreAll();
      t.mock.method(
        openRouterClient.chat.completions,
        "create",
        async (request) => {
          capturedPrompts.push(request.messages[1].content);
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    technicalScore: 10,
                    designScore: 9,
                    viabilityScore: 9,
                    noveltyScore: 9,
                    overallScore: 9,
                    domain: "Web Platform",
                    trackMatch: "Good fit",
                    summary: "Post-edit evaluation",
                    strengths: ["Updated"],
                    weaknesses: ["None"],
                    shortlistRecommendation: true,
                    shortlistReason: "Top",
                  }),
                },
              },
            ],
          };
        }
      );
      const axios = require("axios");
      t.mock.method(axios, "get", async () => ({
        data: Buffer.from("fake pdf bytes"),
      }));
      t.mock.method(screeningQueue, "enqueue", () => {});

      const rescreenV2 = await invokeHandler(reScreenHandler, {
        params: { id: String(subAId) },
        user: organizer,
      });
      assert.equal(rescreenV2.status, 200);
      await worker1.processNext();

      const finalA = await Submission.findById(subAId).lean();
      assert.equal(finalA.aiAnalysis.rubricSnapshot.criteria[0].name, "PostEdit V2");
      assert.notEqual(finalA.aiAnalysis.rubricSnapshot.version, v1Hash);
      assert.equal(finalA.aiAnalysis.screeningHistory.length, 2);
      assert.equal(finalA.aiAnalysis.screeningHistory[0].rubricSnapshot.version, v1Hash);
      assert.equal(finalA.aiAnalysis.screeningHistory[1].rubricSnapshot.version, v1Hash);
      assert.notEqual(
        finalA.aiAnalysis.screeningHistory[0].screeningRunId,
        finalA.aiAnalysis.screeningHistory[1].screeningRunId
      );
    });

    test("round rubrics created, updated, and cleared via rounds API drive evaluation and preserve snapshots", async () => {
      // 1. Create round with custom rubric via POST /api/rounds/event/:eventId
      const createdRoundRes = await invokeHandler(createRoundHandler, {
        params: { eventId: String(event._id) },
        user: organizer,
        body: {
          name: "API Configured Round",
          status: "active",
          rubrics: [
            { name: "API V1 Criterion", description: "Initial API rubric", weight: 75 },
            { name: "API V1 Secondary", description: "Secondary", weight: 25 },
          ],
        },
      });
      assert.equal(createdRoundRes.status, 201);
      const roundId = createdRoundRes.data.round._id;

      // 2. Submit & screen using API V1 rubric
      const subRes = await createTestSubmission(participantA, roundId, "API Round Project");
      const subId = subRes.data.submission._id;
      await queue.processNext();

      const afterRun1 = await Submission.findById(subId).lean();
      assert.equal(afterRun1.aiAnalysis.rubricSnapshot.source, "round");
      assert.equal(afterRun1.aiAnalysis.rubricSnapshot.roundId, String(roundId));
      assert.match(capturedPrompts[0], /API V1 Criterion \(75% weight\)/);
      const v1Version = afterRun1.aiAnalysis.rubricSnapshot.version;

      // 3. Update round rubrics via PUT /api/rounds/:roundId and re-screen
      const updateRoundRes = await invokeHandler(updateRoundHandler, {
        params: { roundId: String(roundId) },
        user: organizer,
        body: {
          rubrics: [
            { name: "API V2 Criterion", description: "Updated API rubric", weight: 90 },
            { name: "API V2 Secondary", description: "Updated secondary", weight: 10 },
          ],
        },
      });
      assert.equal(updateRoundRes.status, 200);

      await invokeHandler(reScreenHandler, { params: { id: String(subId) }, user: organizer });
      await queue.processNext();

      const afterRun2 = await Submission.findById(subId).lean();
      assert.equal(afterRun2.aiAnalysis.rubricSnapshot.source, "round");
      assert.match(capturedPrompts[1], /API V2 Criterion \(90% weight\)/);
      assert.notEqual(afterRun2.aiAnalysis.rubricSnapshot.version, v1Version);
      assert.equal(afterRun2.aiAnalysis.screeningHistory.length, 1);
      assert.equal(afterRun2.aiAnalysis.screeningHistory[0].rubricSnapshot.version, v1Version);
      assert.equal(
        afterRun2.aiAnalysis.screeningHistory[0].rubricSnapshot.criteria[0].name,
        "API V1 Criterion"
      );
      const v2Version = afterRun2.aiAnalysis.rubricSnapshot.version;

      // 4. Clear round rubrics with [] via PUT /api/rounds/:roundId and re-screen -> falls back to event rubric
      const clearRoundRes = await invokeHandler(updateRoundHandler, {
        params: { roundId: String(roundId) },
        user: organizer,
        body: { rubrics: [] },
      });
      assert.equal(clearRoundRes.status, 200);
      assert.deepEqual(clearRoundRes.data.round.rubrics, []);

      await invokeHandler(reScreenHandler, { params: { id: String(subId) }, user: organizer });
      await queue.processNext();

      const afterRun3 = await Submission.findById(subId).lean();
      assert.equal(afterRun3.aiAnalysis.rubricSnapshot.source, "event");
      assert.equal(afterRun3.aiAnalysis.rubricSnapshot.roundId, null);
      assert.match(capturedPrompts[2], /Event Technical \(60% weight\)/);
      assert.equal(afterRun3.aiAnalysis.screeningHistory.length, 2);
      assert.equal(afterRun3.aiAnalysis.screeningHistory[0].rubricSnapshot.version, v1Version);
      assert.equal(afterRun3.aiAnalysis.screeningHistory[1].rubricSnapshot.version, v2Version);
    });

    test("propagates rubric database lookup failures to screening queue retry and completes with round rubric upon recovery", async (t) => {
      const round = await Round.create({
        event: event._id,
        name: "DB Retry Round",
        order: 1,
        status: "active",
        rubrics: [
          { name: "Fault Tolerance", weight: 65, description: "Error propagation" },
          { name: "Clarity", weight: 35, description: "Design clarity" },
        ],
      });

      const created = await createTestSubmission(participantA, round._id, "Retryable App");
      assert.equal(created.status, 201);
      const subId = created.data.submission._id;

      const originalRoundFindOne = Round.findOne.bind(Round);
      let failRoundLookup = true;
      t.mock.method(Round, "findOne", (...args) => {
        if (failRoundLookup) {
          failRoundLookup = false;
          throw new Error("Simulated MongoDB round lookup failure");
        }
        return originalRoundFindOne(...args);
      });

      // Attempt 1: Round DB lookup fails -> queue schedules retry and never calls OpenRouter
      await queue.processNext();
      assert.equal(capturedPrompts.length, 0);

      const afterFail = await Submission.findById(subId).lean();
      assert.equal(afterFail.status, "screening_pending");
      assert.equal(afterFail.screeningStatus, "queued");
      assert.equal(afterFail.screeningAttempts, 1);
      assert.ok(afterFail.screeningRetryAt instanceof Date);
      assert.match(afterFail.screeningLastError, /Simulated MongoDB round lookup failure/);
      assert.equal(afterFail.aiAnalysis?.rubricSnapshot ?? null, null);

      // Simulate retry backoff elapsing, then run Attempt 2 -> succeeds with round rubric
      await Submission.findByIdAndUpdate(subId, {
        $set: { screeningRetryAt: new Date(Date.now() - 1000) },
      });
      await queue.processNext();

      assert.equal(capturedPrompts.length, 1);
      assert.match(capturedPrompts[0], /Fault Tolerance \(65% weight\)/);
      const afterRecovery = await Submission.findById(subId).lean();
      assert.equal(afterRecovery.status, "screened");
      assert.equal(afterRecovery.screeningStatus, "completed");
      assert.equal(afterRecovery.screeningAttempts, 2);
      assert.equal(afterRecovery.aiAnalysis.rubricSnapshot.source, "round");
      assert.equal(afterRecovery.aiAnalysis.rubricSnapshot.roundId, String(round._id));
    });
  }
);
