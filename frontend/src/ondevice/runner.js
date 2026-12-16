// Scheduling for the public on-device API (index.js): one inference at a time,
// a per-run time limit, and "never throws". Pure (no React Native imports) so
// the Node harness can test it with fake pipelines and timers.
//
// Why the time limit lives inside the queue:
//   - The clock starts when a run actually starts, so a photo queued behind a
//     long PDF is not charged for the wait (and not sent to the server early).
//   - When a run times out, its queue slot is released at once. A native call
//     that never returns therefore delays only that run, not every later one.
//   - The timed-out run is "aborted": any native call it makes after that
//     rejects immediately (code E_TIMEOUT), so it stops competing with the
//     next run for the CPU. The native module serialises each interpreter
//     itself, so an in-flight call finishing late is harmless.
//   - A run started ahead of time (index.js prefetch) can be cancelled the
//     same way (createCancelToken): its slot frees at once with E_CANCELLED.
import { fallbackResult } from './results.js';

/** Native methods a pipeline may call (wrapped by abortableNative). */
export const NATIVE_METHODS = ['loadModel', 'runImageModel', 'runModel', 'runModelBatch', 'decodeAudio', 'recognizeText', 'analyzePdf'];

const ABORT_MESSAGES = {
  E_TIMEOUT: 'On-device analysis was stopped (time limit reached).',
  E_CANCELLED: 'On-device analysis was cancelled.',
};

/**
 * A view of the native module whose calls reject (code E_TIMEOUT, or
 * `control.abortCode`) once `control.aborted` is set. Calls already in
 * flight are left alone.
 */
export function abortableNative(native, control) {
  const guarded = {};
  for (const name of NATIVE_METHODS) {
    if (typeof native[name] !== 'function') continue;
    guarded[name] = (...args) => {
      if (control.aborted) {
        const code = control.abortCode || 'E_TIMEOUT';
        const err = new Error(ABORT_MESSAGES[code] || ABORT_MESSAGES.E_TIMEOUT);
        err.code = code;
        return Promise.reject(err);
      }
      return native[name](...args);
    };
  }
  return guarded;
}

/**
 * A handle to cancel one queued/running run (pass it as run()'s third argument).
 * cancel() before the run starts: the task never runs. While it runs: its
 * native calls reject from then on and the run resolves at once to an
 * E_CANCELLED fallback (its queue slot frees, like a timeout).
 */
export function createCancelToken() {
  const token = {
    cancelled: false,
    control: null,
    onCancel: null,
    cancel() {
      if (token.cancelled) return;
      token.cancelled = true;
      if (token.control) {
        token.control.aborted = true;
        token.control.abortCode = 'E_CANCELLED';
      }
      if (typeof token.onCancel === 'function') token.onCancel();
    },
  };
  return token;
}

/**
 * @param {object} opts
 *   timeouts  { [kind]: ms }  per-run limit for each kind of run
 *   timers    optional { set, clear } (defaults: setTimeout / clearTimeout)
 * @returns run(kind, task, cancelToken?) -> Promise<Result>
 *   task(control) is the pipeline; control.aborted becomes true on timeout
 *   (or cancel). The returned promise always resolves (thrown errors become a
 *   fallback).
 */
export function createRunner({ timeouts, timers }) {
  const setTimer = (timers && timers.set) || setTimeout;
  const clearTimer = (timers && timers.clear) || clearTimeout;
  let queue = Promise.resolve();

  return function run(kind, task, cancelToken) {
    const ms = timeouts[kind];
    const start = () => {
      if (cancelToken && cancelToken.cancelled) {
        return Promise.resolve(fallbackResult('E_CANCELLED', ABORT_MESSAGES.E_CANCELLED));
      }
      const control = { aborted: false };
      let timer = null;
      const limit = new Promise((resolve) => {
        if (cancelToken) {
          cancelToken.control = control;
          cancelToken.onCancel = () => resolve(fallbackResult('E_CANCELLED', ABORT_MESSAGES.E_CANCELLED));
        }
        if (!(ms > 0)) return; // no limit configured for this kind
        timer = setTimer(() => {
          control.aborted = true;
          resolve(fallbackResult('E_TIMEOUT', `On-device analysis took longer than ${Math.round(ms / 1000)} s.`));
        }, ms);
      });
      const work = Promise.resolve().then(() => task(control));
      return Promise.race([work, limit]).finally(() => {
        if (timer !== null) clearTimer(timer);
        if (cancelToken) cancelToken.onCancel = null;
      });
    };
    const result = queue.then(start, start);
    // The slot frees as soon as this run settles or times out.
    queue = result.then(() => undefined, () => undefined);
    return result.catch((err) =>
      fallbackResult('E_DEVICE', (err && err.message) || 'On-device analysis failed.', err));
  };
}

/**
 * Which models stay loaded. Each YOLO interpreter holds ~100-150 MB of packed
 * weights + activations (YAMNet less), so keeping every model resident costs
 * ~1 GB. Policy:
 *   - `alwaysKeep` (the cat/dog species gate every image feature runs first)
 *     stays loaded;
 *   - retain(keys) unloads every other loaded model not in `keys` (called when
 *     a run of another feature starts, so only the latest feature's models stay);
 *   - unloadAll() frees everything (app going to the background).
 * Callers must not unload while a run uses a model: index.js does both inside
 * the run queue. Failed loads are not cached; unload errors are ignored.
 *
 * @param {object} opts
 *   load(key)       -> Promise<handle>
 *   unload(handle)  -> Promise<any>
 *   alwaysKeep      keys never dropped by retain()
 */
export function createModelPool({ load, unload, alwaysKeep = [] }) {
  const entries = new Map(); // key -> Promise<handle>

  function get(key) {
    let pending = entries.get(key);
    if (!pending) {
      pending = Promise.resolve().then(() => load(key));
      entries.set(key, pending);
      pending.catch(() => {
        if (entries.get(key) === pending) entries.delete(key);
      });
    }
    return pending;
  }

  async function drop(key) {
    const pending = entries.get(key);
    if (!pending) return false;
    entries.delete(key);
    let handle;
    try {
      handle = await pending;
    } catch {
      return false; // never loaded
    }
    try {
      await unload(handle);
    } catch {
      // best effort: the native side frees it on teardown anyway
    }
    return true;
  }

  return {
    get,
    /** Keys currently loaded or loading. */
    loadedKeys: () => Array.from(entries.keys()),
    /** Unload every model that is neither in `keys` nor always kept. Resolves to the unloaded keys. */
    async retain(keys) {
      const keep = new Set([...(keys || []), ...alwaysKeep]);
      const victims = Array.from(entries.keys()).filter((k) => !keep.has(k));
      const done = await Promise.all(victims.map((k) => drop(k)));
      return victims.filter((_, i) => done[i]);
    },
    /** Unload everything (including the always-kept models). */
    async unloadAll() {
      const victims = Array.from(entries.keys());
      const done = await Promise.all(victims.map((k) => drop(k)));
      return victims.filter((_, i) => done[i]);
    },
  };
}
