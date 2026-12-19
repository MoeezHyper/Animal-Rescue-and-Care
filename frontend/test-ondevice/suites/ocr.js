'use strict';
// (1) OCR parser parity: src/ondevice/ocr/parse.js against the golden corpus
// produced by app.py's own functions (365 cases), plus the document pipeline
// (ocr/document.js) end to end with a mocked native module, and the
// month-first date order (US) next to the default day-first one.
const path = require('path');
const { Suite, canon, importSrc, readJson } = require('../lib/util');

function runCase(P, c) {
  const inp = c.input;
  switch (c.kind) {
    case 'doc': {
      const st = P.extractStructured(inp);
      return { structured: st, summary: P.buildSummary(st, inp.length) };
    }
    case 'parse_date': return P.parseDate(inp);
    case 'fix_digits': return P.fixOcrDigits(inp);
    case 'weight': return P.parseWeight(inp);
    case 'age': return P.parseAge(inp);
    case 'freq': return P.parseFrequency(inp);
    case 'med': return P.parseMedication(inp);
    case 'person': return P.cleanPerson(inp);
    case 'species': return P.normalizeSpecies(inp);
    case 'header': return P.isSectionHeader(inp);
    case 'split': {
      const [res, prefix] = P.splitLabelled(inp);
      return { fields: res, prefix };
    }
    case 'order': return P.orderOcrLines(inp);
    case 'pdf_page': return P.classifyPdfPage(inp.text, inp.width, inp.height);
    case 'doc_full': {
      const pages = [];
      let r = 0;
      for (const job of inp.jobs) {
        if (job.kind === 'text') pages.push({ lines: job.lines, confidence: 1.0, source: 'text_layer' });
        else {
          const o = P.orderOcrLines(inp.raw_pages[r++]);
          pages.push({ lines: o.lines, confidence: o.confidence, source: 'ocr' });
        }
      }
      return P.assembleResult(pages, inp.truncated);
    }
    default: throw new Error(`unknown kind ${c.kind}`);
  }
}

/** RapidOCR entries [box, text, score] -> what recognizeText() returns. */
const toNativeLines = (entries) => ({
  width: 0,
  height: 0,
  lines: entries.map(([box, text, score]) => ({ text, confidence: score, corners: box })),
});

