const express = require("express");
const mongoose = require("mongoose");

const router = require("../../routes/registrations");
const emailService = require("../../utils/emailService");
const { errorHandler } = require("../../utils/errorHandler");

emailService.sendRegistrationConfirmationEmail = async () => {};
emailService.sendTeamInvitationEmail = async () => {};
emailService.sendDeclineNotificationEmail = async () => {};

async function start() {
  await mongoose.connect(process.env.TEST_MONGO_URI, {
    dbName: process.env.REGISTRATION_TEST_DB,
    serverSelectionTimeoutMS: 5000,
  });

  const app = express();
  app.use(express.json());
  app.use("/api/registrations", router);
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1", () => {
    process.send(server.address().port);
  });

  process.on("disconnect", () => {
    server.closeAllConnections();
    server.close(() => mongoose.disconnect());
  });
}

start().catch((error) => {
  console.error(error);
  process.exit(1);
});
