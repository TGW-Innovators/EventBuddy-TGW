const nodemailer = require("nodemailer");
const { escapeHtml, sanitizeEmailUrl } = require("./emailSanitizer");
const { getDashboardPathForRole } = require("./authRedirects");

// Lazy load SendGrid/Resend to prevent initial load failures
let sgMail = null;
let Resend = null;

try {
  sgMail = require("@sendgrid/mail");
} catch (e) {}

try {
  Resend = require("resend").Resend;
} catch (e) {}

/**
 * Returns a branded HTML envelope template for the OS email.
 * Includes visual Outfit/Segoe UI design styles and a mandatory unsubscribe footer.
 */
const getBaseTemplate = (content, email) => {
  const clientUrl = sanitizeEmailUrl(
    process.env.CLIENT_URL || process.env.FRONTEND_URL || "http://localhost:5173",
    "http://localhost:5173"
  );
  const unsubUrl = `${clientUrl}/unsubscribe?email=${encodeURIComponent(email || "")}`;
  const safeClientUrl = escapeHtml(clientUrl);
  const safeUnsubUrl = escapeHtml(unsubUrl);

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>EventBuddy OS</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #0f172a; color: #ffffff; margin: 0; padding: 0; }
    .container { max-width: 600px; margin: 0 auto; padding: 20px; background-color: #0f172a; }
    .header { text-align: center; padding: 20px 0; border-bottom: 2px solid #8b5cf6; }
    .logo { color: #10b981; font-size: 28px; font-weight: bold; margin: 0; text-decoration: none; }
    .logo span { color: #8b5cf6; }
    .content { padding: 30px 20px; background-color: #1e293b; border-radius: 12px; margin-top: 20px; border: 1px solid rgba(255, 255, 255, 0.05); }
    .footer { text-align: center; padding: 20px; color: #64748b; font-size: 12px; }
    .btn { display: inline-block; padding: 12px 24px; background: linear-gradient(135deg, #8b5cf6 0%, #10b981 100%); color: white !important; text-decoration: none; border-radius: 8px; font-weight: bold; margin: 20px 0; text-align: center; }
    .btn-decline { display: inline-block; padding: 12px 24px; background: #ef4444; color: white !important; text-decoration: none; border-radius: 8px; font-weight: bold; margin: 20px 0; text-align: center; }
    .otp-box { background: rgba(139, 92, 246, 0.1); border: 1px dashed #8b5cf6; padding: 15px; text-align: center; font-size: 32px; letter-spacing: 5px; font-weight: bold; color: #10b981; border-radius: 8px; margin: 20px 0; }
    h2 { color: #f8fafc; margin-top: 0; }
    p { color: #cbd5e1; line-height: 1.6; }
    .unsub { margin-top: 30px; border-top: 1px solid rgba(255,255,255,0.05); padding-top: 20px; font-size: 11px; color: #64748b; text-align: center; }
    .unsub a { color: #8b5cf6; text-decoration: underline; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <a href="${safeClientUrl}" class="logo">Event<span>Buddy</span></a>
    </div>
    <div class="content">
      ${content}
      <div class="unsub">
        You are receiving this because you registered or were invited to an event on EventBuddy OS.
        <br />
        <a href="${safeUnsubUrl}">Unsubscribe</a> from these communications.
      </div>
    </div>
    <div class="footer">
      <p>© ${new Date().getFullYear()} EventBuddy Hackathon Operating System. All rights reserved.</p>
    </div>
  </div>
</body>
</html>
`;
};

/**
 * Dispatches mail transport helper supporting SMTP, SendGrid, and Resend.
 */
const sendMailHelper = async ({ to, subject, html, text }) => {
  const apiKey = process.env.EMAIL_API_KEY || process.env.RESEND_API_KEY;
  const emailService = (process.env.EMAIL_SERVICE || (process.env.RESEND_API_KEY ? "resend" : "")).toLowerCase();
  const emailFrom = process.env.EMAIL_FROM || "noreply@eventbuddy.com";
  const clientUrl = process.env.CLIENT_URL || process.env.FRONTEND_URL || "http://localhost:5173";
  const unsubscribeHeaderValue = `<mailto:unsubscribe@eventbuddy.com>, <${clientUrl}/unsubscribe?email=${encodeURIComponent(to)}>`;

  if (apiKey && emailService === "sendgrid") {
    if (!sgMail) {
      sgMail = require("@sendgrid/mail");
    }
    sgMail.setApiKey(apiKey);
    const msg = {
      to,
      from: `"EventBuddy OS Support" <${emailFrom}>`,
      replyTo: `"EventBuddy OS Support" <${emailFrom}>`,
      subject,
      text,
      html,
      headers: {
        "List-Unsubscribe": unsubscribeHeaderValue,
        "X-Sender-Category": "Transactional",
        "Precedence": "bulk"
      }
    };
    return sgMail.send(msg);
  } else if (apiKey && emailService === "resend") {
    if (!Resend) {
      Resend = require("resend").Resend;
    }
    const resend = new Resend(apiKey);
    const response = await resend.emails.send({
      from: `"EventBuddy OS Support" <${emailFrom}>`,
      to,
      subject,
      text,
      html,
      headers: {
        "List-Unsubscribe": unsubscribeHeaderValue,
        "X-Sender-Category": "Transactional",
        "Precedence": "bulk"
      }
    });
    if (response.error) {
      throw new Error(response.error.message || JSON.stringify(response.error));
    }
    return response;
  } else {
    // Fallback SMTP
    const smtpUser = process.env.SMTP_USER;
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST || "smtp.gmail.com",
      port: parseInt(process.env.SMTP_PORT) || 587,
      secure: process.env.SMTP_PORT === "465",
      auth: {
        user: smtpUser,
        pass: process.env.SMTP_PASS,
      },
    });

    const mailOptions = {
      from: `"EventBuddy OS Support" <${smtpUser}>`,
      replyTo: `"EventBuddy OS Support" <${smtpUser}>`,
      to,
      subject,
      html,
      text,
      headers: {
        "List-Unsubscribe": unsubscribeHeaderValue,
        "X-Sender-Category": "Transactional",
        "Precedence": "bulk"
      }
    };

    return transporter.sendMail(mailOptions);
  }
};

const emailTemplates = require("../templates/emails/emailTemplates");

/**
 * 1. OTP Verification Email (Futuristic Template)
 */
const sendOtpEmail = async (email, otp, name) => {
  const { subject, html, text } = emailTemplates.getOtpEmail({
    name,
    otp,
    expiryMinutes: 10
  });

  await sendMailHelper({
    to: email,
    subject,
    html,
    text
  });
};

/**
 * 2. Welcome Email (Post-Registration)
 */
const sendWelcomeEmail = async (email, name, role = "participant") => {
  const clientUrl = sanitizeEmailUrl(
    process.env.CLIENT_URL || process.env.FRONTEND_URL || "http://localhost:5173",
    "http://localhost:5173"
  );
  const dashboardUrl = `${clientUrl}${getDashboardPathForRole(role)}`;

  const { subject, html, text } = emailTemplates.getWelcomeEmail({
    name,
    role,
    dashboardUrl
  });

  await sendMailHelper({
    to: email,
    subject,
    html,
    text
  });
};

/**
 * 3. Team Invitation Email
 */
const sendTeamInvitationEmail = async (email, name, inviterName, eventTitle, acceptUrl, declineUrl) => {
  const safeName = escapeHtml(name);
  const safeInviterName = escapeHtml(inviterName);
  const safeEventTitle = escapeHtml(eventTitle);
  const safeAcceptUrl = sanitizeEmailUrl(acceptUrl);
  const safeDeclineUrl = sanitizeEmailUrl(declineUrl);

  const actionLinksHtml = (safeAcceptUrl || safeDeclineUrl)
    ? `
    <div style="text-align: center; margin: 20px 0; gap: 15px;">
      ${safeAcceptUrl ? `<a href="${escapeHtml(safeAcceptUrl)}" class="btn" style="color: white; margin-right: 15px;">Accept Invitation</a>` : ""}
      ${safeDeclineUrl ? `<a href="${escapeHtml(safeDeclineUrl)}" class="btn-decline" style="color: white;">Decline Invitation</a>` : ""}
    </div>`
    : "";

  const content = `
    <h2>Hello ${safeName},</h2>
    <p><strong>${safeInviterName}</strong> has invited you to join their team for the upcoming challenge <strong>"${safeEventTitle}"</strong> on EventBuddy OS.</p>
    <p>Please review and respond to this invitation by selecting one of the actions below:</p>
    ${actionLinksHtml}
    <p>If you do not have an account registered on this email, you will be prompted to create one first.</p>
  `;

  const text = `Hello ${name},\n\n${inviterName} has invited you to join their team for the upcoming challenge "${eventTitle}" on EventBuddy OS.\n\nAccept Invitation: ${safeAcceptUrl}\nDecline Invitation: ${safeDeclineUrl}\n\nIf you do not have an account registered on this email, you will be prompted to create one first.`;

  await sendMailHelper({
    to: email,
    subject: `Invitation to join team for ${eventTitle}`,
    html: getBaseTemplate(content, email),
    text
  });
};

/**
 * 4. Registration Confirmation Email
 */
const sendRegistrationConfirmationEmail = async (email, name, eventTitle, teamName = "") => {
  const safeName = escapeHtml(name);
  const safeEventTitle = escapeHtml(eventTitle);
  const safeTeamName = escapeHtml(teamName);

  const content = `
    <h2>Registration Confirmed!</h2>
    <p>Hello ${safeName},</p>
    <p>Your registration for the event <strong>"${safeEventTitle}"</strong> is now officially <strong>Confirmed</strong>.</p>
    ${safeTeamName ? `<p>Your team: <strong>${safeTeamName}</strong></p>` : "<p>You are participating as a Solo competitor.</p>"}
    <p>You can now log in to your participant dashboard to view specifications, challenge tracks, and submit project deliverables.</p>
  `;

  const text = `Registration Confirmed!\n\nHello ${name},\n\nYour registration for the event "${eventTitle}" is now officially Confirmed.\n\n${teamName ? `Your team: ${teamName}` : "You are participating as a Solo competitor."}\n\nYou can now log in to your participant dashboard to view specifications and tracks.`;

  await sendMailHelper({
    to: email,
    subject: `Confirmed Registration: ${eventTitle}`,
    html: getBaseTemplate(content, email),
    text
  });
};

/**
 * 5. Decline Notification Email
 */
const sendDeclineNotificationEmail = async (email, name, declinerName, eventTitle) => {
  const safeName = escapeHtml(name);
  const safeDeclinerName = escapeHtml(declinerName);
  const safeEventTitle = escapeHtml(eventTitle);

  const content = `
    <h2>Invitation Declined</h2>
    <p>Hello ${safeName},</p>
    <p>We are writing to notify you that <strong>${safeDeclinerName}</strong> has declined your invitation to join your team for <strong>"${safeEventTitle}"</strong>.</p>
    <p>You can manage your team composition or add other collaborators from your participant workspace dashboard.</p>
  `;

  const text = `Invitation Declined\n\nHello ${name},\n\nWe are writing to notify you that ${declinerName} has declined your invitation to join your team for "${eventTitle}".\n\nYou can manage your team composition from your participant dashboard.`;

  await sendMailHelper({
    to: email,
    subject: `Team Invitation Declined: ${eventTitle}`,
    html: getBaseTemplate(content, email),
    text
  });
};

/**
 * 6. Password Reset Email
 */
const sendPasswordResetEmail = async (email, name, resetUrl) => {
  const safeName = escapeHtml(name);
  const safeResetUrl = sanitizeEmailUrl(resetUrl);

  const content = `
    <h2>Password Reset Request</h2>
    <p>Hello ${safeName},</p>
    <p>We received a request to reset your password for your EventBuddy OS account.</p>
    ${safeResetUrl ? `
    <p>Click the button below to set a new password. This link is valid for 30 minutes.</p>
    <div style="text-align: center; margin: 20px 0;">
      <a href="${escapeHtml(safeResetUrl)}" class="btn" style="color: white;">Reset Password</a>
    </div>` : ""}
    <p>If you did not make this request, you can safely ignore this email — your password will remain unchanged.</p>
  `;

  const text = `Hello ${name},\n\nWe received a request to reset your password for your EventBuddy OS account. Please reset your password by clicking this link:\n\n${safeResetUrl}\n\nThis link is valid for 30 minutes.\n\nIf you did not make this request, you can safely ignore this email.`;

  await sendMailHelper({
    to: email,
    subject: "Reset your EventBuddy password",
    html: getBaseTemplate(content, email),
    text
  });
};

/**
 * 7. Waitlist Status Notifications
 */
const sendWaitlistJoinedEmail = async (email, name, eventTitle, teamName = "") => {
  const safeName = escapeHtml(name);
  const safeEventTitle = escapeHtml(eventTitle);
  const safeTeamName = escapeHtml(teamName);
  const content =
    "<h2>You are on the waitlist</h2>" +
    "<p>Hello " + safeName + ",</p>" +
    "<p>" + (safeTeamName ? "Your team <strong>" + safeTeamName + "</strong> is" : "You are") +
    " on the waitlist for <strong>" + safeEventTitle + "</strong>.</p>" +
    "<p>Your place is held in the event first-in, first-out queue. We will email you if enough seats become available and your registration is promoted.</p>";
  const text =
    "You are on the waitlist\n\nHello " + name + ",\n\n" +
    (teamName ? "Your team " + teamName + " is" : "You are") +
    " on the waitlist for " + eventTitle + ". The queue is first-in, first-out. We will email you if enough seats become available and your registration is promoted.";

  await sendMailHelper({
    to: email,
    subject: "Waitlist update: " + eventTitle,
    html: getBaseTemplate(content, email),
    text,
  });
};

const sendWaitlistPromotionEmail = async (email, name, eventTitle, teamName = "") => {
  const safeName = escapeHtml(name);
  const safeEventTitle = escapeHtml(eventTitle);
  const safeTeamName = escapeHtml(teamName);
  const content =
    "<h2>Your waitlist place has been promoted!</h2>" +
    "<p>Hello " + safeName + ",</p>" +
    "<p>" + (safeTeamName ? "Your team <strong>" + safeTeamName + "</strong> has" : "Your registration has") +
    " been promoted from the waitlist and is now <strong>confirmed</strong> for <strong>" + safeEventTitle + "</strong>.</p>" +
    "<p>You can now open EventBuddy to view your event workspace and participant information.</p>";
  const text =
    "Your waitlist place has been promoted!\n\nHello " + name + ",\n\n" +
    (teamName ? "Your team " + teamName + " has" : "Your registration has") +
    " been promoted from the waitlist and is now confirmed for " + eventTitle + ".";

  await sendMailHelper({
    to: email,
    subject: "Registration confirmed: " + eventTitle,
    html: getBaseTemplate(content, email),
    text,
  });
};
module.exports = {
  sendMailHelper,
  sendOtpEmail,
  sendWelcomeEmail,
  sendTeamInvitationEmail,
  sendRegistrationConfirmationEmail,
  sendWaitlistJoinedEmail,
  sendWaitlistPromotionEmail,
  sendDeclineNotificationEmail,
  sendPasswordResetEmail,
  emailTemplates
};
