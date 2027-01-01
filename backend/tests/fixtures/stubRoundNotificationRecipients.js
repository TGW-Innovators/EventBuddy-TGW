const { before, after } = require("node:test");
const Registration = require("../../models/Registration");

// Round route tests use in-memory fixtures and have no MongoDB connection.
function stubRoundNotificationRecipients() {
  const originalFind = Registration.find;
  before(() => {
    Registration.find = () => ({
      select() { return this; },
      lean: async () => [],
    });
  });
  after(() => {
    Registration.find = originalFind;
  });
}

module.exports = { stubRoundNotificationRecipients };
