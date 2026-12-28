#!/usr/bin/env node
'use strict';
/*
 * On-device AI parity tests (plain Node, no extra dependencies).
 *
 *   node test-ondevice/run.js [ocr|vision|audio|selftest|runner|hermes|bundle|region ...] [--verbose]
 *
 * Suites:
 *   ocr     OCR parser vs the golden corpus from app.py + document pipeline
 *   vision  YOLO decode/NMS/scale vs ultralytics, eye/breed payloads vs app.py
 *   audio   trim/pre-emphasis/RMS vs librosa, RandomForest vs sklearn,
 *           emotion payloads vs app.py
 *   selftest  dev self-test comparison rules / runner / bundled fixtures
 *   runner  public API scheduling: serialisation, per-run time limit, abort
 *   hermes  every src/ondevice file + the parser's regexes compile with hermesc
 *   bundle  Metro release bundle of src/ondevice/index.js -> hermesc -O (~20 s)
 *   deviceScan  runDeviceScan (src/api), "Read again" on a medical record, scan error texts
 *   memory  model pool policy through index.js (feature switch, background, capabilities)
 *   scanSync  background save queue (src/services/scanQueue.js): retries, backoff,
 *           idempotent client ids, per-user isolation, persistence, file cleanup
 *   speed   speed paths give the plain path's results: overlapped breed calls,
 *           batched YAMNet windows, cancel tokens, prewarm / prefetch, screen hook
 *   inbox   in-app Notifications inbox (src/utils/notificationInbox.js + read store):
 *           merge, scan items, read state, day groups, relative times, routes
 *   updater in-app updater (src/services/appUpdate*.js): manifest rules, download /
 *           resume / checksum / install flow, scripts/make-update-json.js
 *   serverAddress  runtime backend address (src/services/serverAddress.js)
 *   rateLimit  HTTP 429 handling: Retry-After parsing, the axios client (friendly
 *           message, no retry, cooldown for background requests), query cache retryAt
 *   cacheKeys  query cache keys: each screen key is invalidated by the mutation
 *           helpers that change its data (and only those); staff keys per role
 *   region  Settings > Region (src/services/region.js): detection, money in the
 *           chosen currency (PKR unchanged), amount parsing, exchange rates,
 *           account sync, request headers, phone and time zone helpers
 *
 * The fixtures were recorded with the original Python models (see README.md,
 * "ai-services/"). Exit code 1 when any check fails.
 */

// src/ondevice is ESM inside a package without "type": "module"; Node detects
// that and warns once per file. The warning is noise here.
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w && w.code === 'MODULE_TYPELESS_PACKAGE_JSON') return;
  console.warn(`${w.name}: ${w.message}`);
});

const SUITES = {
  ocr: require('./suites/ocr'),
  vision: require('./suites/vision'),
  audio: require('./suites/audio'),
  selftest: require('./suites/selftest'),
  runner: require('./suites/runner'),
  hermes: require('./suites/hermes'),
  bundle: require('./suites/bundle'),
  deviceScan: require('./suites/deviceScan'),
  memory: require('./suites/memory'),
  scanSync: require('./suites/scanSync'),
  speed: require('./suites/speed'),
  inbox: require('./suites/inbox'),
  updater: require('./suites/updater'),
  serverAddress: require('./suites/serverAddress'),
  rateLimit: require('./suites/rateLimit'),
  cacheKeys: require('./suites/cacheKeys'),
  region: require('./suites/region'),
};

async function main() {
  const args = process.argv.slice(2);
  const verbose = args.includes('--verbose');
  const picked = args.filter((a) => !a.startsWith('--'));
  const names = picked.length ? picked : Object.keys(SUITES);
  let pass = 0;
  let fail = 0;
  for (const name of names) {
    if (!SUITES[name]) throw new Error(`Unknown suite "${name}" (${Object.keys(SUITES).join(', ')})`);
    const t0 = Date.now();
    let s;
    try {
      s = await SUITES[name]();
    } catch (e) {
      console.log(`\n[${name}] CRASHED: ${e && e.stack}`);
      fail++;
      continue;
    }
    pass += s.pass;
    fail += s.fail;
    const status = s.fail ? 'FAIL' : 'PASS';
    console.log(`\n[${name}] ${status} ${s.pass}/${s.pass + s.fail} checks (${Date.now() - t0} ms)${s.notes ? `\n  ${s.notes}` : ''}`);
    for (const f of s.failures.slice(0, verbose ? Infinity : 25)) console.log(`  FAIL ${f}`);
    if (!verbose && s.failures.length > 25) console.log(`  ... ${s.failures.length - 25} more (use --verbose)`);
    for (const k of s.skipped) console.log(`  note: ${k}`);
  }
  console.log(`\nONDEVICE_TESTS: ${pass}/${pass + fail} passed`);
  process.exitCode = fail ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
