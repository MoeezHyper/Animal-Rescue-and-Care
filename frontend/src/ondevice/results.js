// Result objects returned by every on-device pipeline.
//
//   { ok: true,  result, engine: 'device', timings }
//   { ok: false, code, message, userError, fallback, status?, body? }
//
// userError: the input itself was rejected (wrong species, no pet, password
//   PDF, no text, ...). The screen shows the message.
// fallback:  the device could not do the job (module missing, model failed to
//   load, decoder limitation, timeout, bug). There is no server that could do
//   it instead: src/api asks the user to try again.
// status/body: for user errors, an HTTP-like status and the JSON body
//   {error, message, details, code, ...extra}, which the screens render.
import { sortKeysDeep } from './pyCompat.js';

/** Successful on-device prediction. `result` gets a fixed (sorted) key order. */
export function okResult(result, timings) {
  return { ok: true, result: sortKeysDeep(result), engine: 'device', timings: timings || {} };
}

/** The file was rejected. Body: {error, message, details, code, ...extra}. */
export function userErrorResult(status, error, message, code, extra) {
  const body = sortKeysDeep({ error, message, details: null, code, ...(extra || {}) });
  return { ok: false, code, message, userError: true, fallback: false, status, body };
}

/** The device could not finish the job. */
export function fallbackResult(code, message, cause) {
  const out = { ok: false, code, message, userError: false, fallback: true };
  if (cause !== undefined) out.cause = cause instanceof Error ? cause.message : String(cause);
  return out;
}

/**
 * Error thrown inside a pipeline to short-circuit with a prepared Result.
 * (A tagged Error rather than an Error subclass: no reliance on how Babel
 * down-levels `extends Error` for Hermes.)
 */
export function pipelineStop(result) {
  const err = new Error(result.message);
  err.name = 'PipelineStop';
  err.pipelineResult = result;
  return err;
}

export const isPipelineStop = (err) => Boolean(err && err.pipelineResult);

/** Convert anything thrown by a pipeline into a Result (never throws). */
export function resultFromError(err) {
  if (isPipelineStop(err)) return err.pipelineResult;
  const code = err && typeof err.code === 'string' ? err.code : 'E_DEVICE';
  const message = (err && err.message) || 'On-device analysis failed.';
  return fallbackResult(code, message, err);
}

/** Small monotonic-ish clock for timings (performance.now when available). */
export const now = () =>
  (typeof performance !== 'undefined' && performance && typeof performance.now === 'function'
    ? performance.now()
    : Date.now());

/** Collects named phase durations in ms. */
export function createTimer() {
  const start = now();
  const timings = {};
  return {
    timings,
    /** Run fn and add its duration to timings[name]. */
    async time(name, fn) {
      const t0 = now();
      try {
        return await fn();
      } finally {
        timings[name] = Math.round((timings[name] || 0) + (now() - t0));
      }
    },
    finish() {
      timings.totalMs = Math.round(now() - start);
      return timings;
    },
  };
}
