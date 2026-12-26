// Small shared helpers for the module 7–12 screens (records, reports,
// appointments, vaccinations, adoption, donations).
import { useCallback, useEffect, useRef } from 'react';
import { rateLimitMessage } from './rateLimit';

// Android runs edge-to-edge (the window is not resized for the keyboard), so
// KeyboardAvoidingView has to pad on both platforms. Where the window *is*
// resized, KAV measures no overlap and adds no padding.
export const KEYBOARD_BEHAVIOR = 'padding';

const GENERIC_AXIOS = /^request failed with status code \d+$/i;

/**
 * User-facing text for an error from the shared axios client
 * (Error with `.status`, `.data`, `.message`) or from expo / fetch.
 */
export const errorMessage = (err, fallback = 'Something went wrong. Please try again.') => {
  if (!err) return fallback;
  const msg = String(err.message || '').trim();
  const lower = msg.toLowerCase();
  if (!err.status) {
    if (lower.includes('timeout') || lower.includes('timed out')) {
      return 'The server took too long to respond. Check your connection and try again.';
    }
    if (lower.includes('network')) {
      return "Can't reach the server. Check your internet connection and try again.";
    }
  }
  if (!msg || GENERIC_AXIOS.test(msg)) {
    if (err.status >= 500) return 'The server ran into a problem. Please try again in a moment.';
    if (err.status === 429) return rateLimitMessage(err.retryAfterMs);
    if (err.status === 404) return 'Not found. It may have been removed.';
    if (err.status === 403) return "You don't have permission to do that.";
    return fallback;
  }
  return msg;
};

/** Local calendar date (YYYY-MM-DD) of a UTC timestamp, or '' when invalid. */
export const localDateKey = (ts) => {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** ref.current is false once the component has unmounted. */
export function useMountedRef() {
  const ref = useRef(true);
  useEffect(() => {
    ref.current = true;
    return () => { ref.current = false; };
  }, []);
  return ref;
}

/**
 * Removes a field's error as soon as its value changes, so a corrected field
 * doesn't stay red until the next submit. `values` maps each error key to the
 * value it depends on.
 */
export function useClearErrorsOnEdit(setErrors, values) {
  const prev = useRef(values);
  useEffect(() => {
    const changed = Object.keys(values).filter((k) => values[k] !== prev.current[k]);
    prev.current = values;
    if (!changed.length) return;
    setErrors((cur) => (changed.some((k) => cur[k])
      ? Object.fromEntries(Object.entries(cur).filter(([k]) => !changed.includes(k)))
      : cur));
  });
}

/**
 * Double-tap guard for writes: `guard(fn)` runs `fn` unless a previous call
 * is still in flight (state updates are async, so a disabled button alone is
 * not enough for a fast double tap).
 */
export function useSingleFlight() {
  const inFlight = useRef(false);
  return useCallback(async (fn) => {
    if (inFlight.current) return undefined;
    inFlight.current = true;
    try {
      return await fn();
    } finally {
      inFlight.current = false;
    }
  }, []);
}
