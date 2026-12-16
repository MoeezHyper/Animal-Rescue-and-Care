// Small Python-semantics helpers shared by the on-device pipelines, so the
// JSON they build is the JSON Flask would have sent (same rounding, casing,
// number formatting and key order).
import { pyRound } from './ocr/parse.js';

export { pyRound };

/** Math.fround alias: numpy/torch do this maths in float32. */
export const f32 = Math.fround;

const CASED_RE = /[\p{Lu}\p{Ll}\p{Lt}]/u;

/** str.title(): uppercase a cased char after an uncased one, lowercase otherwise. */
export function pyTitle(s) {
  let out = '';
  let prevCased = false;
  for (const ch of s) {
    out += prevCased ? ch.toLowerCase() : ch.toUpperCase();
    prevCased = CASED_RE.test(ch);
  }
  return out;
}

/** str.capitalize(). */
export function pyCapitalize(s) {
  if (!s) return s;
  const chars = Array.from(s);
  return chars[0].toUpperCase() + chars.slice(1).join('').toLowerCase();
}

/** f'{x:.{digits}f}' (Python rounds the exact binary value, ties to even). */
export function pyFixed(x, digits) {
  return pyRound(x, digits).toFixed(digits);
}

/**
 * Recursively sort object keys. Flask's JSON provider uses sort_keys=True, so
 * every server payload arrives key-sorted; doing the same keeps on-device
 * results indistinguishable (e.g. the order of all_emotions in the UI).
 */
export function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object' && !ArrayBuffer.isView(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortKeysDeep(value[key]);
    return out;
  }
  return value;
}

/** Index of the first maximum (np.argmax / Python max() tie behaviour). */
export function argmax(values) {
  let best = 0;
  for (let i = 1; i < values.length; i++) if (values[i] > values[best]) best = i;
  return best;
}

/** Stable sort that returns a new array (Python sorted() is stable). */
export function stableSort(arr, compare) {
  return arr
    .map((v, i) => [v, i])
    .sort((a, b) => compare(a[0], b[0]) || a[1] - b[1])
    .map((pair) => pair[0]);
}

/** Accept number[] or any TypedArray from the native module; returns a Float32Array. */
export function toFloat32(data) {
  if (data instanceof Float32Array) return data;
  if (data == null) return new Float32Array(0);
  return Float32Array.from(data);
}
