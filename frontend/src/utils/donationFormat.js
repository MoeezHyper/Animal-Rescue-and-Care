// Formatting helpers for the Donation & Fundraising module (PKR).

export const formatRs = (n) => {
  const v = Number(n) || 0;
  return `Rs ${v.toLocaleString("en-PK", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
};

// Short form for tight spots (stat tiles, chips): Rs 950, Rs 9,999, Rs 12.5K,
// Rs 1.2M, Rs 3.4B. Amounts under 10,000 stay exact. Pair it with the full
// formatRs in the accessibility label.
export const formatRsShort = (n) => {
  const v = Number(n) || 0;
  const abs = Math.abs(v);
  if (abs < 10000) return formatRs(Math.round(v));
  const units = [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ];
  for (const [size, suffix] of units) {
    if (abs >= size) {
      const scaled = v / size;
      // One decimal below 100 (12.5K), none above (250K); drop a trailing .0.
      const digits = Math.abs(scaled) < 100 ? 1 : 0;
      const factor = 10 ** digits;
      // Round down so Rs 999,950 shows 999K, never a misleading 1000K.
      const rounded = Math.trunc(scaled * factor) / factor;
      return `Rs ${rounded.toFixed(digits).replace(/\.0$/, "")}${suffix}`;
    }
  }
  return formatRs(v);
};

export const formatDate = (value) => {
  if (!value) return "-";
  const d = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString("en-PK", { day: "numeric", month: "short", year: "numeric" });
};

export const formatDateTime = (value) => {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return `${formatDate(value)}, ${d.toLocaleTimeString("en-PK", { hour: "numeric", minute: "2-digit" })}`;
};

export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Real calendar date in YYYY-MM-DD (rejects e.g. 2026-02-31, which Date would roll over). */
export const isIsoDate = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};

export const CATEGORY_META = {
  general: { emoji: "🐾", label: "General" },
  medical: { emoji: "🩺", label: "Medical" },
  food: { emoji: "🍖", label: "Food" },
  shelter: { emoji: "🏠", label: "Shelter" },
  rescue: { emoji: "🚑", label: "Rescue" },
  vaccination: { emoji: "💉", label: "Vaccination" },
};
export const CATEGORIES = Object.keys(CATEGORY_META);

export const METHOD_META = {
  card: { emoji: "💳", label: "Card" },
  jazzcash: { emoji: "📱", label: "JazzCash" },
  easypaisa: { emoji: "📲", label: "Easypaisa" },
};

export const methodLabel = (method, last4) => {
  const name = METHOD_META[method]?.label || method || "Payment";
  return last4 ? `${name} ****${last4}` : name;
};

export const MIN_DONATION = 100;
export const MAX_DONATION = 1000000;
export const AMOUNT_PRESETS = [500, 1000, 2500, 5000];

/** Client-side mirror of the server's amount rule. Returns an error string or null. */
export const amountError = (raw) => {
  const s = String(raw ?? "").replace(/,/g, "").trim();
  if (!s) return "Choose an amount first.";
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return "Enter a valid amount (up to 2 decimals).";
  const v = Number(s);
  if (v < MIN_DONATION) return `Minimum donation is ${formatRs(MIN_DONATION)}.`;
  if (v > MAX_DONATION) return `Maximum donation is ${formatRs(MAX_DONATION)}.`;
  return null;
};

// ── Card form helpers (display only - the server validates again) ───────────
export const formatCardNumber = (v) =>
  String(v || "").replace(/\D/g, "").slice(0, 19).replace(/(\d{4})(?=\d)/g, "$1 ");

export const formatExpiry = (v, prev = "") => {
  const digits = String(v || "").replace(/\D/g, "").slice(0, 4);
  // Let backspace remove the slash naturally.
  if (prev && String(v).length < prev.length && prev.endsWith("/")) return digits.slice(0, 1);
  if (digits.length >= 3) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  if (digits.length === 2) return `${digits}/`;
  return digits;
};

export const luhnValid = (number) => {
  const s = String(number || "").replace(/\D/g, "");
  if (s.length < 12 || s.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = s.length - 1; i >= 0; i -= 1) {
    let d = Number(s[i]);
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
};

export const isPkMobile = (v) => {
  let s = String(v || "").replace(/[\s()-]/g, "");
  if (s.startsWith("+")) s = s.slice(1);
  if (/^923\d{9}$/.test(s)) s = `0${s.slice(2)}`;
  return /^03\d{9}$/.test(s);
};

export const newIdempotencyKey = () =>
  `don-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`;
