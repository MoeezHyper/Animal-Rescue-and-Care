// Shared helpers for the vaccination screens (Module 10).

export const VACCINE_STATUS = {
  overdue: { label: "Overdue", emoji: "🔴", bg: "#fee2e2", text: "#b91c1c" },
  due_soon: { label: "Due soon", emoji: "🟠", bg: "#fef3c7", text: "#b45309" },
  upcoming: { label: "Upcoming", emoji: "🔵", bg: "#dbeafe", text: "#1d4ed8" },
  up_to_date: { label: "Up to date", emoji: "🟢", bg: "#d1fae5", text: "#065f46" },
  not_started: { label: "Not started", emoji: "⚪", bg: "#f1f5f9", text: "#475569" },
};

export const statusMeta = (status) => VACCINE_STATUS[status] || VACCINE_STATUS.not_started;

const pad = (n) => String(n).padStart(2, "0");

/** Today's date (device local) as YYYY-MM-DD. */
export const todayYmd = (offsetDays = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export const isIsoDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
};

/** Add days / months / years to a YYYY-MM-DD string (month-end clamped). */
export const shiftYmd = (ymd, { days = 0, months = 0, years = 0 } = {}) => {
  if (!isIsoDate(ymd)) return "";
  const d = new Date(`${ymd}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months + years * 12);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last) + days);
  return d.toISOString().slice(0, 10);
};

/** "2026-12-20" → "20 Dec 2026" */
export const formatYmd = (ymd) => {
  if (!isIsoDate(ymd)) return ymd || "—";
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

/** Human label for days until due: "in 5 days", "today", "3 days overdue". */
export const dueLabel = (days) => {
  if (days === null || days === undefined) return "";
  if (days === 0) return "due today";
  if (days === 1) return "due tomorrow";
  if (days > 0) return `in ${days} days`;
  if (days === -1) return "1 day overdue";
  return `${-days} days overdue`;
};
