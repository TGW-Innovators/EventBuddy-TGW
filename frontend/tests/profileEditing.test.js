import test from "node:test";
import assert from "node:assert/strict";
import { profileFormValues } from "../src/pages/profileEditing.js";

test("restores persisted profile values for cancel", () => {
  const user = {
    name: "Asha",
    phone: "123",
    avatar: "https://example.com/avatar.png",
    bio: "Builder",
    course: "B.Tech",
    branch: "CSE",
    college: "Example University",
    studyYear: "3rd Year",
    graduationYear: "2027",
    cgpa: "9.1",
    companyName: "Example Org",
    companyType: "Club",
    designation: "Lead",
    companyWebsite: "https://example.com",
    skills: ["React"],
    domainInterests: ["AI"],
    linkedinUrl: "https://linkedin.com/in/asha",
    githubUrl: "https://github.com/asha",
    portfolioUrl: "https://asha.example.com",
    city: "Dhaka",
    state: "Dhaka Division",
    country: "Bangladesh",
  };

  assert.deepEqual(profileFormValues(user), {
    name: "Asha",
    phone: "123",
    avatar: "https://example.com/avatar.png",
    bio: "Builder",
    degree: "B.Tech",
    branch: "CSE",
    college: "Example University",
    yearOfStudy: "3rd Year",
    graduationYear: "2027",
    cgpa: "9.1",
    organizationName: "Example Org",
    organizationType: "Club",
    designation: "Lead",
    organizationWebsite: "https://example.com",
    skills: ["React"],
    domainInterests: ["AI"],
    linkedinUrl: "https://linkedin.com/in/asha",
    githubUrl: "https://github.com/asha",
    portfolioUrl: "https://asha.example.com",
    city: "Dhaka",
    stateName: "Dhaka Division",
    country: "Bangladesh",
  });
});

test("copies array fields so edits cannot mutate the persisted profile", () => {
  const user = { skills: ["React"], domainInterests: ["AI"] };
  const values = profileFormValues(user);

  values.skills.push("Node.js");
  values.domainInterests.push("Web");

  assert.deepEqual(user.skills, ["React"]);
  assert.deepEqual(user.domainInterests, ["AI"]);
});

test("uses empty defaults for missing profile fields", () => {
  const values = profileFormValues();

  assert.equal(values.name, "");
  assert.equal(values.avatar, "");
  assert.deepEqual(values.skills, []);
  assert.deepEqual(values.domainInterests, []);
  assert.equal(values.country, "India");
});

test("canonical profile fields win over legacy aliases", () => {
  const values = profileFormValues({
    degree: "M.Tech",
    course: "B.Tech",
    yearOfStudy: "1st Year",
    studyYear: "4th Year",
    organizationName: "Canonical Org",
    companyName: "Legacy Org",
  });

  assert.equal(values.degree, "M.Tech");
  assert.equal(values.yearOfStudy, "1st Year");
  assert.equal(values.organizationName, "Canonical Org");
});
