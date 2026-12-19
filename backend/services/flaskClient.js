const axios = require('axios');
const FormData = require('form-data');

// HTTP client for the Flask AI service (inference + OCR).

const FLASK_URL = (process.env.FLASK_AI_URL || 'http://localhost:5001').replace(/\/+$/, '');

// Connection-level failures worth one retry (the service may be restarting).
const RETRYABLE = ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE'];
// The service is not running / not reachable at FLASK_AI_URL.
const UNREACHABLE = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * POST a file as multipart `file` to the Flask service and return response.data.
 * `fields` adds optional text fields ({ date_order: 'mdy' }); older services ignore them.
 * Retries once on connection errors; throws the last axios error otherwise.
 */
const postFile = async (endpoint, buffer, {
  mimetype, filename = 'upload', timeout = 60000, fields,
} = {}) => {
  const maxAttempts = 2;
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const form = new FormData();
      form.append('file', buffer, { filename, contentType: mimetype });
      if (fields && typeof fields === 'object') {
        for (const [name, value] of Object.entries(fields)) {
          if (value !== undefined && value !== null) form.append(name, String(value));
        }
      }
      const response = await axios.post(`${FLASK_URL}${endpoint}`, form, {
        headers: form.getHeaders(),
        timeout,
        maxContentLength: 50 * 1024 * 1024,
        maxBodyLength: 50 * 1024 * 1024,
      });
      return response.data;
    } catch (err) {
      lastError = err;
      const retry = !err.response && RETRYABLE.includes(err.code) && attempt < maxAttempts;
      if (!retry) break;
      await sleep(800);
    }
  }
  throw lastError;
};

/** True when the error means the service could not be reached at all. */
const isUnreachable = (err) => !err?.response && UNREACHABLE.includes(err?.code);

/** True when our own request timeout fired while waiting for the service. */
const isTimeout = (err) => !err?.response && err?.code === 'ECONNABORTED';

/** Cheap reachability probe for /health?detail=1. */
const ping = async (timeout = 3000) => {
  try {
    const res = await axios.get(`${FLASK_URL}/health`, { timeout, validateStatus: () => true });
    return res.status < 500 ? 'ok' : 'error';
  } catch {
    return 'unreachable';
  }
};

module.exports = { FLASK_URL, postFile, isUnreachable, isTimeout, ping };
