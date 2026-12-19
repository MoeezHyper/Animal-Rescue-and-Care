// Display helpers for appointments. Instants from the API are ISO strings
// with an offset; everything is shown in the device's local time zone.
// Weekly hours / slot dates are in the vet's own time zone (Asia/Karachi by
// default); the API says which zone (`timezone` / `vet.time_zone`).
import { formatMoney } from "./money";
import { deviceDiffersFrom } from "./timeZone";

export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export { deviceDiffersFrom };

/** true when the device clock differs from the vet's zone (Pakistan time by default). */
export const deviceDiffersFromClinic = (tz = "Asia/Karachi") => deviceDiffersFrom(tz);

const pad = (n) => String(n).padStart(2, "0");

export const formatTime = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  let h = d.getHours();
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${h}:${pad(d.getMinutes())} ${ampm}`;
};

export const formatDate = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${DAY_SHORT[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
};

export const formatDateTime = (iso) => `${formatDate(iso)} · ${formatTime(iso)}`;

/** 'YYYY-MM-DD' (calendar date, no time zone) → { dow, day, month, label } */
export const describeDate = (dateStr) => {
  const [y, m, d] = String(dateStr).split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return { dow, day: d, month: MONTHS[m - 1], label: `${DAY_SHORT[dow]}, ${d} ${MONTHS[m - 1]} ${y}` };
};

/** 'HH:MM[:SS]' → '9:00 AM' (clinic wall-clock, no conversion) */
export const formatClockTime = (t) => {
  const [hh, mm] = String(t || "").split(":").map(Number);
  if (Number.isNaN(hh)) return "";
  return `${hh % 12 || 12}:${pad(mm || 0)} ${hh >= 12 ? "PM" : "AM"}`;
};

/** Local 'YYYY-MM-DD' for a Date */
export const toDateString = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/**
 * The server sends slots grouped by the vet's own dates. Regroup them by the
 * phone's dates, starting at the phone's today, so a slot sits under the day it
 * falls on for the user. For a Pakistani user and vet this is the same list.
 */
export const groupSlotsByDeviceDay = (serverDays, count = 14, now = new Date()) => {
  const byDate = new Map();
  const seen = new Set();
  (serverDays || []).forEach((d) => {
    (Array.isArray(d?.slots) ? d.slots : []).forEach((s) => {
      const t = new Date(s?.start);
      if (!s || Number.isNaN(t.getTime()) || seen.has(s.start)) return;
      seen.add(s.start);
      const key = toDateString(t);
      if (!byDate.has(key)) byDate.set(key, []);
      byDate.get(key).push(s);
    });
  });
  const list = [];
  for (let i = 0; i < count; i += 1) {
    // Noon avoids skipping or repeating a day around a DST change.
    const date = toDateString(new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, 12));
    const slots = (byDate.get(date) || []).sort((a, b) => new Date(a.start) - new Date(b.start));
    list.push({ date, slots });
  }
  return list;
};

export const isSameLocalDay = (iso, ref = new Date()) => new Date(iso).toDateString() === ref.toDateString();

export const relativeLabel = (iso) => {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms < 0) return "Started";
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `in ${mins} min`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `in ${hours} h`;
  const days = Math.round(hours / 24);
  return `in ${days} day${days === 1 ? "" : "s"}`;
};

export const isActive = (a) => a && (a.status === "pending" || a.status === "confirmed");
export const hasStarted = (a) => new Date(a.appointment_date).getTime() <= Date.now();

/** Status label that accounts for appointments the vet never acted on. */
export const statusFor = (a) => (isActive(a) && new Date(a.appointment_date).getTime() + (a.duration_minutes || 30) * 60000 < Date.now() - 24 * 3600 * 1000 ? "missed" : a.status);

/** A fee stored in PKR, shown in the user's currency ("Rs 1,500" or "≈ £4"). */
export const formatFee = (fee) => (fee === null || fee === undefined || fee === "" ? null : formatMoney(fee));
