// Time zone helpers built on Node's Intl (full ICU), daylight saving aware.
//
// Dates are 'YYYY-MM-DD' strings and times are minutes after local midnight,
// like utils/slots.js. Asia/Karachi (UTC+05:00, no DST) and UTC take a fast
// path with a constant offset, so their results are exactly what the old fixed
// offset code produced and never depend on the server's ICU data.
//
// Any zone that is not a valid IANA name falls back to DEFAULT_TZ.

const DEFAULT_TZ = 'Asia/Karachi';
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

const FIXED = { 'Asia/Karachi': 300, UTC: 0 };

const TZ_RE = /^[A-Za-z][A-Za-z0-9_+\-/]*$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_MEMO = 500;

const pad = (n) => String(n).padStart(2, '0');

/** 'YYYY-MM-DD' -> { y, m, d } or null if not a real calendar date. */
const parseDate = (str) => {
  const m = DATE_RE.exec(String(str || ''));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return null;
  return { y, m: mo, d };
};

/** dateStr + n days -> 'YYYY-MM-DD' */
const addDays = (dateStr, n) => {
  const p = parseDate(dateStr);
  const d = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

const validMemo = new Map();

/** A usable IANA zone name ('Europe/London', 'UTC'). Memoised. */
const isValidTimeZone = (tz) => {
  if (typeof tz !== 'string' || !tz || tz.length > 64 || !TZ_RE.test(tz)) return false;
  if (Object.prototype.hasOwnProperty.call(FIXED, tz)) return true;
  if (validMemo.has(tz)) return validMemo.get(tz);
  let ok = false;
  try {
    // eslint-disable-next-line no-new
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    ok = true;
  } catch (_e) {
    ok = false;
  }
  if (validMemo.size >= MAX_MEMO) validMemo.clear();
  validMemo.set(tz, ok);
  return ok;
};

/** tz when valid, else DEFAULT_TZ. */
const zoneOr = (tz, fallback = DEFAULT_TZ) => (isValidTimeZone(tz) ? tz : fallback);

const formatters = new Map();
const formatterFor = (tz) => {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    if (formatters.size >= MAX_MEMO) formatters.clear();
    formatters.set(tz, f);
  }
  return f;
};

/** Minutes to add to UTC to get the wall time in `tz` at instant `ms` (London summer: 60). */
const offsetMinutesAt = (tz, ms) => {
  const zone = zoneOr(tz);
  if (Object.prototype.hasOwnProperty.call(FIXED, zone)) return FIXED[zone];
  try {
    const base = Math.floor(ms / 1000) * 1000;
    const parts = {};
    for (const p of formatterFor(zone).formatToParts(new Date(base))) parts[p.type] = p.value;
    const wall = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour) % 24,
      Number(parts.minute),
      Number(parts.second),
    );
    const off = Math.round((wall - base) / MIN);
    return Number.isFinite(off) ? off : FIXED[DEFAULT_TZ];
  } catch (_e) {
    return FIXED[DEFAULT_TZ];
  }
};

/** Instant -> wall clock in `tz`: { date: 'YYYY-MM-DD', minutes, seconds, ms, dow } (dow 0 = Sunday). */
const partsIn = (tz, ms) => {
  const local = new Date(ms + offsetMinutesAt(tz, ms) * MIN);
  return {
    date: `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`,
    minutes: local.getUTCHours() * 60 + local.getUTCMinutes(),
    seconds: local.getUTCSeconds(),
    ms: local.getUTCMilliseconds(),
    dow: local.getUTCDay(),
  };
};

/** Today's date in `tz`. */
const todayIn = (tz, now = Date.now()) => partsIn(tz, now).date;

/**
 * Wall clock (date + minutes after midnight) in `tz` -> epoch ms.
 * null when that wall time does not exist (skipped by a DST change, or a bad date);
 * the earlier instant when it happens twice (the repeated hour in autumn).
 */
const zonedToEpoch = (tz, dateStr, minutes) => {
  const p = parseDate(dateStr);
  const mins = Number(minutes);
  if (!p || !Number.isFinite(mins)) return null;
  const zone = zoneOr(tz);
  const guess = Date.UTC(p.y, p.m - 1, p.d, 0, mins);
  if (Object.prototype.hasOwnProperty.call(FIXED, zone)) return guess - FIXED[zone] * MIN;

  // Offsets in force around that wall time: both sides of a nearby DST change.
  const candidates = new Set();
  const first = guess - offsetMinutesAt(zone, guess) * MIN;
  candidates.add(first);
  candidates.add(guess - offsetMinutesAt(zone, first) * MIN);
  candidates.add(guess - offsetMinutesAt(zone, guess - DAY) * MIN);
  candidates.add(guess - offsetMinutesAt(zone, guess + DAY) * MIN);

  const wantMinutes = ((mins % 1440) + 1440) % 1440;
  const wantDate = mins >= 0 && mins < 1440 ? dateStr : addDays(dateStr, Math.floor(mins / 1440));
  const hits = [...candidates].filter((c) => {
    const q = partsIn(zone, c);
    return q.date === wantDate && q.minutes === wantMinutes && q.seconds === 0;
  });
  return hits.length ? Math.min(...hits) : null;
};

/** '+05:00', '-07:00', '+00:00' for an offset in minutes. */
const offsetLabel = (off) => {
  const sign = off < 0 ? '-' : '+';
  const abs = Math.abs(off);
  return `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
};

/** Instant -> ISO string with the zone's real offset at that instant ('2027-03-28T09:00:00+01:00'). */
const toZonedIso = (tz, ms) => {
  const off = offsetMinutesAt(tz, ms);
  return new Date(ms + off * MIN).toISOString().slice(0, 19) + offsetLabel(off);
};

/** First existing instant of a local day (midnight, or the end of a DST gap at midnight). */
const startOfDayIn = (tz, dateStr) => {
  const exact = zonedToEpoch(tz, dateStr, 0);
  if (exact !== null) return exact;
  for (let m = 15; m <= 240; m += 15) {
    const e = zonedToEpoch(tz, dateStr, m);
    if (e !== null) return e;
  }
  // Should never happen; behave like a fixed offset.
  const p = parseDate(dateStr);
  return Date.UTC(p.y, p.m - 1, p.d) - offsetMinutesAt(tz, Date.UTC(p.y, p.m - 1, p.d)) * MIN;
};

/** UTC range [start, end) covering one local day in `tz` (23, 24 or 25 hours). */
const dayRangeIn = (tz, dateStr) => ({
  start: startOfDayIn(tz, dateStr),
  end: startOfDayIn(tz, addDays(dateStr, 1)),
});

/** Epoch ms of the first instant of the current month in `tz`. */
const startOfMonthIn = (tz, now = Date.now()) => startOfDayIn(tz, `${todayIn(tz, now).slice(0, 8)}01`);

module.exports = {
  DEFAULT_TZ,
  isValidTimeZone,
  zoneOr,
  offsetMinutesAt,
  offsetLabel,
  partsIn,
  todayIn,
  zonedToEpoch,
  toZonedIso,
  startOfDayIn,
  dayRangeIn,
  startOfMonthIn,
  addDays,
  parseDate,
};
