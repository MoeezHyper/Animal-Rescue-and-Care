// Idempotent scan uploads.
//
// The app saves on-device scans in the background and retries until the
// upload goes through. A retry after a lost response (timeout, app killed,
// connection dropped after the server already saved) must not create a second
// history row, so the app sends a client-generated id with every attempt:
// multipart text field `client_scan_id` (a UUID). The id is stored in the row's
// JSON (ai_predictions.result.client_scan_id,
// medical_records.structured_data._meta.client_scan_id) and a later upload with
// the same id from the same user returns that row instead of inserting again.
// No schema change: the lookup is a JSONB filter.
const { isUuid } = require('./validation');

class ClientScanIdError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ClientScanIdError';
  }
}

/**
 * Read the optional `client_scan_id` field. Returns null when absent/blank,
 * the lower-cased UUID otherwise. Throws ClientScanIdError when malformed.
 */
const parseClientScanId = (raw) => {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw new ClientScanIdError('client_scan_id must be a single UUID');
  const value = raw.trim();
  if (!value || value === 'null' || value === 'undefined') return null;
  if (!isUuid(value)) throw new ClientScanIdError('client_scan_id must be a UUID');
  return value.toLowerCase();
};

/** The 400 body for a malformed client_scan_id. */
const invalidClientScanBody = (err) => ({
  success: false,
  error: 'invalid_client_scan_id',
  code: 'INVALID_CLIENT_SCAN_ID',
  message: err.message,
});

// Serialises uploads that carry the same (user, client id) inside this
// process, so two overlapping attempts (a retry sent while the first request
// is still being processed) can't both miss the lookup and insert twice.
const locks = new Map();

const withScanLock = async (key, fn) => {
  const previous = locks.get(key) || Promise.resolve();
  let release;
  const mine = new Promise((resolve) => { release = resolve; });
  const tail = previous.then(() => mine);
  locks.set(key, tail);
  try {
    await previous;
    return await fn();
  } finally {
    release();
    if (locks.get(key) === tail) locks.delete(key);
  }
};

module.exports = { ClientScanIdError, parseClientScanId, invalidClientScanBody, withScanLock, _locks: locks };
