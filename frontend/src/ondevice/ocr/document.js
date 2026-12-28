// On-device version of POST /ocr/extract (app.py ocr_extract + _compute_ocr).
//
// Images: the platform text recogniser (ML Kit on Android, Apple Vision on
// iOS) returns lines with corner points; they go through the same reading-order
// grouping as RapidOCR's boxes on the server (_order_ocr_lines).
// PDFs: the native module reads each page's text layer and renders pages that
// have none (< 40 alphanumerics) to PNG for OCR, like _extract_pdf_pages().
// The structured fields, summary and confidence come from the shared parser,
// so the payload has exactly the server's shape.
import { MESSAGES } from '../rules.js';
import { createTimer, fallbackResult, okResult, pipelineStop, resultFromError, userErrorResult } from '../results.js';
import { OCR_MAX_PAGES, assembleResult, orderOcrLines, pyStrip } from './parse.js';

// app.py OCR_* defaults.
export const PDF_OPTIONS = { maxPages: OCR_MAX_PAGES, dpi: 200, maxDim: 2400, minAlnum: 40 };

// app.py OCR_MIN_SCORE; see toOcrEntries() for why ML Kit / Vision lines are floored to it.
const PLATFORM_MIN_SCORE = 0.5;
const PLATFORM_ENGINE_RE = /^(?:mlkit|apple-vision)/;
const MLKIT_ENGINE_RE = /^mlkit/;

// ML Kit returns tight line boxes, while RapidOCR's (unclipped DB) boxes, which
// the server's reading-order thresholds (_order_ocr_lines: same row within
// 0.55 x height, column gap > 1.5 x height) were tuned on, are taller. Measured
// on the fixture recordings (ocr_recordings vs the golden RapidOCR boxes, 107
// matched lines): median height ratio 1.23 (IQR 1.13-1.36). Without it, rows of
// a tilted table photo split apart (medicine names drift below their doses).
export const MLKIT_BOX_HEIGHT_SCALE = 1.25;

/** Scale a quadrilateral's height about its centre line (TL,TR,BR,BL order), keeping width and angle. */
function scaleBoxHeight(box, k) {
  const [tl, tr, br, bl] = box;
  const grow = (top, bottom) => {
    const mx = (top[0] + bottom[0]) / 2;
    const my = (top[1] + bottom[1]) / 2;
    return [[mx + (top[0] - mx) * k, my + (top[1] - my) * k], [mx + (bottom[0] - mx) * k, my + (bottom[1] - my) * k]];
  };
  const [tl2, bl2] = grow(tl, bl);
  const [tr2, br2] = grow(tr, br);
  return [tl2, tr2, br2, bl2];
}

