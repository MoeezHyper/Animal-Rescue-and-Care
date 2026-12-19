// ─────────────────────────────────────────────────────────────────────────────
// Payment gateway - TEST MODE
//
// There is no live merchant account (Stripe / JazzCash / Easypaisa), so this
// module simulates one. Controllers only ever call `validatePayment()` and
// `charge()`; to go live, replace the body of `charge()` with a call to the real
// provider's SDK/API and keep the same return shape.
//
// Test behaviour:
//   card       4242 4242 4242 4242 → success
//              4000 0000 0000 0002 → declined ("Card declined")
//              any other Luhn-valid number → success
//   jazzcash / easypaisa
//              Pakistani mobile 03XXXXXXXXX → success
//              number ending in 0000        → fails ("Wallet payment failed")
//
// Card numbers and CVVs are only held in memory for the duration of a request.
// The only thing callers may persist is `last4`.
// ─────────────────────────────────────────────────────────────────────────────
const crypto = require('crypto');

const MODE = 'test';
const PROVIDER = 'test-gateway';
const METHODS = ['card', 'jazzcash', 'easypaisa'];
const METHOD_LABELS = { card: 'Card', jazzcash: 'JazzCash', easypaisa: 'Easypaisa' };

const DECLINE_CARD = '4000000000000002';

class PaymentValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PaymentValidationError';
    this.status = 400;
    this.expose = true; // message is safe to show (utils/http handleError)
  }
}

const digitsOnly = (v) => String(v ?? '').replace(/[\s-]/g, '');

/** Luhn (mod 10) checksum. */
const luhnValid = (number) => {
  const s = digitsOnly(number);
  if (!/^\d{12,19}$/.test(s)) return false;
  let sum = 0;
  let double = false;
  for (let i = s.length - 1; i >= 0; i -= 1) {
    let d = s.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
};

/**
 * Parse "MM/YY" (also "MM/YYYY", "MMYY"). Returns { month, year } or null.
 * A card is valid through the last day of its expiry month.
 */
const parseExpiry = (value) => {
  const m = String(value ?? '').trim().match(/^(\d{1,2})\s*\/?\s*(\d{2}|\d{4})$/);
  if (!m) return null;
  const month = Number(m[1]);
  let year = Number(m[2]);
  if (month < 1 || month > 12) return null;
  if (year < 100) year += 2000;
  return { month, year };
};

const isExpired = ({ month, year }, now = new Date()) => {
  const y = now.getFullYear();
  const mo = now.getMonth() + 1;
  return year < y || (year === y && month < mo);
};

const cardBrand = (number) => {
  const s = digitsOnly(number);
  if (/^4/.test(s)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(s)) return 'Mastercard';
  if (/^3[47]/.test(s)) return 'American Express';
  if (/^62/.test(s)) return 'UnionPay';
  return 'Card';
};

/**
 * Normalise a Pakistani mobile number to 03XXXXXXXXX.
 * Accepts 03XXXXXXXXX, +923XXXXXXXXX, 923XXXXXXXXX, with spaces/dashes.
 * Returns null when it is not a valid mobile number.
 */
const normalizePkMobile = (value) => {
  let s = String(value ?? '').replace(/[\s()-]/g, '');
  if (s.startsWith('+')) s = s.slice(1);
  else if (s.startsWith('00')) s = s.slice(2);
  if (/^923\d{9}$/.test(s)) s = `0${s.slice(2)}`;
  return /^03\d{9}$/.test(s) ? s : null;
};

/**
 * Validate payment details without charging. Throws PaymentValidationError.
 * Returns a sanitised object that contains no card number or CVV - only what
 * may safely be stored or shown.
 */
const validatePayment = (method, details = {}, now = new Date()) => {
  if (!METHODS.includes(method)) {
    throw new PaymentValidationError(`Payment method must be one of: ${METHODS.join(', ')}`);
  }

  if (method === 'card') {
    const number = digitsOnly(details.card_number ?? details.number);
    const name = String(details.card_name ?? details.name ?? '').trim();
    const cvv = String(details.cvv ?? '').trim();
    const expiry = parseExpiry(details.expiry);

    if (!number) throw new PaymentValidationError('Card number is required.');
    if (!luhnValid(number)) throw new PaymentValidationError('Card number is invalid.');
    if (!expiry) throw new PaymentValidationError('Expiry must be in MM/YY format.');
    if (isExpired(expiry, now)) throw new PaymentValidationError('This card has expired.');
    if (!/^\d{3,4}$/.test(cvv)) throw new PaymentValidationError('CVV must be 3 or 4 digits.');
    // Any script counts as a name (Arabic, Urdu, Devanagari, Latin...), not just A-Z.
    if (name.length < 2 || name.length > 100 || !/\p{L}/u.test(name)) {
      throw new PaymentValidationError('Please enter the name on the card.');
    }
    return { method, last4: number.slice(-4), brand: cardBrand(number), holder: name };
  }

  const mobile = normalizePkMobile(details.mobile ?? details.wallet_number ?? details.phone);
  if (!mobile) {
    throw new PaymentValidationError(
      `Enter a valid ${METHOD_LABELS[method]} mobile number (03XXXXXXXXX).`
    );
  }
  return { method, last4: mobile.slice(-4), brand: METHOD_LABELS[method], mobile };
};

const newTransactionId = (method) =>
  `TEST-${method.toUpperCase()}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;

/**
 * Charge a payment. Resolves (never rejects for a decline):
 *   { success: true,  transaction_id, last4, brand, provider, mode }
 *   { success: false, code, message, transaction_id, last4, provider, mode }
 * Rejects with PaymentValidationError for malformed details.
 *
 * @param {object} p
 * @param {number} p.amount     amount in PKR (already validated)
 * @param {string} p.currency   'PKR'
 * @param {string} p.method     card | jazzcash | easypaisa
 * @param {object} p.details    raw details from the client (card_number, expiry, cvv, card_name | mobile)
 * @param {string} [p.reference] our donation id, for the provider's records
 */
const charge = async ({ amount, currency = 'PKR', method, details, reference } = {}) => {
  const safe = validatePayment(method, details);
  if (!(Number(amount) > 0)) throw new PaymentValidationError('Amount must be greater than zero.');

  const base = {
    transaction_id: newTransactionId(method),
    last4: safe.last4,
    brand: safe.brand,
    provider: PROVIDER,
    mode: MODE,
    currency,
    reference: reference || null,
  };

  // Simulated network latency of a real gateway.
  await new Promise((r) => setTimeout(r, process.env.NODE_ENV === 'test' ? 0 : 300));

  if (method === 'card') {
    if (digitsOnly(details.card_number ?? details.number) === DECLINE_CARD) {
      return { ...base, success: false, code: 'card_declined', message: 'Card declined' };
    }
    return { ...base, success: true };
  }

  if (safe.mobile.endsWith('0000')) {
    return {
      ...base,
      success: false,
      code: 'wallet_failed',
      message: `${METHOD_LABELS[method]} payment failed. The wallet could not be charged.`,
    };
  }
  return { ...base, success: true };
};

module.exports = {
  MODE,
  PROVIDER,
  METHODS,
  METHOD_LABELS,
  PaymentValidationError,
  luhnValid,
  parseExpiry,
  isExpired,
  cardBrand,
  normalizePkMobile,
  validatePayment,
  charge,
};
