/*
 * On-device port of the server's OCR post-processing (ai-services/app.py:
 * _order_ocr_lines, _fix_ocr_digits, parse_date, extract_structured,
 * build_summary + helpers, PDF page classification and the result assembly at
 * the end of _compute_ocr). The output is the /ocr/extract payload, field for
 * field; parity is checked by test-ondevice/run.js against a golden corpus
 * produced by the Python code.
 *
 * Plain ES2020 + Unicode regex (u flag, \p{..}, lookbehind). No dependencies
 * and no Node/RN APIs, so it runs in Hermes and in Node. Python `re` semantics
 * are emulated by pyRe():
 *   \b -> Unicode word boundary, \d -> \p{Nd}, \s/\S -> Python's Unicode
 *   whitespace set, . -> [^\n], $ -> end or before a final \n, (?P<n> -> (?<n>.
 * String lengths/slices that Python measures in code points use pyLen/pySlice.
 *
 * Keep this file in sync with app.py: a rule change there must be mirrored
 * here and the golden corpus (test-ondevice/golden) regenerated.
 */

// ── Python compatibility helpers ────────────────────────────────────────────
const WS_INNER = '\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const WORD = '[\\p{L}\\p{N}_]';
const BOUND = '(?:(?<=' + WORD + ')(?!' + WORD + ')|(?<!' + WORD + ')(?=' + WORD + '))';
const REGEX_SOURCES = []; // every compiled pattern (for the Hermes compile-time check)

function convertPyPattern(src) {
  let out = '';
  let inClass = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\') {
      const nx = src[++i];
      if (nx === 'b' && !inClass) out += BOUND;
      else if (nx === 'd') out += '\\p{Nd}';
      else if (nx === 's') out += inClass ? WS_INNER : '[' + WS_INNER + ']';
      else if (nx === 'S' && !inClass) out += '[^' + WS_INNER + ']';
      else if (/[A-Za-z0-9]/.test(nx)) out += '\\' + nx;
      else if ('^$\\.*+?()[]{}|/'.indexOf(nx) >= 0 || (nx === '-' && inClass)) out += '\\' + nx;
      else out += nx; // Python identity escapes like \- \& \# \' outside a class -> literal
      continue;
    }
    if (inClass) {
      if (ch === ']') inClass = false;
      out += ch;
      continue;
    }
    if (ch === '[') {
      inClass = true;
      out += ch;
      if (src[i + 1] === '^') { out += '^'; i++; }
      if (src[i + 1] === ']') { out += '\\]'; i++; }
      continue;
    }
    if (ch === '(' && src.startsWith('(?P<', i)) { out += '(?<'; i += 3; continue; }
    if (ch === '.') { out += '[^\\n]'; continue; }
    if (ch === '$') { out += '(?=\\n?(?![\\s\\S]))'; continue; }
    out += ch;
  }
  return out;
}

/** Compile a Python-syntax pattern. flags: 'i' (re.I), 'g' (finditer/sub-all), 'A' (re.match = anchored). */
function pyRe(src, flags) {
  flags = flags || '';
  let body = convertPyPattern(src);
  if (flags.indexOf('A') >= 0) body = '^(?:' + body + ')';
  const jsFlags = 'u' + flags.replace('A', '');
  REGEX_SOURCES.push([body, jsFlags]);
  return new RegExp(body, jsFlags);
}

const PY_WS_RE = new RegExp('[' + WS_INNER + ']');
function isPySpace(ch) { return PY_WS_RE.test(ch); }

function pyStrip(s, chars) {
  let a = 0;
  let b = s.length;
  const test = chars === undefined ? isPySpace : (c) => chars.indexOf(c) >= 0;
  while (a < b && test(s[a])) a++;
  while (b > a && test(s[b - 1])) b--;
  return s.slice(a, b);
}
function pyRstrip(s, chars) {
  let b = s.length;
  while (b > 0 && chars.indexOf(s[b - 1]) >= 0) b--;
  return s.slice(0, b);
}
function pyLstrip(s, chars) {
  let a = 0;
  while (a < s.length && chars.indexOf(s[a]) >= 0) a++;
  return s.slice(a);
}
const ASTRAL_RE = /[\uD800-\uDBFF]/;
function pyLen(s) { return ASTRAL_RE.test(s) ? Array.from(s).length : s.length; }
function pySlice(s, n) {
  if (!ASTRAL_RE.test(s)) return s.slice(0, n);
  return Array.from(s).slice(0, n).join('');
}
/** str.split() with no arguments. */
const WS_RUN_G = new RegExp('[' + WS_INNER + ']+', 'gu');
function pyWords(s) { return pyStrip(s).split(WS_RUN_G).filter((w) => w.length > 0); }

/** re.split(pattern, s, maxsplit) for patterns that cannot match the empty string. */
function pySplit(reG, s, maxsplit) {
  const out = [];
  let last = 0;
  let n = 0;
  reG.lastIndex = 0;
  let m;
  while ((m = reG.exec(s)) !== null) {
    if (maxsplit && n >= maxsplit) break;
    if (m[0].length === 0) { reG.lastIndex++; continue; }
    out.push(s.slice(last, m.index));
    for (let g = 1; g < m.length; g++) out.push(m[g] === undefined ? null : m[g]);
    last = m.index + m[0].length;
    n++;
  }
  out.push(s.slice(last));
  return out;
}
/** First element of re.split(...) == text before the first match. */
function firstPiece(re, s) {
  const m = re.exec(s);
  return m ? s.slice(0, m.index) : s;
}

function pyCount(reG, s) {
  let n = 0;
  reG.lastIndex = 0;
  while (reG.exec(s) !== null) n++;
  return n;
}

const ND_RE = /\p{Nd}/u;
/** int() of a string that may contain any Unicode decimal digits (Python \d). */
function pyIntDigits(s) {
  let out = '';
  for (const ch of s) {
    if (ch >= '0' && ch <= '9') { out += ch; continue; }
    if (ND_RE.test(ch)) {
      // Nd digits come in contiguous runs of ten (0..9).
      let cp = ch.codePointAt(0);
      let k = 0;
      while (ND_RE.test(String.fromCodePoint(cp - 1))) { cp--; k++; }
      out += String(k % 10);
    } else {
      out += ch;
    }
  }
  return out;
}
function pyInt(s) { return parseInt(pyIntDigits(s), 10); }
function pyFloatStr(s) { return Number(pyIntDigits(s)); }

const CASED_RE = /[\p{Lu}\p{Ll}\p{Lt}]/u;
function isUpper(s) { return CASED_RE.test(s) && s === s.toUpperCase() && s !== s.toLowerCase(); }
function isLower(s) { return CASED_RE.test(s) && s === s.toLowerCase() && s !== s.toUpperCase(); }
/** str.title(): uppercase a cased char after an uncased one, lowercase otherwise. */
function pyTitle(s) {
  let out = '';
  let prevCased = false;
  for (const ch of s) {
    out += prevCased ? ch.toLowerCase() : ch.toUpperCase();
    prevCased = CASED_RE.test(ch);
  }
  return out;
}
const ALPHA_ONLY_RE = /^\p{L}+$/u;
const ALNUM_G = /[\p{L}\p{N}]/gu;

