const { test, describe } = require("node:test");
const assert = require("node:assert");
const User = require("../models/User");
const {
  applyCanonicalProfileFields,
  serializeProfileContract,
} = require("../utils/profileFields");

describe("Profile field contract", () => {
  test("legacy profile aliases write through to the canonical User fields", () => {
    const user = new User({
      name: "Alias Writer",
      email: "alias@example.com",
      role: "participant",
    });

    applyCanonicalProfileFields(user, {
      course: "B.Tech",
      studyYear: "3rd Year",
      cgpa: "8.8",
      companyName: "Campus Club",
      companyType: "college",
      companyWebsite: "https://example.edu",
    });

    assert.strictEqual(user.degree, "B.Tech");
    assert.strictEqual(user.yearOfStudy, "3rd Year");
    assert.strictEqual(user.cgpa, "8.8");
    assert.strictEqual(user.organizationName, "Campus Club");
    assert.strictEqual(user.organizationType, "college");
    assert.strictEqual(user.organizationWebsite, "https://example.edu");
  });

  test("canonical names win when both alias and canonical values are sent", () => {
    const user = new User({
      name: "Canonical Writer",
      email: "canonical@example.com",
      role: "organizer",
    });

    applyCanonicalProfileFields(user, {
      degree: "M.Tech",
      course: "B.Tech",
      yearOfStudy: "1st Year",
      studyYear: "4th Year",
      organizationName: "EventBuddy Org",
      companyName: "Old Company",
    });

    assert.strictEqual(user.degree, "M.Tech");
    assert.strictEqual(user.yearOfStudy, "1st Year");
    assert.strictEqual(user.organizationName, "EventBuddy Org");
  });

  test("serialized profile keeps canonical names and legacy aliases in sync", () => {
    const user = new User({
      name: "Serialized User",
      email: "serialized@example.com",
      role: "participant",
      degree: "B.Sc",
      yearOfStudy: "2nd Year",
      cgpa: "9.1",
      organizationName: "Lab",
      organizationType: "college",
      organizationWebsite: "https://lab.example",
    });

    const payload = serializeProfileContract(user);
    assert.deepStrictEqual(payload, {
      degree: "B.Sc",
      yearOfStudy: "2nd Year",
      cgpa: "9.1",
      organizationName: "Lab",
      organizationType: "college",
      organizationWebsite: "https://lab.example",
      course: "B.Sc",
      studyYear: "2nd Year",
      companyName: "Lab",
      companyType: "college",
      companyWebsite: "https://lab.example",
    });
  });

  test("saving academic fields raises participant profile completion", () => {
    const user = new User({
      name: "Completion User",
      email: "completion@example.com",
      role: "participant",
      college: "Tech University",
    });

    const before = user.calculateCompletionPercentage();
    applyCanonicalProfileFields(user, { course: "Computer Science" });
    const after = user.calculateCompletionPercentage();

    assert.ok(after > before);
    assert.strictEqual(user.degree, "Computer Science");
  });
});
