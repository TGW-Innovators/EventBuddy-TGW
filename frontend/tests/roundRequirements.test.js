import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_ROUND_SUBMISSION_REQUIREMENTS,
  getEffectiveSubmissionRequirements,
  normalizeRoundSubmissionRequirements,
  validateSubmissionDeliverables,
} from "../src/utils/roundRequirements.js";

describe("Frontend round submission requirements (#279)", () => {
  test("normalizeRoundSubmissionRequirements preserves defaults for missing values", () => {
    assert.deepEqual(
      normalizeRoundSubmissionRequirements(undefined),
      DEFAULT_ROUND_SUBMISSION_REQUIREMENTS
    );
    assert.deepEqual(
      normalizeRoundSubmissionRequirements({ requireDemoUrl: true, requirePitchDeck: true }),
      {
        requireRepoUrl: true,
        requireDemoUrl: true,
        requireVideoUrl: false,
        requirePitchDeck: true,
      }
    );
  });

  test("getEffectiveSubmissionRequirements distinguishes general, unconfigured, and configured rounds", () => {
    assert.deepEqual(getEffectiveSubmissionRequirements(null), {
      requireRepoUrl: false,
      requireDemoUrl: false,
      requireVideoUrl: false,
      requirePitchDeck: true,
    });

    assert.deepEqual(getEffectiveSubmissionRequirements({ _id: "r1", name: "Open Round" }), {
      requireRepoUrl: false,
      requireDemoUrl: false,
      requireVideoUrl: false,
      requirePitchDeck: false,
    });

    assert.deepEqual(
      getEffectiveSubmissionRequirements({
        _id: "r2",
        submissionRequirements: {
          requireRepoUrl: true,
          requireDemoUrl: true,
          requireVideoUrl: false,
          requirePitchDeck: false,
        },
      }),
      {
        requireRepoUrl: true,
        requireDemoUrl: true,
        requireVideoUrl: false,
        requirePitchDeck: false,
      }
    );
  });

  test("validateSubmissionDeliverables validates every flag combination", () => {
    const reqs = {
      requireRepoUrl: true,
      requireDemoUrl: true,
      requireVideoUrl: false,
      requirePitchDeck: false,
    };

    assert.equal(
      validateSubmissionDeliverables(reqs, {
        projectTitle: "App",
        projectDescription: "Desc",
        repoUrl: "",
        demoUrl: "https://demo.test",
        videoUrl: "",
        selectedFile: null,
      }).valid,
      false
    );

    assert.equal(
      validateSubmissionDeliverables(reqs, {
        projectTitle: "App",
        projectDescription: "Desc",
        repoUrl: "https://github.com/org/repo",
        demoUrl: "",
        videoUrl: "",
        selectedFile: null,
      }).valid,
      false
    );

    // Optional video and optional pitch deck omitted -> valid!
    assert.equal(
      validateSubmissionDeliverables(reqs, {
        projectTitle: "App",
        projectDescription: "Desc",
        repoUrl: "https://github.com/org/repo",
        demoUrl: "https://demo.test",
        videoUrl: "",
        selectedFile: null,
      }).valid,
      true
    );

    // When requirePitchDeck is true, missing file is rejected
    assert.equal(
      validateSubmissionDeliverables(
        { ...reqs, requirePitchDeck: true },
        {
          projectTitle: "App",
          projectDescription: "Desc",
          repoUrl: "https://github.com/org/repo",
          demoUrl: "https://demo.test",
          videoUrl: "",
          selectedFile: null,
        }
      ).valid,
      false
    );
  });
});