/** Python round(x, nd): correctly rounded, ties-to-even on the exact binary value. */
function pyRound(x, nd) {
  if (!isFinite(x)) return x;
  const scaled2 = x * Math.pow(2, nd + 1);
  if (Number.isInteger(scaled2)) {
    const exact = x.toFixed(nd + 1); // exact: x has <= nd+1 binary fraction digits
    if (exact[exact.length - 1] === '5') {
      const p = Math.pow(10, nd);
      const n = x * p;
      const fl = Math.floor(n);
      const r = fl % 2 === 0 ? fl : fl + 1;
      return r / p;
    }
  }
  return Number(x.toFixed(nd));
}
/** Python '{:g}' (precision 6) for ordinary magnitudes. */
function fmtG(x) {
  if (x === 0) return '0';
  const exp = Math.floor(Math.log10(Math.abs(x)));
  let s;
  if (exp < -4 || exp >= 6) {
    s = x.toExponential(5).replace(/\.?0+e/, 'e');
    s = s.replace(/e([+-])(\d)$/, 'e$10$2');
    return s;
  }
  s = x.toPrecision(6);
  if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December'];
function daysInMonth(y, m) {
  if (m === 2) return (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28;
  return [4, 6, 9, 11].indexOf(m) >= 0 ? 30 : 31;
}
function pad2(n) { return n < 10 ? '0' + n : String(n); }

// ── Configuration (same defaults as the server) ─────────────────────────────
const OCR_MIN_SCORE = 0.5;
const OCR_MAX_DIM = 2400;
const OCR_MIN_DIM = 2000;
const OCR_PDF_DPI = 200;
const OCR_MAX_PAGES = 10;

// ── Image sizing (_prepare_ocr_image) and PDF page classification ───────────
function ocrTargetSize(width, height) {
  const maxDim = Math.max(width, height);
  let scale = 1.0;
  if (maxDim < OCR_MIN_DIM) scale = Math.min(OCR_MIN_DIM / maxDim, 3.0);
  else if (maxDim > OCR_MAX_DIM) scale = OCR_MAX_DIM / maxDim;
  if (scale === 1.0) return [width, height];
  return [Math.max(1, Math.trunc(width * scale)), Math.max(1, Math.trunc(height * scale))];
}

const SPLITLINES_G = /\r\n|[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/g;
function pySplitlines(text) {
  const parts = text.split(SPLITLINES_G);
  if (parts.length && parts[parts.length - 1] === '') parts.pop();
  return parts;
}
function alnumCount(text) {
  const m = text.match(ALNUM_G);
  return m ? m.length : 0;
}

/**
 * Decide how to handle one PDF page, given its extracted text layer
 * (PyMuPDF get_text('text', sort=True) on the server; a native text
 * extractor on the phone). Returns {kind:'text', lines} or
 * {kind:'image', size:[w,h]} (render size in pixels, MuPDF rounding).
 */
function classifyPdfPage(text, pageWidth, pageHeight) {
  text = text || '';
  if (alnumCount(text) >= 40) {
    const lines = pySplitlines(text).map((ln) => pyStrip(ln)).filter((ln) => ln.length > 0);
    return { kind: 'text', lines };
  }
  const zoom = Math.min(OCR_PDF_DPI / 72.0, OCR_MAX_DIM / Math.max(pageWidth, pageHeight, 1));
  const f = Math.fround;
  const eps = f(0.001);
  const w = Math.ceil(f(f(f(pageWidth) * f(zoom)) - eps)) - Math.floor(f(0 + eps));
  const h = Math.ceil(f(f(f(pageHeight) * f(zoom)) - eps)) - Math.floor(f(0 + eps));
  return { kind: 'image', size: [w, h] };
}

// ── _order_ocr_lines ─────────────────────────────────────────────────────────
function pyFloat(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') {
    const t = pyStrip(v).replace(/_/g, '');
    if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return Number(t);
    if (/^[+-]?(inf|infinity)$/i.test(t)) return t[0] === '-' ? -Infinity : Infinity;
    if (/^[+-]?nan$/i.test(t)) return NaN;
  }
  throw new TypeError('could not convert to float');
}
function pyStr(v) {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return 'None';
  if (v === true) return 'True';
  if (v === false) return 'False';
  return String(v);
}
function stableSortBy(arr, key) {
  return arr.map((v, i) => [key(v), i, v])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]))
    .map((t) => t[2]);
}
function median(values) {
  const s = values.slice().sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/**
 * result: [[box(4 points [x,y]), text, score], ...] (RapidOCR / PaddleOCR format).
 * Returns {lines, confidence}.
 */
function orderOcrLines(result) {
  let items = [];
  for (const entry of result || []) {
    let box;
    let text;
    let score;
    try {
      if (!Array.isArray(entry) || entry.length < 3) throw new Error('bad entry');
      box = entry[0];
      text = pyStrip(pyStr(entry[1]));
      score = pyFloat(entry[2]);
    } catch (e) {
      continue;
    }
    if (!text || score < OCR_MIN_SCORE) continue;
    const pts = box.map((p) => [Number(p[0]), Number(p[1])]);
    const dx1 = pts[1][0] - pts[0][0];
    const dy1 = pts[1][1] - pts[0][1];
    const dx3 = pts[3][0] - pts[0][0];
    const dy3 = pts[3][1] - pts[0][1];
    const width = Math.sqrt(dx1 * dx1 + dy1 * dy1);
    const height = Math.sqrt(dx3 * dx3 + dy3 * dy3);
    const angle = Math.atan2(dy1, dx1);
    let cx = 0;
    let cy = 0;
    for (const p of pts) { cx += p[0]; cy += p[1]; }
    items.push({ text, score, c: [cx / pts.length, cy / pts.length], w: width, h: Math.max(height, 1.0), angle });
  }
  if (!items.length) return { lines: [], confidence: 0.0 };

  const wide = items.filter((it) => it.w > 2 * it.h).map((it) => it.angle);
  const theta = wide.length ? median(wide) : 0.0;
  const cosT = Math.cos(-theta);
  const sinT = Math.sin(-theta);
  for (const it of items) {
    const x = it.c[0];
    const y = it.c[1];
    it.x = x * cosT - y * sinT;
    it.y = x * sinT + y * cosT;
  }

  items = stableSortBy(items, (it) => it.y);
  const rows = [];
  for (const it of items) {
    if (rows.length) {
      const row = rows[rows.length - 1];
      const refH = Math.min(row.h, it.h);
      if (Math.abs(it.y - row.y) <= 0.55 * refH) {
        row.items.push(it);
        const n = row.items.length;
        row.y = (row.y * (n - 1) + it.y) / n;
        row.h = Math.max(row.h, it.h);
        continue;
      }
    }
    rows.push({ y: it.y, h: it.h, items: [it] });
  }

  const lines = [];
  for (const row of rows) {
    const rowItems = stableSortBy(row.items, (it) => it.x);
    const parts = [rowItems[0].text];
    for (let i = 1; i < rowItems.length; i++) {
      const prev = rowItems[i - 1];
      const cur = rowItems[i];
      const gap = (cur.x - cur.w / 2) - (prev.x + prev.w / 2);
      parts.push(gap > 1.5 * row.h ? '   ' : ' ');
      parts.push(cur.text);
    }
    lines.push(parts.join(''));
  }

  let totalChars = 0;
  let weighted = 0;
  for (const it of items) totalChars += pyLen(it.text);
  for (const it of items) weighted += it.score * pyLen(it.text);
  return { lines, confidence: weighted / Math.max(totalChars, 1) };
}

// ── Dates ────────────────────────────────────────────────────────────────────
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|'
  + 'aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const DATE_PATTERNS = [
  ['ymd', pyRe('(?<!\\d)(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})(?!\\d)', 'g')],
  ['dmy', pyRe('(?<!\\d)(\\d{1,2})\\s?[-/.]\\s?(\\d{1,2})\\s?[-/.]\\s?(\\d{4}|\\d{2})(?!\\d)', 'g')],
  ['d_mon_y', pyRe('(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?[\\s\\-/.,]*' + MONTH_RE + '[\\s\\-/.,]*(\\d{4}|\\d{2})(?!\\d)', 'gi')],
  // Day and year need a separator (or an ordinal suffix) so 'April 2025' isn't read as 20 April 2025.
  ['mon_d_y', pyRe(MONTH_RE + '[\\s\\-/.,]*(\\d{1,2})(?:(?:st|nd|rd|th)[\\s,\\-/.]*|[\\s,\\-/.]+)(\\d{4}|\\d{2})(?!\\d)', 'gi')],
];

