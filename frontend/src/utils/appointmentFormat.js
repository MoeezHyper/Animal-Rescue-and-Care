// Display helpers for appointments. Instants from the API are ISO strings
// with an offset; everything is shown in the device's local time zone.
// Weekly hours / slot dates are clinic-local (Asia/Karachi, UTC+05:00).

export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const CLINIC_OFFSET_MIN = 300;

/** true when the device is not on Pakistan time (so slot times differ from clinic wall clock). */
export const deviceDiffersFromClinic = () => -new Date().getTimezoneOffset() !== CLINIC_OFFSET_MIN;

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

export const formatFee = (fee) => (fee === null || fee === undefined || fee === "" ? null : `Rs ${Number(fee).toLocaleString()}`);
