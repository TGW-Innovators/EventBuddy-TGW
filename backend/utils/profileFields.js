const PROFILE_FIELD_ALIASES = {
  degree: ["degree", "course"],
  yearOfStudy: ["yearOfStudy", "studyYear"],
  organizationName: ["organizationName", "companyName"],
  organizationType: ["organizationType", "companyType"],
  organizationWebsite: ["organizationWebsite", "companyWebsite"],
};

function firstDefined(body, keys) {
  for (const key of keys) {
    if (body[key] !== undefined) {
      return body[key];
    }
  }
  return undefined;
}

function applyCanonicalProfileFields(user, body) {
  const degree = firstDefined(body, PROFILE_FIELD_ALIASES.degree);
  const yearOfStudy = firstDefined(body, PROFILE_FIELD_ALIASES.yearOfStudy);
  const organizationName = firstDefined(body, PROFILE_FIELD_ALIASES.organizationName);
  const organizationType = firstDefined(body, PROFILE_FIELD_ALIASES.organizationType);
  const organizationWebsite = firstDefined(body, PROFILE_FIELD_ALIASES.organizationWebsite);

  if (degree !== undefined) user.degree = degree;
  if (yearOfStudy !== undefined) user.yearOfStudy = yearOfStudy;
  if (body.cgpa !== undefined) user.cgpa = body.cgpa;
  if (organizationName !== undefined) user.organizationName = organizationName;
  if (organizationType !== undefined) user.organizationType = organizationType;
  if (organizationWebsite !== undefined) user.organizationWebsite = organizationWebsite;
}

function serializeProfileContract(user) {
  return {
    degree: user.degree || "",
    yearOfStudy: user.yearOfStudy || "",
    cgpa: user.cgpa || "",
    organizationName: user.organizationName || "",
    organizationType: user.organizationType || "",
    organizationWebsite: user.organizationWebsite || "",
    // Legacy aliases kept so older clients still hydrate.
    course: user.degree || "",
    studyYear: user.yearOfStudy || "",
    companyName: user.organizationName || "",
    companyType: user.organizationType || "",
    companyWebsite: user.organizationWebsite || "",
  };
}

module.exports = {
  PROFILE_FIELD_ALIASES,
  applyCanonicalProfileFields,
  serializeProfileContract,
};
