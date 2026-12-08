// Shared response / error helpers. One rule everywhere:
//   • 4xx — an explicit message the app can show to the user.
//   • 5xx — the real error is logged here; the client gets a generic message,
//           never raw database / storage / stack details.

const GENERIC_500 = 'Something went wrong. Please try again.';

/** An error whose status and message are safe to send to the client. */
class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.expose = status < 500;
    if (extra) this.extra = extra;
  }
}

const badRequest = (message, extra) => new HttpError(400, message, extra);
const notFound = (message = 'Not found', extra) => new HttpError(404, message, extra);

const fail = (res, status, message, extra = {}) =>
  res.status(status).json({ success: false, message, ...extra });

/**
 * Postgres / PostgREST error codes caused by the request rather than the
 * server. Returns { status, message } or null.
 */
const mapDbError = (err) => {
  switch (err?.code) {
    case '23505': return { status: 409, message: 'This record already exists.' };
    case '23503': return { status: 400, message: 'A referenced record does not exist.' };
    // not_null_violation: a required column was null/blank.
    case '23502': return { status: 400, message: 'A required field is missing.' };
    // check_violation: e.g. negative age/weight/amount, lat/lng out of range or
    // only one given, next due date not after administered date, blank name.
    case '23514': return { status: 400, message: 'One of the values is invalid or out of the allowed range. Please check the form and try again.' };
    case '22P02': return { status: 400, message: 'Invalid identifier or value.' };
    case '22001': return { status: 400, message: 'One of the values is too long.' };
    case '22003': return { status: 400, message: 'A number is out of range.' };
    case '22007':
    case '22008': return { status: 400, message: 'Invalid date or time.' };
    case 'PGRST116': return { status: 404, message: 'Not found.' }; // .single() matched no row
    case 'PGRST103': return { status: 416, message: 'Requested page is out of range.' };
    default: return null;
  }
};

/** Status + client-safe message for any thrown value. */
const describeError = (err) => {
  const status = Number(err?.status || err?.statusCode);
  // HttpError (and body-parser/multer-style errors) mark themselves `expose`.
  if (err?.expose === true && status >= 400 && status <= 599) {
    return { status, message: err.message, extra: err.extra, clientError: true };
  }
  const mapped = mapDbError(err);
  if (mapped) return { ...mapped, clientError: true };
  return { status: 500, message: GENERIC_500, clientError: false };
};

const logError = (context, err) => {
  // PostgREST errors carry the useful parts in code/details/hint.
  const meta = {};
  for (const k of ['code', 'details', 'hint', 'status']) if (err?.[k]) meta[k] = err[k];
  console.error(`${context}:`, err?.stack || err?.message || err, Object.keys(meta).length ? meta : '');
};

/**
 * Send the right response for an error caught in a controller.
 * Usage: } catch (err) { handleError(res, err, 'createPet'); }
 */
const handleError = (res, err, context = 'request') => {
  const { status, message, extra, clientError } = describeError(err);
  if (!clientError) logError(context, err);
  if (res.headersSent) return undefined;
  return fail(res, status, message, extra || {});
};

module.exports = {
  HttpError,
  badRequest,
  notFound,
  fail,
  mapDbError,
  describeError,
  handleError,
  logError,
  GENERIC_500,
};