const FIX_DIGITS_RE = pyRe('(?<=\\d)[OolI|S]|[OolI|S](?=\\d)', 'g');
const FIX_TABLE = { O: '0', o: '0', l: '1', I: '1', '|': '1', S: '5' };
function fixOcrDigits(text) {
  return text.replace(FIX_DIGITS_RE, (m) => FIX_TABLE[m]);
}

function monthOf(word) {
  const v = MONTHS[pySlice(word, 3).toLowerCase()];
  if (v === undefined) throw new Error('KeyError');
  return v;
}

/** True for { monthFirst: true } or { dateOrder: 'mdy' } (US style 03/04/2026 = 4 March). */
function isMonthFirstOpt(opts) {
  return !!opts && (opts.monthFirst === true || opts.dateOrder === 'mdy');
}

/** opts.monthFirst (or opts.dateOrder 'mdy') mirrors parse_date(text, month_first=True). */
function parseDate(text, opts = {}) {
  if (!text) return null;
  const monthFirst = isMonthFirstOpt(opts);
  text = fixOcrDigits(text);
  let best = null;
  for (const [kind, pattern] of DATE_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      let y;
      let m;
      let d;
      try {
        if (kind === 'ymd') {
          y = pyInt(match[1]); m = pyInt(match[2]); d = pyInt(match[3]);
        } else if (kind === 'dmy') {
          const a = pyInt(match[1]);
          const b = pyInt(match[2]);
          y = pyInt(match[3]);
          if (monthFirst) {
            // Month-first unless that is impossible.
            if (a > 12 && b <= 12) { d = a; m = b; } else { d = b; m = a; }
          } else if (b > 12 && a <= 12) { d = b; m = a; } else { d = a; m = b; }
        } else if (kind === 'd_mon_y') {
          d = pyInt(match[1]); m = monthOf(match[2]); y = pyInt(match[3]);
        } else {
          m = monthOf(match[1]); d = pyInt(match[2]); y = pyInt(match[3]);
        }
      } catch (e) {
        continue;
      }
      if (y < 100) y += 2000;
      if (!(y >= 1990 && y <= 2100)) continue;
      if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) continue;
      const iso = y + '-' + pad2(m) + '-' + pad2(d);
      if (best === null || match.index < best[0]) best = [match.index, iso];
      break;
    }
  }
  return best ? best[1] : null;
}

// ── Labels ───────────────────────────────────────────────────────────────────
const FIELD_LABELS = {
  pet_name: ['pet name', 'patient name', 'animal name', 'name of pet', 'name of animal',
    "pet's name", 'patient', 'animal', 'pet'],
  species_breed: ['species / breed', 'species/breed', 'species & breed', 'species and breed'],
  species: ['species', 'animal type', 'pet type', 'type of animal'],
  breed: ['breed'],
  age: ['age', 'age of pet', 'dob / age', 'age/sex', 'age / sex'],
  sex: ['sex', 'gender'],
  weight: ['body weight', 'weight', 'wt', 'b.wt', 'bw'],
  owner_name: ['owner name', "owner's name", 'owner', 'client name', 'client', 'pet parent', 'guardian'],
  vet_name: ['attending veterinarian', 'attending vet', 'veterinarian name', 'veterinarian',
    'veterinary surgeon', 'vet name', 'examined by', 'treated by', 'consultant',
    'doctor name', 'doctor', 'vet', 'dr name'],
  clinic_name: ['clinic name', 'hospital name', 'clinic', 'hospital', 'practice'],
  visit_date: ['date of visit', 'visit date', 'date of examination', 'examination date',
    'exam date', 'consultation date', 'date of consultation', 'report date',
    'date of report', 'date'],
  follow_up_date: ['follow-up date', 'follow up date', 'followup date', 'follow-up', 'follow up',
    'followup', 'next visit', 'next appointment', 'next due', 'recheck date',
    'recheck', 're-check', 'revisit', 'review date', 'return visit'],
  diagnosis: ['final diagnosis', 'provisional diagnosis', 'diagnosis', 'diagnosed with',
    'assessment', 'impression', 'condition', 'dx'],
  symptoms: ['chief complaint', 'presenting complaint', 'presenting signs', 'clinical signs',
    'reason for visit', 'reason for consultation', 'complaint', 'symptoms', 'history',
    'signs'],
  notes: ['notes', 'note', 'remarks', 'advice', 'instructions', 'comments', 'recommendations',
    'recommendation', 'plan'],
  medications: ['medications', 'medication', 'medicines', 'medicine', 'prescription',
    'prescribed', 'treatment', 'drugs', 'rx'],
  vaccinations: ['vaccinations given', 'vaccines given', 'vaccinations', 'vaccination',
    'vaccines', 'vaccine', 'immunizations', 'immunisations', 'immunization'],
  lab_results: ['laboratory results', 'lab results', 'lab report', 'test results',
    'blood work', 'bloodwork', 'investigations', 'lab findings'],
};
const NO_COLON_OK = [
  'pet name', 'patient name', 'animal name', 'owner name', 'client name', 'species', 'breed',
  'weight', 'body weight', 'age', 'sex', 'gender', 'date of visit', 'visit date', 'diagnosis',
  'follow-up date', 'follow up date', 'vet name', 'veterinarian', 'attending vet', 'clinic name',
];
const SECTION_FIELDS = ['medications', 'vaccinations', 'lab_results'];
const TEXT_FIELDS = ['diagnosis', 'symptoms', 'notes'];