module.exports = async function ocrSuite() {
  const s = new Suite('ocr');
  const P = await importSrc('ocr/parse.js');
  const { runDocument, toOcrEntries, isPdfInput } = await importSrc('ocr/document.js');
  const corpus = readJson(path.join(__dirname, '..', 'golden', 'corpus.json'));

  const byKind = {};
  for (const c of corpus) {
    let got;
    try {
      got = runCase(P, c);
    } catch (e) {
      got = { __exception__: String(e && e.message) };
    }
    const ok = canon(got) === canon(c.expected);
    byKind[c.kind] = byKind[c.kind] || { pass: 0, total: 0 };
    byKind[c.kind].total++;
    if (ok) byKind[c.kind].pass++;
    s.check(`golden ${c.kind}/${c.name}`, ok, ok ? '' : `got ${canon(got).slice(0, 300)}`);
  }
  s.notes = Object.entries(byKind).map(([k, v]) => `${k} ${v.pass}/${v.total}`).join(', ');

  // ── date order: an explicit 'dmy' (or empty opts) is the golden default ──
  {
    let same = 0;
    let total = 0;
    for (const c of corpus) {
      let got;
      if (c.kind === 'parse_date') got = [P.parseDate(c.input, {}), P.parseDate(c.input, { dateOrder: 'dmy' })];
      else if (c.kind === 'doc') {
        got = [{}, { dateOrder: 'dmy' }].map((o) => {
          const st = P.extractStructured(c.input, o);
          return { structured: st, summary: P.buildSummary(st, c.input.length) };
        });
      } else continue;
      total++;
      if (got.every((g) => canon(g) === canon(c.expected))) same++;
    }
    s.check('dmy option keeps every golden parse_date/doc result', same === total && total > 0, `${same}/${total}`);
  }

  // ── month first (US): mirrors app.py parse_date(text, month_first=True) ──
  const mdyCases = [
    ['03/04/2026', '2026-03-04', '2026-04-03'],
    ['03-04-26', '2026-03-04', '2026-04-03'],
    ['12.01.2026', '2026-12-01', '2026-01-12'],
    ['25/04/2026', '2026-04-25', '2026-04-25'], // month first impossible: swapped
    ['04/25/2026', '2026-04-25', '2026-04-25'], // day first impossible: swapped
    ['13/13/2026', null, null],
    ['12 Mar 2026', '2026-03-12', '2026-03-12'],
    ['March 4, 2026', '2026-03-04', '2026-03-04'],
    ['2026-03-04', '2026-03-04', '2026-03-04'],
    ['Visit 02/03/2026, next 05/06/2026', '2026-02-03', '2026-03-02'],
  ];
  for (const [text, mdy, dmy] of mdyCases) {
    const a = P.parseDate(text, { monthFirst: true });
    const b = P.parseDate(text, { dateOrder: 'mdy' });
    const d = P.parseDate(text);
    s.check(`parseDate mdy "${text}"`, a === mdy && b === mdy && d === dmy, JSON.stringify({ a, b, d }));
  }
  {
    const lines = ['Pet Name: Bruno', 'Date of visit: 03/04/2026', 'Follow-up: 03/18/2026'];
    const us = P.extractStructured(lines, { dateOrder: 'mdy' });
    const pk = P.extractStructured(lines);
    s.check('extractStructured mdy reads labelled dates month first',
      us.visit_date === '2026-03-04' && us.follow_up_date === '2026-03-18', canon(us));
    s.check('extractStructured default reads them day first',
      pk.visit_date === '2026-04-03' && pk.follow_up_date === '2026-03-18', canon(pk));
    const free = ['Bruno checkup', 'Seen on 06/07/2026'];
    s.check('extractStructured mdy: unlabelled visit date too',
      P.extractStructured(free, { monthFirst: true }).visit_date === '2026-06-07'
      && P.extractStructured(free).visit_date === '2026-07-06');
    const pages = [{ lines, confidence: 1.0, source: 'text_layer' }];
    s.check('assembleResult passes the date order on',
      P.assembleResult(pages, false, { dateOrder: 'mdy' }).structured.visit_date === '2026-03-04'
      && P.assembleResult(pages, false).structured.visit_date === '2026-04-03');
  }

  // ── document pipeline with a mocked module (same inputs as doc_full) ──
  for (const c of corpus.filter((x) => x.kind === 'doc_full')) {
    const inp = c.input;
    const isPdf = /\.pdf$/i.test(c.name);
    const native = {
      analyzePdf: async (uri, opts) => {
        s.check(`${c.name} pdf options`, canon(opts) === canon({ maxPages: 10, dpi: 200, maxDim: 2400, minAlnum: 40 }));
        let k = 0;
        return {
          pageCount: inp.jobs.length,
          truncated: !!inp.truncated,
          pages: inp.jobs.map((job) => (job.kind === 'text'
            ? { source: 'text', lines: job.lines.map((l) => ` ${l} `).concat(['   ']) }
            : { source: 'image', imageUri: `file:///cache/page-${k++}.png` })),
        };
      },
      recognizeText: async (uri) => {
        const m = /page-(\d+)\.png$/.exec(uri);
        return toNativeLines(inp.raw_pages[m ? Number(m[1]) : 0]);
      },
    };
    const res = await runDocument({ native }, isPdf ? 'file:///x/doc.pdf' : 'file:///x/photo.jpg',
      isPdf ? 'application/pdf' : 'image/jpeg');
    const ok = res.ok && canon(res.result) === canon(c.expected) && res.engine === 'device';
    s.check(`runDocument ${c.name}`, ok, ok ? '' : canon(res).slice(0, 300));
  }

  // ── error mapping ──
  const pdfErr = (code) => ({ analyzePdf: async () => { throw Object.assign(new Error('x'), { code }); } });
  let r = await runDocument({ native: pdfErr('E_PDF_PASSWORD') }, 'file:///a.pdf', 'application/pdf');
  s.check('password PDF -> user error', !r.ok && r.userError && !r.fallback && r.status === 400
    && r.message === 'This PDF is password protected. Please upload an unlocked copy.' && r.code === 'INVALID_INPUT');
  r = await runDocument({ native: pdfErr('E_PDF_EMPTY') }, 'file:///a.pdf', 'application/pdf');
  s.check('empty PDF -> user error', !r.ok && r.userError && r.message === 'The PDF has no pages.');
  r = await runDocument({ native: pdfErr('E_PDF_CORRUPT') }, 'file:///a.pdf', 'application/pdf');
  s.check('corrupt PDF -> fallback', !r.ok && r.fallback && !r.userError && r.code === 'E_PDF_CORRUPT');
  r = await runDocument({ native: { recognizeText: async () => { throw Object.assign(new Error('boom'), { code: 'E_OCR' }); } } },
    'file:///a.jpg', 'image/jpeg');
  s.check('OCR engine failure -> fallback', !r.ok && r.fallback && r.code === 'E_OCR');
  r = await runDocument({ native: { recognizeText: async () => ({ width: 10, height: 10, lines: [] }) } }, 'file:///a.jpg', 'image/jpeg');
  s.check('no text -> NO_TEXT user error', !r.ok && r.userError && r.status === 422 && r.code === 'NO_TEXT'
    && r.body.error === 'no_text' && r.body.details === null
    && r.message === 'No readable text was found in the document. Try a clearer, well-lit photo or a higher-quality scan.');
  r = await runDocument({ native: { recognizeText: async () => ({ lines: [{ text: 'Pet Name: Bruno', confidence: 0.3, corners: [[0, 0], [100, 0], [100, 20], [0, 20]] }] }) } },
    'file:///a.jpg', 'image/jpeg');
  s.check('lines under OCR_MIN_SCORE are dropped', !r.ok && r.code === 'NO_TEXT');
  r = await runDocument({ native: { recognizeText: async () => ({ lines: [{ text: 'Pet Name: Bruno', confidence: null, corners: [[0, 0], [100, 0], [100, 20], [0, 20]] }] }) } },
    'file:///a.jpg', 'image/jpeg');
  s.check('unscored lines are kept, no overall confidence claimed', r.ok && r.result.structured.pet_name === 'Bruno' && r.result.confidence === null);
  s.check('toOcrEntries skips malformed lines', toOcrEntries({ lines: [{ text: 'a' }, { text: 'b', corners: [[0, 0]] }] }).length === 0);
  {
    // Platform-engine scores (Vision's coarse 0.3, ML Kit's 0.466 'SID') must survive the 0.5 RapidOCR
    // filter; unknown engines (RapidOCR-like input) keep their score.
    const box = [[0, 0], [10, 0], [10, 5], [0, 5]];
    const line = { text: 'Pet Name: Bruno', confidence: 0.3, corners: box };
    const vision = toOcrEntries({ engine: 'apple-vision', lines: [line] });
    const mlkit = toOcrEntries({ engine: 'mlkit-text-recognition-v2', lines: [line] });
    const other = toOcrEntries({ lines: [line] });
    s.check('apple-vision scores are floored at OCR_MIN_SCORE', vision.length === 1 && vision[0][2] === 0.5);
    s.check('mlkit scores are floored at OCR_MIN_SCORE', mlkit.length === 1 && mlkit[0][2] === 0.5);
    s.check('other engines keep their score', other.length === 1 && other[0][2] === 0.3);
    // ML Kit's tight boxes are made 1.25x taller about their centre line (RapidOCR box geometry).
    const tall = mlkit[0][0];
    s.check('mlkit boxes are scaled to RapidOCR height', Math.abs((tall[3][1] - tall[0][1]) - 6.25) < 1e-9
      && Math.abs((tall[0][1] + tall[3][1]) / 2 - 2.5) < 1e-9 && tall[1][0] === 10 && vision[0][0][3][1] === 5);
  }
  {
    // runDocument forwards the date order (opts) to the parser.
    const box = (y) => [[0, y], [300, y], [300, y + 20], [0, y + 20]];
    const native = {
      recognizeText: async () => ({
        lines: [
          { text: 'Pet Name: Bruno', confidence: 0.9, corners: box(0) },
          { text: 'Date of visit: 03/04/2026', confidence: 0.9, corners: box(40) },
        ],
      }),
    };
    const us = await runDocument({ native }, 'file:///a.jpg', 'image/jpeg', { dateOrder: 'mdy' });
    const pk = await runDocument({ native }, 'file:///a.jpg', 'image/jpeg');
    s.check('runDocument mdy -> 4 March', us.ok && us.result.structured.visit_date === '2026-03-04', canon(us).slice(0, 200));
    s.check('runDocument default -> 3 April', pk.ok && pk.result.structured.visit_date === '2026-04-03', canon(pk).slice(0, 200));
  }
  s.check('isPdfInput', isPdfInput('content://x', 'application/pdf') && isPdfInput('file:///a/b.PDF', '')
    && !isPdfInput('file:///a.jpg', 'image/jpeg'));
  return s;
};
