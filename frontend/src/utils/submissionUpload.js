import policy from "../../../shared/submissionUploadPolicy.json" with { type: "json" };

export const validateSubmissionFile = (file) => {
  if (!file) {
    return "Please select a file to upload.";
  }

  if (file.size > policy.maxFileSizeBytes) {
    return `File size exceeds the ${policy.maxFileSizeLabel} limit.`;
  }

  const extension = file.name?.split(".").pop()?.toLowerCase();
  if (!policy.allowedExtensions.includes(extension)) {
    return `Allowed formats: ${policy.allowedExtensions.map((item) => item.toUpperCase()).join(", ")}.`;
  }

  return null;
};

export { policy as submissionUploadPolicy };