const LABEL_SPLIT_G = pyRe('[\\s\\-]+', 'g');
function escapeForPattern(s) { return s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'); }
// Common OCR character confusions, tolerated inside LABELS only (never in values):
// l/I/i/1/| ('CIinic'), o/0 ('0wner'), m read as rn/rm ('Pet Narme').
const LABEL_CONFUSABLE = { l: '[il1|]', i: '[il1|]', o: '[o0]', m: '(?:m|rn|rm)' };
const LABEL_KEY_TABLE = { i: 'l', 1: 'l', '|': 'l', 0: 'o' };
const LABEL_RN_G = /r[nm]/g;
const LABEL_FOLD_G = /[i1|0]/g;
function labelPattern(label) {
  return pySplit(LABEL_SPLIT_G, label)
    .map((p) => Array.from(p).map((ch) => LABEL_CONFUSABLE[ch] || escapeForPattern(ch)).join(''))
    .join('[\\s\\-]*');
}
function labelKey(label) {
  return label.toLowerCase().replace(LABEL_SPLIT_G, '').replace(LABEL_RN_G, 'm')
    .replace(LABEL_FOLD_G, (ch) => LABEL_KEY_TABLE[ch]);
}

const LABEL_LOOKUP = new Map();
for (const field of Object.keys(FIELD_LABELS)) {
  for (const label of FIELD_LABELS[field]) {
    const k = labelKey(label);
    if (!LABEL_LOOKUP.has(k)) LABEL_LOOKUP.set(k, field);
  }
}
const ALL_LABELS = (() => {
  const seen = [];
  for (const field of Object.keys(FIELD_LABELS)) {
    for (const l of FIELD_LABELS[field]) if (seen.indexOf(l) < 0) seen.push(l);
  }
  // Python sorts a set by len (desc); equal-length ties only occur between labels with
  // identical patterns (e.g. 'follow-up'/'follow up'), so their order cannot matter.
  return stableSortBy(seen, (l) => -pyLen(l));
})();
const NO_COLON_KEYS = new Set(NO_COLON_OK.map(labelKey));
const LABEL_RE_G = pyRe(
  '(?<![A-Za-z])(?P<label>' + ALL_LABELS.map(labelPattern).join('|')
  + ')(?:\\s*(?:given|administered|done|prescribed|details))?(?![A-Za-z])\\s*(?P<sep>[:;：=]|\\s[-–]\\s|\\.(?!\\d{0,3}\\.\\d))?',
  'gi',
);
const SECTION_HEADER_WORDS_G = pyRe(
  '\\b(medications?|medicines?|prescriptions?|prescribed|treatment|drugs|rx|vaccinations?|vaccines?|'
  + 'immuni[sz]ations?|lab(?:oratory)?|results?|reports?|tests?|blood\\s*work|investigations|'
  + 'findings|given|administered|plan|page\\s*\\d+(?:\\s*of\\s*\\d+)?|details|list)\\b',
  'gi',
);
const DOSE_SRC = '(?P<dose>\\d+(?:[.,]\\d+)?\\s*(?:-\\s*\\d+(?:[.,]\\d+)?\\s*)?'
  + '(?:mg|mng|mcg|µg|ug|g|gm|ml|mL|cc|iu|IU|units?|drops?|tabs?|tablets?|caps?|capsules?|puffs?|sachets?|%)'
  + '(?:\\s*/\\s*(?:kg|ml|tab))?)(?![A-Za-z])';
const DOSE_RE = pyRe(DOSE_SRC, 'i');
const DOSE_RE_G = pyRe(DOSE_SRC, 'gi');
const FREQ_PATTERNS = [
  ['\\b(?:b\\.?i\\.?d|bd)\\b', 'twice daily'],
  ['\\b(?:t\\.?i\\.?d|tds)\\b', 'three times daily'],
  ['\\bq\\.?i\\.?d\\b', 'four times daily'],
  ['\\b(?:s\\.?i\\.?d|o\\.?d|q\\.?d)\\b', 'once daily'],
  ['\\bq\\s*(\\d+)\\s*h(?:rs?|ours?)?\\b', 'every {0} hours'],
  ['\\bevery\\s+(\\d+)\\s*(?:h|hrs?|hours?)\\b', 'every {0} hours'],
  ['\\b(?:once|one\\s*time)\\s*(?:a\\s*|per\\s*)?(?:d[ae]i?l[yi]|day)\\b', 'once daily'],
  ['\\b(?:twice|two\\s*times)\\s*(?:a\\s*|per\\s*)?(?:d[ae]i?l[yi]|day)\\b', 'twice daily'],
  ['\\b(?:thrice|three\\s*times)\\s*(?:a\\s*|per\\s*)?(?:d[ae]i?l[yi]|day)\\b', 'three times daily'],
  ['\\b(\\d)\\s*(?:x|times)\\s*(?:a\\s+|per\\s+)?(?:d[ae]i?l[yi]|day)\\b', '{0} times daily'],
  ['\\b(?:d[ae]i?l[yi]|every\\s*day|once\\s*a\\s*day)\\b', 'once daily'],
  ['\\b(?:weekly|once\\s+a\\s+week)\\b', 'once weekly'],
  ['\\bat\\s+night\\b|\\bbedtime\\b', 'at night'],
  ['\\b(?:prn|as\\s+needed|when\\s+required|if\\s+needed)\\b', 'as needed'],
  ['\\b(?:stat|single\\s+dose|once\\s+only)\\b', 'single dose'],
].map(([p, label]) => [pyRe(p, 'i'), label]);
const DURATION_RE = pyRe('(?:for|x|×)\\s*(\\d+)\\s*(days?|weeks?|months?|d|wks?)\\b', 'i');
const DURATION_UNITS = { d: 'days', wk: 'weeks', wks: 'weeks' };
const GENERIC_KV_RE = pyRe('^(?P<key>[A-Za-z][A-Za-z0-9 ()/.%#\\-]{0,34}?)\\s*(?:[:=]|(?<=[A-Za-z])\\.(?=\\s*\\d))\\s*(?P<val>.+)$', 'A');
const STOP_LINE_RE = pyRe('^(signature|signed|sign|stamp|seal|authori[sz]ed)\\b|[:\\-_]\\s*$', 'i');
const LAB_VALUE_RE = pyRe('^[<>≤≥~]?\\s*\\d+(?:[.,]\\d+)?(?:\\s*(?:[-–]|to)\\s*\\d+(?:[.,]\\d+)?)?\\s*[A-Za-z%/^°µ0-9.\\s]{0,20}$', 'A');
const NOT_LAB_KEYS = pyRe(
  '\\b(tel|phone|mobile|cell|fax|contact|reg|registration|license|licence|id|no|number|invoice|'
  + 'receipt|page|address|microchip|chip|serial|ref|mr|case|file|bill|amount|total|fee|price|'
  + 'rs|pkr|time|signature|email|website|zip|postal)\\b', 'i');
// OCR reads a capital I as l, but no name starts with a lowercase l + consonant ('lqbal', 'lvermectin').
const CAPITAL_I_RE_G = pyRe('\\bl(?=[bcdfghjkmnpqrstvwxz])', 'g');
const MNG_RE_G = pyRe('mng', 'gi');
const BULLET_RE = pyRe('^\\s*(?:[-•*·>]+|\\(?\\d{1,2}[.)]|\\(?[a-z][.)])\\s*', 'i');
// "Page 1 of 2" footers: never part of a field value (they used to end up in a Diagnosis).
const PAGE_MARKER_RE = pyRe('^page\\s*\\d+(?:\\s*(?:of|/)\\s*\\d+)?$', 'i');
// Column headings of a prescription table ("Medicine   Dose   Frequency   Duration").
const TABLE_HEADER_WORDS = new Set(['medicine', 'medicines', 'medication', 'medications', 'drug', 'drugs', 'name', 'dose',
  'dosage', 'strength', 'frequency', 'freq', 'duration', 'route', 'qty', 'quantity',
  'instructions', 'directions', 'timing', 'remarks']);
const DOSING_COLUMN_WORDS = new Set(['dose', 'dosage', 'strength', 'frequency', 'freq', 'duration', 'route', 'qty', 'quantity']);

// Small one-off patterns (compiled once).
const RX = {
  ws: pyRe('\\s+', 'g'),
  personSplit: pyRe('\\s{3,}|,|\\(|\\||\\bphone\\b|\\btel\\b|\\bcontact\\b', 'i'),
  credentials: pyRe('\\b(DVM|BVSc|BVMS|MRCVS|DVSc|MVSc|PhD|BVSC|D\\.V\\.M)\\b\\.?', 'gi'),
  drPrefix: pyRe('^(dr)\\.?\\s*', 'gi'),
  twoLetters: pyRe('[A-Za-z]{2}'),
  threeLetters: pyRe('[A-Za-z]{3}'),
  anyLetter: pyRe('[A-Za-z]'),
  anyDigit: pyRe('\\d'),
  asciiWordsG: pyRe('[A-Za-z]+', 'g'),
  ageLoneOne: pyRe('^[Il|](?=\\s*(?:years?|yrs?|months?|mths?|mos?|weeks?|wks?|days?)\\b)', 'i'),
  dogWords: pyRe('\\b(canine|dog|puppy|k9|k-9)\\b'),
  catWords: pyRe('\\b(feline|cat|kitten)\\b'),
  weight: pyRe('(\\d+(?:[.,]\\d+)?)\\s*(kgs?|kilograms?|kilos?|g|gms?|grams?|[l1I]bs?|pounds?)?(?![A-Za-z])', 'i'),
  poundUnit: pyRe('[l1i]b|pound', 'A'),
  spaces3: pyRe('\\s{3,}'),
  spaces3G: pyRe('\\s{3,}', 'g'),
  age: pyRe('(\\d+(?:[.,]\\d+)?)\\s*(years?|yrs?|y|months?|mths?|mos?|m|weeks?|wks?|w|days?|d)\\b\\.?'
    + '(?:\\s*(?:and\\s*)?(\\d+)\\s*(months?|mths?|mos?|m)\\b)?', 'i'),
  medSplit: pyRe('\\s[-–]\\s|\\b(once|twice|thrice|daily|every|bid|tid|qid|sid|q\\d+h|for\\s+\\d+|x\\s*\\d+|prn)\\b', 'i'),
  formSuffix: pyRe('\\b(tab|tabs|tablet|cap|caps|capsule|inj|injection|syp|syrup)\\.?\\s*$', 'gi'),
  // "Rabies, given 20/12/2026": the date is dropped so its slashes don't split the list.
  vaccDateG: pyRe('[\\s,;:(–-]*(?:\\b(?:given|administered|done|dated?|next|due|on)\\b[\\s:]*)*\\b(?:\\d{1,4}[/.-]\\d{1,2}[/.-]\\d{2,4}|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?,?\\s+\\d{4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4})\\b\\s*\\)?', 'gi'),
  listSplitG: pyRe('\\s*(?:,|;|/|\\band\\b|\\s{3,}|•)\\s*', 'g'),
  headerRestG: pyRe('[\\s/&,:\\-–.()]+|\\band\\b|\\bof\\b|\\bthe\\b', 'gi'),
  hdrVacc: pyRe('vaccin|immuni'),
  hdrLab: pyRe('lab|test|blood|investigation|result|finding'),
  hdrMed: pyRe('medic|prescri|treatment|drug|\\brx\\b'),
  medPartsG: pyRe('\\s*;\\s*|\\s{3,}', 'g'),
  commaG: pyRe('\\s*,\\s*', 'g'),
  nameSplit: pyRe('\\s{3,}|,|\\('),
  speciesBreedG: pyRe('\\s*[/,|]\\s*|\\s+-\\s+', 'g'),
  male: pyRe('(m\\b|male|tom|intact male|neutered)', 'A'),
  female: pyRe('(f\\b|female|queen|spayed)', 'A'),
  clinicSplit: pyRe('\\s{3,}|\\|'),
  labNoColon: pyRe('^([A-Za-z][A-Za-z ()/%\\-]{1,30}?)\\s+([<>]?\\d+(?:[.,]\\d+)?\\s*\\S*)$', 'A'),
  medLine: pyRe('^\\s*(?:[-•*]|\\d{1,2}[.)])?\\s*[A-Za-z]{3}', 'A'),
  vetFallback: pyRe('\\bDr\\.?\\s+[A-Z][a-zA-Z.\\-]+(?:\\s+[A-Z][a-zA-Z\\-]+){0,2}'),
  clinicWords: pyRe('\\b(clinic|hospital|veterinary|vet\\s*care|animal\\s*care|pet\\s*care|vet\\s*cent(?:re|er)|'
    + 'animal\\s*cent(?:re|er)|polyclinic|surgery)\\b', 'i'),
  clinicExclude: pyRe('\\b(report|certificate|record|examination|page|form|invoice|summary)\\b', 'i'),
  notVisitLine: pyRe('follow|next|recheck|due|revisit|birth|dob', 'i'),
  dogCountG: pyRe('\\b(canine|dog|puppy)\\b', 'g'),
  catCountG: pyRe('\\b(feline|cat|kitten)\\b', 'g'),
};

// ── Field helpers ────────────────────────────────────────────────────────────
function cleanValue(value) {
  value = pyStrip((value || '').replace(RX.ws, ' '));
  return pyStrip(pyStrip(value, ' :;,.-–|_*'));
}

function cleanPerson(value) {
  value = cleanValue(firstPiece(RX.personSplit, value));
  value = value.replace(RX.credentials, '');
  value = cleanValue(value);
  value = value.replace(RX.drPrefix, () => 'Dr. ');
  value = value.replace(CAPITAL_I_RE_G, 'I');
  return RX.twoLetters.test(value) ? pySlice(value, 60) : '';
}

function normalizeSpecies(value) {
  const low = value.toLowerCase();
  if (RX.dogWords.test(low)) return 'Dog';
  if (RX.catWords.test(low)) return 'Cat';
  for (const name of ['rabbit', 'bird', 'parrot', 'horse', 'cow', 'goat', 'hamster', 'guinea pig', 'turtle', 'fish', 'sheep']) {
    if (low.indexOf(name) >= 0) return pyTitle(name);
  }
  const words = pyWords(value);
  const word = words.length ? cleanValue(words[0]) : '';
  return ALPHA_ONLY_RE.test(word) && pyLen(word) <= 20 ? pyTitle(word) : '';
}

function parseWeight(value) {
  const match = RX.weight.exec(value);
  if (!match) return [null, null];
  const number = pyFloatStr(match[1].replace(/,/g, '.'));
  const unit = (match[2] || 'kg').toLowerCase();
  let kg;
  if (RX.poundUnit.test(unit)) kg = number * 0.45359237;
  else if (['g', 'gm', 'gms', 'gram', 'grams'].indexOf(unit) >= 0) kg = number / 1000.0;
  else kg = number;
  if (!(kg >= 0.01 && kg <= 1500)) return [null, null];
  kg = pyRound(kg, 2);
  const original = pyStrip(match[0]);
  const display = (unit.startsWith('k') || !match[2]) ? fmtG(kg) + ' kg' : fmtG(kg) + ' kg (' + original + ')';
  return [kg, display];
}

const AGE_UNITS = {
  y: 'years', yr: 'years', yrs: 'years', year: 'years', years: 'years',
  m: 'months', mo: 'months', mos: 'months', mth: 'months', mths: 'months',
  month: 'months', months: 'months', w: 'weeks', wk: 'weeks', wks: 'weeks',
  week: 'weeks', weeks: 'weeks', d: 'days', day: 'days', days: 'days',
};
function parseAge(value) {
  value = cleanValue(firstPiece(RX.spaces3, value));
  // "I month" / "lmonth": OCR reads a lone 1 before an age unit as I, l or |.
  const fixed = fixOcrDigits(value).replace(RX.ageLoneOne, '1');
  const match = RX.age.exec(fixed);
  if (!match) return RX.anyDigit.test(value) ? pySlice(value, 30) : '';
  const n = match[1];
  const key = match[2].toLowerCase();
  let unit = Object.prototype.hasOwnProperty.call(AGE_UNITS, key) ? AGE_UNITS[key] : match[2];
  if (n === '1' || n === '1.0') unit = pyRstrip(unit, 's');
  let text = n + ' ' + unit;
  if (match[3]) text += ' ' + match[3] + ' months';
  return text;
}

function parseFrequency(text) {
  for (const [pattern, label] of FREQ_PATTERNS) {
    const match = pattern.exec(text);
    if (match) return match.length > 1 ? label.replace('{0}', match[1]) : label;
  }
  return null;
}

function parseMedication(line) {
  line = cleanValue(line.replace(BULLET_RE, ''));
  if (!line || !RX.threeLetters.test(line)) return null;
  const med = {};
  const dose = DOSE_RE.exec(fixOcrDigits(line));
  let name;
  let rest;
  if (dose) {
    name = line.slice(0, dose.index);
    // 'mng' is a frequent OCR misreading of 'mg'.
    med.dosage = pyStrip(dose.groups.dose.replace(RX.ws, ' ')).replace(MNG_RE_G, 'mg');
    rest = line.slice(dose.index + dose[0].length);
  } else {
    const split = RX.medSplit.exec(line);
    name = split ? line.slice(0, split.index) : line;
    rest = split ? line.slice(split.index) : '';
  }
  name = cleanValue(pyStrip(name).replace(RX.formSuffix, ''));
  if (!name || !RX.threeLetters.test(name) || pyLen(name) > 50) return null;
  med.name = name.replace(CAPITAL_I_RE_G, 'I');
  const frequency = parseFrequency(rest) || parseFrequency(line);
  if (frequency) med.frequency = frequency;
  const duration = DURATION_RE.exec(rest);
  if (duration) {
    let unit = duration[2].toLowerCase();
    unit = Object.prototype.hasOwnProperty.call(DURATION_UNITS, unit) ? DURATION_UNITS[unit]
      : (unit.endsWith('s') ? unit : unit + 's');
    med.duration = duration[1] + ' ' + unit;
  }
  return med;
}

function splitList(value) {
  const items = pySplit(RX.listSplitG, value);
  const out = [];
  for (const it of items) {
    if (cleanValue(it)) out.push(cleanValue(it.replace(BULLET_RE, '')));
  }
  return out;
}

function isSectionHeader(line) {
  const stripped = cleanValue(line);
  if (!stripped || pyLen(stripped) > 45) return null;
  const rest = stripped.replace(SECTION_HEADER_WORDS_G, '');
  if (rest.replace(RX.headerRestG, '')) return null;
  const low = stripped.toLowerCase();
  if (RX.hdrVacc.test(low)) return 'vaccinations';
  if (RX.hdrLab.test(low)) return 'lab_results';
  if (RX.hdrMed.test(low)) return 'medications';
  return null;
}

/** True for the column headings of a prescription table, which are not a medication. */
function isMedTableHeader(line) {
  if (RX.anyDigit.test(line)) return false;
  const words = (line.match(RX.asciiWordsG) || []).map((w) => w.toLowerCase());
  const hits = words.filter((w) => TABLE_HEADER_WORDS.has(w));
  return hits.length >= 2 && 2 * hits.length >= words.length && hits.some((w) => DOSING_COLUMN_WORDS.has(w));
}

function splitLabelled(line) {
  const found = [];
  LABEL_RE_G.lastIndex = 0;
  let match;
  while ((match = LABEL_RE_G.exec(line)) !== null) {
    const label = labelKey(match.groups.label);
    const sep = match.groups.sep || '';
    const prefix = line.slice(0, match.index);
    const atStart = !pyStrip(prefix) || prefix.endsWith('   ');
    const hasSep = !!sep && (sep !== '.' || atStart);
    if (!hasSep) {
      if (!(atStart && NO_COLON_KEYS.has(label))) continue;
    }
    if (found.length) {
      const last = found[found.length - 1][1];
      if (match.index < last.index + last[0].length) continue;
    }
    found.push([LABEL_LOOKUP.has(label) ? LABEL_LOOKUP.get(label) : null, match]);
  }
  const result = [];
  for (let i = 0; i < found.length; i++) {
    const [field, m] = found[i];
    const end = i + 1 < found.length ? found[i + 1][1].index : line.length;
    result.push([field, m.groups.label, line.slice(m.index + m[0].length, end)]);
  }
  const prefix = found.length ? line.slice(0, found[0][1].index) : line;
  return [result, prefix];
}

// ── extract_structured ───────────────────────────────────────────────────────
function extractStructured(lines, opts = {}) {
  const dateOpts = { monthFirst: isMonthFirstOpt(opts) };
  const data = new Map();
  const medications = [];
  const vaccinations = [];
  const labResults = new Map();
  let section = null;
  let continuation = null; // null | text-field string | {pending: field}
  const allText = lines.join('\n');
  const isPending = (c) => c !== null && typeof c === 'object';

  const setOnce = (key, value) => {
    if (value && !data.has(key)) data.set(key, value);
  };
  const addMedication = (text) => {
    const med = parseMedication(text);
    if (med && !medications.some((m) => m.name.toLowerCase() === med.name.toLowerCase())) medications.push(med);
  };
  const addVaccines = (text) => {
    for (const item of splitList(text.replace(RX.vaccDateG, ', '))) {
      if (RX.twoLetters.test(item) && pyLen(item) <= 50
        && !vaccinations.some((v) => v.toLowerCase() === item.toLowerCase())) vaccinations.push(item);
    }
  };
  const addLab = (key, value) => {
    key = cleanValue(key);
    value = cleanValue(value).split('×').join('x');
    if (key && value && pyLen(key) <= 35 && !labResults.has(key)) labResults.set(key, value);
  };

  const handleField = (field, value) => {
    value = cleanValue(value);
    if (SECTION_FIELDS.indexOf(field) >= 0) {
      section = field;
      if (value) {
        if (field === 'medications') {
          for (const part of pySplit(RX.medPartsG, value)) {
            DOSE_RE_G.lastIndex = 0;
            const doses = pyCount(DOSE_RE_G, part);
            if (doses > 1) {
              for (const sub of pySplit(RX.commaG, part)) addMedication(sub);
            } else {
              addMedication(part);
            }
          }
        } else if (field === 'vaccinations') {
          addVaccines(value);
        } else {
          const kv = GENERIC_KV_RE.exec(value);
          if (kv) addLab(kv.groups.key, kv.groups.val);
        }
      }
      return;
    }
    section = null;
    if (!value) {
      continuation = TEXT_FIELDS.indexOf(field) >= 0 ? field : { pending: field };
      return;
    }
    if (field === 'pet_name') {
      const name = cleanValue(firstPiece(RX.nameSplit, value));
      const words = pyWords(name).filter((w) => RX.anyLetter.test(w)).slice(0, 3);
      setOnce('pet_name', (isUpper(name) || isLower(name)) ? pyTitle(words.join(' ')) : words.join(' '));
    } else if (field === 'species_breed') {
      const parts = pySplit(RX.speciesBreedG, value, 1);
      setOnce('species', normalizeSpecies(parts[0]));
      if (parts.length > 1) setOnce('breed', pySlice(cleanValue(parts[1]), 50));
    } else if (field === 'species') {
      setOnce('species', normalizeSpecies(value));
    } else if (field === 'breed') {
      setOnce('breed', pySlice(cleanValue(firstPiece(RX.spaces3, value)), 50));
    } else if (field === 'age') {
      setOnce('age', parseAge(value));
    } else if (field === 'sex') {
      const low = value.toLowerCase();
      const sex = RX.male.test(low) ? 'Male' : RX.female.test(low) ? 'Female' : '';
      setOnce('sex', sex);
    } else if (field === 'weight') {
      const [kg, display] = parseWeight(value);
      if (kg !== null && !data.has('weight_kg')) {
        data.set('weight_kg', kg);
        data.set('weight', display);
      }
    } else if (field === 'owner_name') {
      setOnce('owner_name', cleanPerson(value));
    } else if (field === 'vet_name') {
      setOnce('vet_name', cleanPerson(value));
    } else if (field === 'clinic_name') {
      setOnce('clinic_name', pySlice(cleanValue(firstPiece(RX.clinicSplit, value)), 80));
    } else if (field === 'visit_date' || field === 'follow_up_date') {
      const iso = parseDate(value, dateOpts);
      if (iso) setOnce(field, iso);
      else if (field === 'follow_up_date') setOnce('follow_up', pySlice(value, 80));
    } else if (TEXT_FIELDS.indexOf(field) >= 0) {
      if (data.has(field)) data.set(field, pySlice(data.get(field) + '; ' + value, 500));
      else data.set(field, pySlice(value, 500));
      continuation = field;
    }
  };

  for (const rawLine of lines) {
    const line = pyStrip(rawLine);
    if (!line) continue;
    if (PAGE_MARKER_RE.test(cleanValue(line))) {
      continuation = null;
      continue;
    }
    const header = isSectionHeader(line);
    if (header) {
      section = header;
      continuation = null;
      continue;
    }
    if (isMedTableHeader(line)) {
      section = 'medications';
      continuation = null;
      continue;
    }
    const [labelled, prefix] = splitLabelled(line);
    if (labelled.length) {
      const pendingField = isPending(continuation) ? continuation.pending : null;
      if (pendingField && cleanValue(prefix)) handleField(pendingField, prefix);
      continuation = null;
      for (const [field, , value] of labelled) handleField(field, value);
      continue;
    }

    if (isPending(continuation)) {
      handleField(continuation.pending, line);
      continue;
    }

    const kv = GENERIC_KV_RE.exec(line);
    if (section === 'medications') {
      if (kv && !DOSE_RE.test(kv.groups.key)) addMedication(kv.groups.key + ' ' + kv.groups.val);
      else addMedication(line);
      continue;
    }
    if (section === 'vaccinations') {
      if (kv) addVaccines(kv.groups.key);
      else addVaccines(line);
      continue;
    }
    if (kv) {
      const key = kv.groups.key;
      const val = cleanValue(kv.groups.val);
      continuation = null;
      if (NOT_LAB_KEYS.test(key)) continue;
      if (section === 'lab_results' || LAB_VALUE_RE.test(fixOcrDigits(val))) addLab(key, val);
      continue;
    }
    if (typeof continuation === 'string' && TEXT_FIELDS.indexOf(continuation) >= 0 && pyLen(line) > 3
      && !DOSE_RE.test(line) && !STOP_LINE_RE.test(line)) {
      data.set(continuation, pySlice(data.has(continuation) ? data.get(continuation) + ' ' + line : line, 500));
      continue;
    }
    continuation = null;
    if (section === 'lab_results') {
      const m = RX.labNoColon.exec(line);
      if (m) addLab(m[1], m[2]);
      continue;
    }
    const dose = DOSE_RE.exec(line);
    if (dose && RX.medLine.test(line) && parseFrequency(line)) addMedication(line);
  }

  // Fallbacks for fields that weren't labelled.
  if (!data.has('vet_name')) {
    const match = RX.vetFallback.exec(allText);
    if (match) {
      data.set('vet_name', cleanPerson(match[0]));
      if (!data.get('vet_name')) data.delete('vet_name');
    }
  }
  if (!data.has('clinic_name')) {
    for (const line of lines.slice(0, 6)) {
      if (RX.clinicWords.test(line) && !RX.clinicExclude.test(line) && !splitLabelled(line)[0].length) {
        data.set('clinic_name', pySlice(cleanValue(firstPiece(RX.clinicSplit, line)), 80));
        break;
      }
    }
  }
  if (!data.has('visit_date')) {
    const follow = data.has('follow_up_date') ? data.get('follow_up_date') : null;
    for (const line of lines) {
      if (RX.notVisitLine.test(line)) continue;
      const iso = parseDate(line, dateOpts);
      if (iso && iso !== follow) {
        data.set('visit_date', iso);
        break;
      }
    }
  }
  if (!data.has('species')) {
    const low = allText.toLowerCase();
    const dogHits = pyCount(RX.dogCountG, low);
    const catHits = pyCount(RX.catCountG, low);
    if (dogHits && dogHits >= 2 * catHits) data.set('species', 'Dog');
    else if (catHits && catHits >= 2 * dogHits) data.set('species', 'Cat');
  }

  if (medications.length) data.set('medications', medications);
  if (vaccinations.length) data.set('vaccinations', vaccinations);
  if (labResults.size) {
    const obj = {};
    for (const [k, v] of labResults) Object.defineProperty(obj, k, { value: v, enumerable: true, writable: true, configurable: true });
    data.set('lab_results', obj);
  }
  const out = {};
  for (const [k, v] of data) {
    if (v === null || v === undefined || v === '') continue;
    if (Array.isArray(v) && v.length === 0) continue;
    if (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) continue;
    out[k] = v;
  }
  return out;
}

// ── build_summary ────────────────────────────────────────────────────────────
function prettyDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return iso;
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return iso;
  return pyLstrip(m[3] + ' ' + MONTH_NAMES[mo - 1] + ' ' + m[1], '0');
}

