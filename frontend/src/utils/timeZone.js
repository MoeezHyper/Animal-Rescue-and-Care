// Time zone helpers on the device (pure, Intl only). The phone's own zone is
// used automatically; there is no setting for it.
//
// Hermes supports Intl.DateTimeFormat with a timeZone, but every call is
// guarded: Asia/Karachi falls back to its fixed UTC+05:00 and any other zone to
// the phone's own offset.
import { TIME_ZONES } from './regionData';

const KARACHI = 'Asia/Karachi';
const MIN = 60 * 1000;
const pad = (n) => String(n).padStart(2, '0');

/** The phone's IANA zone ('Europe/London'), or null when Intl can't tell. */
export const deviceTimeZone = () => {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof tz === 'string' && (tz.includes('/') || tz === 'UTC') && tz.length <= 64) return tz;
  } catch (_e) {
    // no Intl time zone support
  }
  return null;
};

const validMemo = new Map();
/** A zone name Intl accepts. */
export const isValidTimeZone = (tz) => {
  if (typeof tz !== 'string' || !tz || tz.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(tz)) return false;
  if (tz === KARACHI || tz === 'UTC') return true;
  if (validMemo.has(tz)) return validMemo.get(tz);
  let ok = false;
  try {
    // eslint-disable-next-line no-new
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    ok = true;
  } catch (_e) {
    ok = false;
  }
  validMemo.set(tz, ok);
  return ok;
};

const formatters = new Map();
const formatterFor = (tz) => {
  if (!formatters.has(tz)) {
    formatters.set(
      tz,
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
    );
  }
  return formatters.get(tz);
};

const deviceOffset = (date) => -date.getTimezoneOffset();

/** Minutes to add to UTC for the wall time in `tz` at `date` (London summer: 60). */
export const offsetMinutesIn = (tz, date = new Date()) => {
  const d = date instanceof Date ? date : new Date(date);
  if (tz === KARACHI) return 300;
  if (tz === 'UTC') return 0;
  try {
    const base = Math.floor(d.getTime() / 1000) * 1000;
    const parts = {};
    formatterFor(tz)
      .formatToParts(new Date(base))
      .forEach((p) => {
        parts[p.type] = p.value;
      });
    const wall = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour) % 24,
      Number(parts.minute),
      Number(parts.second),
    );
    const off = Math.round((wall - base) / MIN);
    if (Number.isFinite(off)) return off;
  } catch (_e) {
    // fall back below
  }
  return deviceOffset(d);
};

const shifted = (tz, date) => {
  const d = date instanceof Date ? date : new Date(date);
  return new Date(d.getTime() + offsetMinutesIn(tz, d) * MIN);
};

/** Weekday (0 = Sunday) in `tz`. */
export const weekdayIn = (tz, date = new Date()) => shifted(tz, date).getUTCDay();

/** 'YYYY-MM-DD' in `tz`. */
export const dateIn = (tz, date = new Date()) => {
  const s = shifted(tz, date);
  return `${s.getUTCFullYear()}-${pad(s.getUTCMonth() + 1)}-${pad(s.getUTCDate())}`;
};

/** 'Pakistan time', 'London time', 'Buenos Aires time'. */
export const zoneLabel = (tz) => {
  if (!tz || tz === KARACHI) return 'Pakistan time';
  if (tz === 'UTC') return 'UTC';
  const known = TIME_ZONES.find((z) => z.id === tz);
  if (known) return `${known.label} time`;
  const last = String(tz).split('/').pop().replace(/_/g, ' ');
  return `${last} time`;
};

/** 'GMT+5', 'GMT+5:30', 'GMT-8', 'GMT+0' at `date`. */
export const gmtLabel = (tz, date = new Date()) => {
  const off = offsetMinutesIn(tz || KARACHI, date);
  const sign = off < 0 ? '-' : '+';
  const abs = Math.abs(off);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `GMT${sign}${h}${m ? `:${pad(m)}` : ''}`;
};

/** Does the phone's clock show a different time than `tz` right now? */
export const deviceDiffersFrom = (tz, date = new Date()) => {
  const d = date instanceof Date ? date : new Date(date);
  return deviceOffset(d) !== offsetMinutesIn(tz || KARACHI, d);
};
