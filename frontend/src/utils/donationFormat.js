// Formatting helpers for the Donation & Fundraising module.
// Amounts are stored and sent in PKR; they are shown in the user's currency
// (Settings > Region, utils/money.js). For PKR the text is exactly as before.
import { formatMoney, formatPkr as formatPkrExact, parseAmount, presetsFor, toPkr } from "./money";

// 'Rs 1,500' in Pakistan; '≈ £4.00' when the user's currency is GBP.
export const formatRs = (n) => formatMoney(n);

// Short form for tight spots (stat tiles, chips): Rs 950, Rs 9,999, Rs 12.5K,
// Rs 1.2M, Rs 3.4B (or ≈ £12.5K). Amounts under 10,000 stay exact. Pair it with
// the full formatRs in the accessibility label.
export const formatRsShort = (n) => formatMoney(n, { short: true });

// Always PKR ('Rs 1,500'), for "Charged as Rs 1,400" lines.
export const formatPkr = (n) => formatPkrExact(n);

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

// Icons: PaymentMethodIcon in screens/donations/donationUi.jsx (the wallets use their real logos).
export const METHOD_META = {
  card: { label: "Card" },
  jazzcash: { label: "JazzCash" },
  easypaisa: { label: "Easypaisa" },
};

export const methodLabel = (method, last4) => {
  const name = METHOD_META[method]?.label || method || "Payment";
  return last4 ? `${name} ****${last4}` : name;
};

export const MIN_DONATION = 100;
export const MAX_DONATION = 1000000;
// PKR presets (unchanged). amountPresets() gives them in the user's currency.
export const AMOUNT_PRESETS = [500, 1000, 2500, 5000];

/** Preset amounts in the user's currency (PKR: 500, 1,000, 2,500, 5,000). */
export const amountPresets = () => presetsFor();

/**
 * What the user typed (in their currency) -> the amount in PKR, or null.
 * '150,50' is 150.50, '1,500' is 1500.
 */
export const donationAmountPkr = (raw) => {
  const v = parseAmount(raw);
  return v === null ? null : toPkr(v);
};

/**
 * Client-side mirror of the server's amount rule. `raw` is the user's text in
 * their currency; the limits are in PKR. Returns an error string or null.
 */
export const amountError = (raw) => {
  const s = String(raw ?? "").trim();
  if (!s) return "Choose an amount first.";
  const pkr = donationAmountPkr(s);
  if (pkr === null) return "Enter a valid amount (up to 2 decimals).";
  if (pkr < MIN_DONATION) return `Minimum donation is ${formatRs(MIN_DONATION)}.`;
  if (pkr > MAX_DONATION) return `Maximum donation is ${formatRs(MAX_DONATION)}.`;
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
  else if (s.startsWith("00")) s = s.slice(2); // 0092 3xx..., like the server
  if (/^923\d{9}$/.test(s)) s = `0${s.slice(2)}`;
  return /^03\d{9}$/.test(s);
};

export const newIdempotencyKey = () =>
  `don-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`;