function buildSummary(data, lineCount) {
  const sentences = [];
  const pet = data.pet_name || 'The pet';
  const descriptors = [];
  if (data.breed || data.species) {
    descriptors.push(pyStrip([data.breed, (data.species || '').toLowerCase()].filter((x) => x).join(' ')));
  }
  if (data.age) descriptors.push(data.age);
  if (data.weight_kg !== undefined && data.weight_kg !== null) descriptors.push(fmtG(data.weight_kg) + ' kg');
  const subject = descriptors.length ? pet + ' (' + descriptors.join(', ') + ')' : pet;
  const visit = [];
  if (data.vet_name) visit.push('by ' + data.vet_name);
  if (data.clinic_name) visit.push('at ' + data.clinic_name);
  if (data.visit_date) visit.push('on ' + prettyDate(data.visit_date));
  if (visit.length || descriptors.length || data.pet_name) {
    sentences.push(visit.length ? subject + ' was seen ' + visit.join(' ') + '.' : 'Medical record for ' + subject + '.');
  }
  if (data.diagnosis) {
    let sentence = 'Diagnosis: ' + pyRstrip(data.diagnosis, '.');
    if (data.symptoms) sentence += ' (presented with ' + pyRstrip(data.symptoms, '.').toLowerCase() + ')';
    sentences.push(sentence + '.');
  } else if (data.symptoms) {
    sentences.push('Presented with ' + pyRstrip(data.symptoms, '.').toLowerCase() + '.');
  }
  const treatment = [];
  const meds = data.medications || [];
  if (meds.length) {
    const names = meds.slice(0, 4).map((m) => m.name + (m.dosage ? ' ' + m.dosage : ''));
    const more = meds.length > 4 ? ' and ' + (meds.length - 4) + ' more' : '';
    treatment.push('prescribed ' + names.join(', ') + more);
  }
  if (data.vaccinations && data.vaccinations.length) {
    treatment.push('vaccinated against ' + data.vaccinations.slice(0, 5).join(', '));
  }
  if (treatment.length) {
    const joined = treatment.join(' and ');
    const first = Array.from(joined)[0];
    sentences.push(first.toUpperCase() + joined.slice(first.length) + '.');
  }
  if (data.follow_up_date) sentences.push('Follow-up is due on ' + prettyDate(data.follow_up_date) + '.');
  else if (data.lab_results && Object.keys(data.lab_results).length) {
    sentences.push(Object.keys(data.lab_results).length + ' lab result(s) were recorded.');
  }
  if (!sentences.length) {
    return 'Document processed: ' + lineCount + ' line(s) of text were extracted, but no standard '
      + 'veterinary report fields were recognised. Please review the raw text.';
  }
  return sentences.slice(0, 4).join(' ');
}