const PDF_MIME = /^application\/(x-)?pdf$/i;
const PDF_EXT = /\.pdf(?:$|[?#])/i;

/** True when the upload should be treated as a PDF (mime type or extension). */
export function isPdfInput(uri, mimeType) {
  return PDF_MIME.test(String(mimeType || '').trim()) || PDF_EXT.test(String(uri || ''));
}

/**
 * Native recognizeText() lines -> RapidOCR result entries [box, text, score].
 * Lines without a confidence (ML Kit on iOS reports none) count as 1.0 here, so
 * they are kept; runDocument() then reports no overall confidence at all.
 * the server's OCR_MIN_SCORE (0.5) filter still applies in orderOcrLines(), but
 * platform-engine lines are floored at it (see below).
 */
export function toOcrEntries(recognized) {
  const entries = [];
  // app.py's OCR_MIN_SCORE (0.5) equals RapidOCR's own rejection threshold
  // (text_score 0.5): it is RapidOCR's score scale. ML Kit and Apple Vision
  // already drop what they can't read, and their confidences are on other
  // scales: Vision reports coarse 0.3 / 0.5 / 1.0 (a perfectly readable line
  // often comes back as 0.3); ML Kit puts correctly read report lines anywhere
  // from ~0.45 to 0.95 (corpus median 0.87; a correct table cell 'SID' scored
  // 0.466) and stray text in non-document photos at 0.40-0.82, so 0.5 doesn't
  // separate the two. Floor their lines at OCR_MIN_SCORE so the filter doesn't
  // throw away real report lines.
  const engine = String((recognized && recognized.engine) || '');
  const scoreFloor = PLATFORM_ENGINE_RE.test(engine) ? PLATFORM_MIN_SCORE : 0;
  const heightScale = MLKIT_ENGINE_RE.test(engine) ? MLKIT_BOX_HEIGHT_SCALE : 1;
  for (const line of (recognized && recognized.lines) || []) {
    const corners = line && line.corners;
    if (!Array.isArray(corners) || corners.length < 4) continue;
    let box = corners.slice(0, 4).map((p) => [Number(p[0]), Number(p[1])]);
    if (box.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) continue;
    if (heightScale !== 1) box = scaleBoxHeight(box, heightScale);
    const raw = typeof line.confidence === 'number' && Number.isFinite(line.confidence) ? line.confidence : 1.0;
    const score = Math.max(raw, scoreFloor);
    entries.push([box, line.text == null ? '' : String(line.text), score]);
  }
  return entries;
}

/** True when the engine scored at least one of the lines it read. */
function hasScores(recognized) {
  return ((recognized && recognized.lines) || []).some((line) => line && Number.isFinite(line.confidence));
}

/** OCR one image file into a page {lines, confidence, unscored, source:'ocr'}. */
async function ocrPage(native, imageUri) {
  let recognized;
  try {
    recognized = await native.recognizeText(imageUri);
  } catch (err) {
    throw pipelineStop(fallbackResult((err && err.code) || 'E_OCR', (err && err.message) || 'Text recognition failed.', err));
  }
  const ordered = orderOcrLines(toOcrEntries(recognized));
  return { lines: ordered.lines, confidence: ordered.confidence, unscored: !hasScores(recognized), source: 'ocr' };
}

/** Read a PDF into pages (text layer or OCR), mapping native PDF errors. */
async function pdfPages(native, uri, timer) {
  let analysis;
  try {
    analysis = await timer.time('pdfMs', () => native.analyzePdf(uri, PDF_OPTIONS));
  } catch (err) {
    const code = err && err.code;
    if (code === 'E_PDF_PASSWORD') {
      throw pipelineStop(userErrorResult(400, 'invalid_input', MESSAGES.pdfPassword, 'INVALID_INPUT'));
    }
    if (code === 'E_PDF_EMPTY') {
      throw pipelineStop(userErrorResult(400, 'invalid_input', MESSAGES.pdfEmpty, 'INVALID_INPUT'));
    }
    // A PDF this phone can't open may still be fine elsewhere: the report is
    // saved without details instead of being refused (src/api saveUnread).
    throw pipelineStop(fallbackResult(code || 'E_PDF_CORRUPT', (err && err.message) || MESSAGES.pdfCorrupt, err));
  }
  const pageCount = Number(analysis && analysis.pageCount) || 0;
  const rawPages = (analysis && analysis.pages) || [];
  if (!rawPages.length) {
    throw pipelineStop(userErrorResult(400, 'invalid_input', MESSAGES.pdfEmpty, 'INVALID_INPUT'));
  }
  const pages = [];
  for (const page of rawPages) {
    if (page && page.source === 'text') {
      // Same clean-up as app.py: strip lines, drop blank ones.
      const lines = (page.lines || []).map((ln) => pyStrip(String(ln))).filter((ln) => ln.length > 0);
      pages.push({ lines, confidence: 1.0, source: 'text_layer' });
    } else if (page && page.imageUri) {
      pages.push(await timer.time('ocrMs', () => ocrPage(native, page.imageUri)));
    } else {
      throw pipelineStop(fallbackResult('E_PDF_CORRUPT', 'PDF page could not be read on the device.'));
    }
  }
  const truncated = typeof analysis.truncated === 'boolean' ? analysis.truncated : pageCount > PDF_OPTIONS.maxPages;
  return { pages, truncated };
}

/**
 * @param deps      { native }
 * @param uri       file:// (or content://) URI of the picked document
 * @param mimeType  e.g. 'image/jpeg' or 'application/pdf'
 * @param opts      { dateOrder: 'dmy' | 'mdy' } or { monthFirst } (default: day first)
 * @returns Result whose `result` is the /ocr/extract payload
 */
export async function runDocument(deps, uri, mimeType, opts = {}) {
  const timer = createTimer();
  try {
    const { native } = deps;
    let pages;
    let truncated = false;
    if (isPdfInput(uri, mimeType)) {
      ({ pages, truncated } = await pdfPages(native, uri, timer));
    } else {
      pages = [await timer.time('ocrMs', () => ocrPage(native, uri))];
    }
    const payload = assembleResult(pages, truncated, opts);
    if (payload.error) {
      throw pipelineStop(userErrorResult(422, payload.error, payload.message, payload.code));
    }
    // No score from the engine: say so (null) instead of claiming 100%. The
    // screens and the backend leave the figure out.
    if (pages.some((p) => p.unscored && p.lines.length)) payload.confidence = null;
    return okResult(payload, timer.finish());
  } catch (err) {
    const res = resultFromError(err);
    res.timings = timer.finish();
    return res;
  }
}
