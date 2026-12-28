class AppError extends Error {
  constructor(message, statusCode, errors) {
    super(message);
    this.statusCode = statusCode;
    if (errors) this.errors = errors;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

// Mongoose's built-in messages (enum, min, max, length, match, cast) echo the submitted value,
// so rebuild them from the schema limits. Required and invalidate() messages come from our own code.
const safeValidationMessage = (field, e) => {
  const p = e.properties || {};
  switch (e.kind) {
    case 'required':
    case 'user defined':
      return e.message;
    case 'enum':
      return `${field} must be one of: ${(p.enumValues || []).join(', ')}.`;
    case 'min':
      return `${field} must be at least ${p.min}.`;
    case 'max':
      return `${field} must be at most ${p.max}.`;
    case 'minlength':
      return `${field} must be at least ${p.minlength} characters.`;
    case 'maxlength':
      return `${field} must be at most ${p.maxlength} characters.`;
    default:
      return `Invalid ${field}.`;
  }
};

const errorHandler = (err, req, res, next) => {
  if (err.name === 'CastError') {
    err = new AppError(`Invalid ${err.path}.`, 400);
  } else if (err.name === 'ValidationError' && err.errors) {
    // Only field paths and validator messages reach the client, no stack or internals.
    // Keys hold the full path (members.0.email); e.path is only the leaf name.
    const errors = Object.entries(err.errors).map(([field, e]) => ({
      field,
      message: safeValidationMessage(field, e)
    }));
    err = new AppError(errors.map((e) => e.message).join(' '), 400, errors);
  }

  err.statusCode = err.statusCode || 500;
  err.status = err.status || 'error';

  if (err.retryAfterSeconds && typeof res.set === 'function') {
    res.set('Retry-After', String(err.retryAfterSeconds));
  } else if (err.retryAfterSeconds && typeof res.setHeader === 'function') {
    res.setHeader('Retry-After', String(err.retryAfterSeconds));
  }

  if (process.env.NODE_ENV === 'development') {
    return res.status(err.statusCode).json({
      success: false,
      status: err.status,
      message: err.message,
      ...(err.code && { code: err.code }),
      ...(err.aiUsage && { aiUsage: err.aiUsage }),
      stack: err.stack,
      error: err
    });
  }

  // Production environment response
  if (err.isOperational) {
    return res.status(err.statusCode).json({
      success: false,
      message: err.message,
      ...(err.code && { code: err.code }),
      ...(err.aiUsage && { aiUsage: err.aiUsage }),
      ...(err.errors && { errors: err.errors })
    });
  }

  // Programming or unknown errors: log and send generic response
  console.error('ERROR 💥:', err);
  return res.status(500).json({
    success: false,
    message: 'Something went wrong on our end. Please try again later.'
  });
};

module.exports = {
  AppError,
  errorHandler
};
