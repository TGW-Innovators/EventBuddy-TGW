const { sanitize } = require("express-mongo-sanitize");

function configureMongoSanitization(app) {
  // Express 5 reparses req.query on access. Wrap the existing parser so every
  // read is sanitized without changing the parser's treatment of query values.
  const parseQuery = app.get("query parser fn");
  if (parseQuery) {
    app.set("query parser", (rawQuery) => sanitize(parseQuery(rawQuery)));
  }

  app.use((req, res, next) => {
    for (const field of ["body", "params", "headers"]) {
      if (req[field]) sanitize(req[field]);
    }
    next();
  });
}

module.exports = { configureMongoSanitization };