// ── Result assembly (tail of _compute_ocr) ──────────────────────────────────
/**
 * pages: [{lines, confidence, source:'ocr'|'text_layer'}]
 * Returns the same payload as POST /ocr/extract, or {error:'no_text', ...}.
 */
function assembleResult(pages, truncated, opts = {}) {
  const allLines = [];
  for (const p of pages) for (const ln of p.lines) allLines.push(ln);
  const text = pyStrip(pages.filter((p) => p.lines.length).map((p) => p.lines.join('\n')).join('\n\n'));
  if (alnumCount(text) < 4) {
    return {
      error: 'no_text', code: 'NO_TEXT',
      message: 'No readable text was found in the document. Try a clearer, well-lit photo or a higher-quality scan.',
    };
  }
  const withLines = pages.filter((p) => p.lines.length);
  const weights = withLines.map((p) => Math.max(alnumCount(p.lines.join('\n')), 1));
  const confs = withLines.map((p) => p.confidence);
  let num = 0;
  let den = 0;
  for (let i = 0; i < confs.length; i++) num += confs[i] * weights[i];
  for (const w of weights) den += w;
  const confidence = pyRound(num / den, 4);
  const structured = extractStructured(allLines, opts);
  const summary = buildSummary(structured, allLines.length);
  return {
    text,
    structured,
    summary,
    confidence,
    pages: pages.length,
    page_sources: pages.map((p) => p.source),
    truncated_pages: !!truncated,
  };
}

export {
  orderOcrLines, fixOcrDigits, parseDate, extractStructured, buildSummary, assembleResult,
  classifyPdfPage, ocrTargetSize, alnumCount, pyStrip, pySplitlines,
  // helpers exported for unit tests and the Hermes regex check
  parseWeight, parseAge, parseFrequency, parseMedication, cleanPerson, normalizeSpecies,
  isSectionHeader, isMedTableHeader, splitLabelled, pyRound, fmtG,
  REGEX_SOURCES, OCR_MAX_PAGES, OCR_MIN_SCORE,
};
