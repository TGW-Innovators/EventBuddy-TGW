const test = require("node:test");
const assert = require("node:assert/strict");
const nodemailer = require("nodemailer");

const {
  escapeHtml,
  escapeHtmlWithBreaks,
  sanitizeEmailUrl,
} = require("../utils/emailSanitizer");
const emailTemplates = require("../templates/emails/emailTemplates");
const emailService = require("../utils/emailService");

test("escapeHtml & escapeHtmlWithBreaks neutralize HTML/script payloads", () => {
  const payload = `<script>alert("xss")</script>\n'&'`;
  const escaped = escapeHtml(payload);
  assert.equal(
    escaped,
    "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;\n&#39;&amp;&#39;"
  );
  assert.ok(!escaped.includes("<script>"));
  assert.ok(escapeHtmlWithBreaks("Line1\n<b>Line2</b>").includes("Line1<br>&lt;b&gt;Line2&lt;/b&gt;"));
});

test("sanitizeEmailUrl allows only http/https URLs and rejects javascript/data/control chars", () => {
  assert.equal(sanitizeEmailUrl("https://eventbuddy.io/path?a=1"), "https://eventbuddy.io/path?a=1");
  assert.equal(sanitizeEmailUrl("http://localhost:5173/reset"), "http://localhost:5173/reset");
  assert.equal(sanitizeEmailUrl("javascript:alert(1)"), "");
  assert.equal(sanitizeEmailUrl("java\tscript:alert(1)"), "");
  assert.equal(sanitizeEmailUrl("data:text/html,<script>alert(1)</script>"), "");
  assert.equal(sanitizeEmailUrl("vbscript:msgbox(1)", "https://eventbuddy.io"), "https://eventbuddy.io");
});

test("emailTemplates escape user-controlled fields and reject malicious CTA URLs", () => {
  const xssName = `<img src=x onerror="alert(1)">`;
  const xssTitle = `<script>evil()</script>`;
  const xssBody = `Hello <b>team</b>\n<svg onload=alert(1)>`;

  const announcement = emailTemplates.getAnnouncementEmail({
    name: xssName,
    eventTitle: xssTitle,
    title: xssTitle,
    body: xssBody,
    eventUrl: "javascript:alert(document.cookie)",
  });

  assert.ok(!announcement.html.includes("<script>evil()</script>"));
  assert.ok(!announcement.html.includes("<svg onload=alert(1)>"));
  assert.ok(announcement.html.includes("&lt;script&gt;evil()&lt;/script&gt;"));
  assert.ok(!announcement.html.includes("javascript:alert"));
  assert.match(announcement.html, /href="https:\/\/eventbuddy\.io\/"/);

  const otpMail = emailTemplates.getOtpEmail({
    name: xssName,
    otp: "<b>123456</b>",
    expiryMinutes: 10,
  });
  assert.ok(!otpMail.html.includes(xssName));
  assert.ok(!otpMail.html.includes("<b>123456</b>"));
  assert.ok(otpMail.html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));

  const layoutNoFallback = emailTemplates.baseEmailLayout({
    title: `T<script>`,
    preheader: `P<script>`,
    content: "<p>Body</p>",
    ctaText: `Click <script>`,
    ctaUrl: "javascript:alert(1)",
    footerNote: `Foot<script>`,
  });
  assert.ok(!layoutNoFallback.includes("javascript:"));
  assert.ok(!layoutNoFallback.includes("<script>"));
});

test("emailService escapes invitation/confirmation fields and sanitizes action URLs", async () => {
  const capturedMails = [];
  const origCreateTransport = nodemailer.createTransport;
  nodemailer.createTransport = () => ({
    sendMail: async (opts) => {
      capturedMails.push(opts);
      return { messageId: "mock-id" };
    },
  });

  try {
    await emailService.sendTeamInvitationEmail(
      "member@example.com",
      `<script>alert(1)</script>`,
      `Inviter "X"`,
      `Hack & <Build>`,
      "javascript:alert(1)",
      "https://eventbuddy.io/decline?id=1"
    );

    assert.equal(capturedMails.length, 1);
    const inviteHtml = capturedMails[0].html;
    assert.ok(!inviteHtml.includes("<script>alert(1)</script>"));
    assert.ok(inviteHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert.ok(inviteHtml.includes("Hack &amp; &lt;Build&gt;"));
    assert.ok(!inviteHtml.includes("javascript:alert(1)"));
    assert.match(inviteHtml, /href="https:\/\/eventbuddy\.io\/decline\?id=1"/);

    await emailService.sendRegistrationConfirmationEmail(
      "user@example.com",
      `Alice`,
      `<Event>`,
      `Team <One>`
    );
    const confirmHtml = capturedMails[1].html;
    assert.ok(!confirmHtml.includes("**Confirmed**"));
    assert.ok(confirmHtml.includes("<strong>Confirmed</strong>"));
    assert.ok(confirmHtml.includes("Team &lt;One&gt;"));
  } finally {
    nodemailer.createTransport = origCreateTransport;
  }
});

test("getAnnouncementEmailRecipients isolates audiences and deduplicates recipients", async () => {
  const Registration = require("../models/Registration");
  const Submission = require("../models/Submission");
  const announcementsRouter = require("../routes/announcements");

  const origRegFind = Registration.find;
  const origSubFind = Submission.find;

  Registration.find = () => ({
    populate: async () => [
      {
        participant: { name: "Alice Lead", email: "Alice@Example.com" },
        teamMembers: [
          { name: "Alice Dup", email: "alice@example.com", status: "accepted" },
          { name: "Bob Accepted", email: "bob@example.com", status: "accepted" },
          { name: "Pending Pete", email: "pending@example.com", status: "pending" },
        ],
      },
    ],
  });

  Submission.find = () => ({
    populate: async () => [
      {
        participant: { name: "Shortlisted Sam", email: "sam@example.com" },
        teamMembers: [{ name: "Sam Dup", email: "SAM@example.com" }],
      },
    ],
  });

  try {
    const regRecipients = await announcementsRouter.getAnnouncementEmailRecipients(
      "evt1",
      "registered"
    );
    assert.deepEqual(regRecipients, [
      { name: "Alice Lead", email: "alice@example.com" },
      { name: "Bob Accepted", email: "bob@example.com" },
    ]);

    const shortlistedRecipients =
      await announcementsRouter.getAnnouncementEmailRecipients("evt1", "shortlisted");
    assert.deepEqual(shortlistedRecipients, [
      { name: "Shortlisted Sam", email: "sam@example.com" },
    ]);
  } finally {
    Registration.find = origRegFind;
    Submission.find = origSubFind;
  }
});
