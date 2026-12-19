'use strict';
// (12) In-app Notifications inbox (src/utils/notificationInbox.js and the
// read-state store src/utils/notificationReadStore.js). The real sources are
// transpiled with the app's Babel, no React Native: AsyncStorage is faked.
//   merge (dedupe, server wins, order), device items from the scan queue,
//   read state (48 h baseline, mark / mark-all immutability, changed ids,
//   60-day prune, 500 cap), local-day grouping and relative times (built
//   from local-date helpers, so they hold in any TZ; run with
//   TZ=Asia/Karachi for the clinic zone), role-aware routes (same shape as
//   notificationLogic.routeForTarget), unread filter, the per-user store,
//   polling after a 429 (skipped until retryAt) and the stale-error toast rule.
const path = require('path');
const Module = require('module');
const assert = require('assert/strict');
const { FRONTEND, Suite } = require('../lib/util');

/** Load src files through Babel (ESM → CJS); relative imports too. */
function makeLoader(stubs = {}) {
  const babel = require(path.join(FRONTEND, 'node_modules/@babel/core'));
  const cjsPlugin = path.join(FRONTEND, 'node_modules/@babel/plugin-transform-modules-commonjs');
  const cache = new Map();
  const load = (file) => {
    const resolved = file.endsWith('.js') ? file : `${file}.js`;
    if (cache.has(resolved)) return cache.get(resolved).exports;
    const { code } = babel.transformFileSync(resolved, { babelrc: false, configFile: false, plugins: [cjsPlugin] });
    const m = new Module(resolved, module);
    m.filename = resolved;
    m.paths = Module._nodeModulePaths(path.dirname(resolved));
    m.require = (id) => {
      if (Object.prototype.hasOwnProperty.call(stubs, id)) return stubs[id];
      if (id.startsWith('.')) return load(path.resolve(path.dirname(resolved), id));
      return Module.prototype.require.call(m, id);
    };
    cache.set(resolved, m);
    m._compile(code, resolved);
    return m.exports;
  };
  return (rel) => load(path.join(FRONTEND, rel));
}

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
// Local wall-clock time → epoch ms (the device's calendar, whatever TZ).
const local = (y, mo, d, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s).getTime();
const iso = (ms) => new Date(ms).toISOString();

const srv = (id, atMs, extra = {}) => ({
  id, type: 'report_update', title: `T ${id}`, body: 'b', at: iso(atMs), icon: 'megaphone-outline', tone: 'rose',
  pushed: false, target: { tab: 'HomeTab', screen: 'ReportDetail', params: { id: 'r1' } }, ...extra,
});
const scan = (id, over = {}) => ({
  id, kind: 'ai', userId: 'u1', status: 'pending', createdAt: 1_700_000_000_000, attempts: 0,
  fields: { pet_id: 'p1' }, meta: { predictionType: 'breed_dog' }, ...over,
});

function fakeStorage() {
  const w = { store: new Map(), fail: false, gate: null, sets: 0 };
  w.api = {
    getItem: async (k) => {
      if (w.gate) await w.gate;
      if (w.fail) throw new Error('disk');
      return w.store.has(k) ? w.store.get(k) : null;
    },
    setItem: async (k, v) => { w.sets++; if (w.fail) throw new Error('disk'); w.store.set(k, v); },
    removeItem: async (k) => { w.store.delete(k); },
  };
  return w;
}
const flush = () => new Promise((r) => setTimeout(r, 0));

module.exports = async function inboxSuite() {
  const s = new Suite('inbox');
  const load = makeLoader();
  const I = load('src/utils/notificationInbox.js');
  const L = load('src/utils/notificationLogic.js');
  const t = async (name, fn) => {
    try {
      await fn();
      s.check(name, true);
    } catch (e) {
      s.check(name, false, e && (e.stack || e.message).split('\n').slice(0, process.env.INBOX_DEBUG ? 14 : 3).join(' | '));
    }
  };
  const NOW = local(2026, 12, 16, 15, 0);

  // ── merge ──
  await t('merge: dedupe by id (server wins), newest first, ties by id, device items included', async () => {
    const server = [srv('b', NOW - HOUR), srv('a', NOW - HOUR), srv('c', NOW - 3 * HOUR), srv('scan:x', NOW - 5 * HOUR, { title: 'server copy' })];
    const device = [
      { id: 'scan:x', title: 'device copy', at: iso(NOW - 10 * 60000) },
      { id: 'scan:y', title: 'dev', at: iso(NOW - 2 * HOUR) },
    ];
    const m = I.mergeInbox(server, device);
    assert.deepEqual(m.map((x) => x.id), ['a', 'b', 'scan:y', 'c', 'scan:x']);
    assert.equal(m.find((x) => x.id === 'scan:x').title, 'server copy');
    assert.equal(m.find((x) => x.id === 'scan:y').source, 'device');
    assert.equal(m.find((x) => x.id === 'a').source, 'server');
    assert.equal(m[0].atMs, NOW - HOUR);
  });
  await t('merge: duplicate server ids keep the first; items without id / valid at are dropped; inputs untouched', async () => {
    const server = [srv('a', NOW - HOUR, { title: 'first' }), srv('a', NOW, { title: 'second' }), { id: '', at: iso(NOW) }, { id: 'z', at: 'nope' }, null];
    const frozen = JSON.stringify(server);
    const m = I.mergeInbox(server, undefined);
    assert.deepEqual(m.map((x) => [x.id, x.title]), [['a', 'first']]);
    assert.equal(JSON.stringify(server), frozen);
    assert.deepEqual(I.mergeInbox(null, null), []);
  });

  // ── device items ──
  await t('deviceItemsFromScans: saving / offline / auth → scan:<id>; failed → scan:<id>:failed', async () => {
    const items = I.deviceItemsFromScans([
      scan('s1'),
      scan('s2', { status: 'saving' }),
      scan('s3', { lastError: { message: 'offline' } }),
      scan('s4', { waitingForAuth: true, lastError: { status: 401 } }),
      scan('s5', { status: 'failed', lastError: { message: 'x' } }),
    ], { now: NOW });
    assert.deepEqual(items.map((x) => [x.id, x.meta.state]), [
      ['scan:s1', 'saving'], ['scan:s2', 'saving'], ['scan:s3', 'offline'], ['scan:s4', 'auth'], ['scan:s5:failed', 'failed'],
    ]);
    const by = Object.fromEntries(items.map((x) => [x.id, x]));
    assert.equal(by['scan:s1'].title, 'Scan waiting to save');
    assert.equal(by['scan:s1'].body, 'Breed check · Saving now…');
    assert.equal(by['scan:s3'].body, "Breed check · Will save when you're back online");
    assert.equal(by['scan:s4'].body, 'Breed check · Will save after you sign in again');
    assert.equal(by['scan:s5:failed'].title, "Scan couldn't be saved");
    assert.equal(by['scan:s5:failed'].body, 'Breed check · Open it to retry or discard');
    assert.equal(by['scan:s5:failed'].icon, 'cloud-offline-outline');
    assert.equal(by['scan:s5:failed'].tone, 'rose');
    assert.equal(by['scan:s1'].icon, 'cloud-upload-outline');
    assert.equal(by['scan:s1'].tone, 'lavender');
    items.forEach((x) => {
      assert.equal(x.source, 'device');
      assert.equal(x.pushed, false);
      assert.equal(x.type, 'scan_pending');
      assert.equal(x.at, iso(1_700_000_000_000));
    });
  });
  await t('deviceItemsFromScans: AI target with / without pet, labels per prediction type; OCR target pendingScanId', async () => {
    const [withPet, noPet, eye, emo, ocr, ocrFailed] = I.deviceItemsFromScans([
      scan('a1'),
      scan('a2', { fields: {}, meta: {} }),
      scan('a3', { meta: { predictionType: 'eye_disease_cat' } }),
      scan('a4', { meta: { predictionType: 'emotion_dog' } }),
      scan('o1', { kind: 'ocr', fields: { pet_id: 'p9' }, meta: { petName: 'Rex' } }),
      scan('o2', { kind: 'ocr', status: 'failed' }),
    ], { now: NOW });
    assert.deepEqual(withPet.target, { tab: 'HomeTab', screen: 'AllPredictions', params: { petId: 'p1' } });
    assert.deepEqual(noPet.target, { tab: 'HomeTab', screen: 'AllPredictions', params: {} });
    assert.equal(noPet.body, 'Saving now…');
    assert.equal(eye.body, 'Eye check · Saving now…');
    assert.equal(emo.body, 'Mood check · Saving now…');
    assert.equal(ocr.title, 'Record waiting to save');
    assert.equal(ocr.tone, 'sky');
    assert.equal(ocr.body, 'Saving now…');
    assert.deepEqual(ocr.target, { tab: 'HomeTab', screen: 'MedicalRecordDetail', params: { pendingScanId: 'o1' } });
    assert.equal(ocrFailed.id, 'scan:o2:failed');
    assert.equal(ocrFailed.title, "Record couldn't be saved");
    assert.equal(ocrFailed.tone, 'rose');
  });
  await t('deviceItemsFromScans: future createdAt clamped to now; junk entries skipped', async () => {
    const items = I.deviceItemsFromScans([scan('f', { createdAt: NOW + DAY }), null, { kind: 'ai' }], { now: NOW });
    assert.equal(items.length, 1);
    assert.equal(items[0].atMs, NOW);
    assert.deepEqual(I.deviceItemsFromScans(undefined), []);
  });

  // ── read state ──
  const feed = [srv('new1', NOW - HOUR), srv('new2', NOW - 47 * HOUR), srv('old1', NOW - 49 * HOUR), srv('old2', NOW - 10 * DAY)];
  await t('baseline: items older than 48 h start read, newer stay unread', async () => {
    const merged = I.mergeInbox(feed, []);
    const st = I.baselineReadState(merged, NOW);
    assert.equal(st.v, 1);
    assert.equal(st.baselineAt, NOW);
    assert.deepEqual(Object.keys(st.read).sort(), ['old1', 'old2']);
    assert.equal(st.read.old1, NOW - 49 * HOUR);
    assert.equal(I.countUnread(merged, st), 2);
    const applied = I.applyReadState(merged, st);
    assert.deepEqual(applied.map((x) => [x.id, x.unread]), [['new1', true], ['new2', true], ['old1', false], ['old2', false]]);
  });
  await t('no read state yet → nothing unread (no badge flash while loading)', async () => {
    const merged = I.mergeInbox(feed, []);
    assert.equal(I.countUnread(merged, null), 0);
    assert.ok(I.applyReadState(merged, null).every((x) => x.unread === false));
  });
  await t('markRead / markAllRead return new objects and leave the input state untouched; device items count', async () => {
    const device = I.deviceItemsFromScans([scan('d1', { createdAt: NOW - 60000 })], { now: NOW });
    const merged = I.mergeInbox(feed, device);
    const st0 = I.baselineReadState(I.mergeInbox(feed, []), NOW);
    const snap = JSON.stringify(st0);
    assert.equal(I.countUnread(merged, st0), 3, 'two new server items + one device item');
    const st1 = I.markReadState(st0, [merged.find((x) => x.id === 'new1')], NOW);
    assert.notEqual(st1, st0);
    assert.notEqual(st1.read, st0.read);
    assert.equal(JSON.stringify(st0), snap);
    assert.equal(st1.read.new1, NOW - HOUR, 'stamped with the item time');
    assert.equal(I.countUnread(merged, st1), 2);
    const st2 = I.markReadState(st1, ['scan:d1'], NOW);
    assert.equal(st2.read['scan:d1'], NOW, 'a bare id is stamped with now');
    assert.equal(I.countUnread(merged, st2), 1);
    const st3 = I.markAllReadState(st1, merged, NOW);
    assert.equal(I.countUnread(merged, st3), 0);
    assert.equal(st3.baselineAt, NOW);
    assert.equal(I.countUnread(merged, st1), 2, 'earlier state unchanged');
    // markRead with no state yet starts one
    const st4 = I.markReadState(null, ['x'], NOW);
    assert.deepEqual(st4, { v: 1, baselineAt: NOW, read: { x: NOW } });
  });
  await t('an item whose id changes (vet_today count 2 → 3) is unread again', async () => {
    const day = '2026-12-16';
    const v2 = srv(`vet_today:${day}:2`, local(2026, 12, 16, 0, 0), { type: 'vet_today' });
    const st = I.markAllReadState(null, I.mergeInbox([v2], []), NOW);
    const v3 = { ...v2, id: `vet_today:${day}:3` };
    const merged = I.mergeInbox([v3], []);
    assert.equal(I.countUnread(merged, st), 1);
    assert.equal(I.applyReadState(merged, st)[0].unread, true);
  });
  await t('prune: marks older than 60 days dropped, then only the newest 500 kept', async () => {
    const read = { recent: NOW - DAY, edge: NOW - 60 * DAY, stale: NOW - 60 * DAY - 1, junk: 'x' };
    const p1 = I.pruneReadState({ v: 1, baselineAt: 5, read }, NOW);
    assert.deepEqual(Object.keys(p1.read).sort(), ['edge', 'recent']);
    assert.equal(p1.baselineAt, 5);
    const many = {};
    for (let i = 0; i < 620; i++) many[`id${String(i).padStart(3, '0')}`] = NOW - i * 60000;
    const p2 = I.pruneReadState({ v: 1, baselineAt: 1, read: many }, NOW);
    const keys = Object.keys(p2.read);
    assert.equal(keys.length, I.READ_MAX_ENTRIES);
    assert.equal(I.READ_MAX_ENTRIES, 500);
    assert.ok(p2.read.id000 && p2.read.id499 && !p2.read.id500, 'newest 500 kept');
    assert.equal(Object.keys(many).length, 620, 'input untouched');
    // markRead prunes too
    const p3 = I.markReadState({ v: 1, baselineAt: 1, read: many }, ['fresh'], NOW);
    assert.equal(Object.keys(p3.read).length, 500);
    assert.equal(p3.read.fresh, NOW);
  });
  await t('a long-lived item (vaccine overdue for months) stays read: mark floored, re-stamped before the prune', async () => {
    const vac = srv('vaccine_due:p1:rabies:overdue:2026-08-01', NOW - 120 * DAY, { type: 'vaccine_due' });
    const merged = I.mergeInbox([vac], []);
    // Marked read today: survives the prune that markRead runs.
    const st1 = I.markReadState(null, merged, NOW);
    assert.equal(st1.read[vac.id], NOW - I.READ_MARK_FLOOR_MS);
    assert.equal(I.countUnread(merged, st1), 0);
    // Baseline too.
    const b = I.baselineReadState(merged, NOW);
    assert.equal(I.countUnread(merged, I.pruneReadState(b, NOW)), 0);
    // Not stale yet; 20 days later it is, and re-stamping keeps it read past day 60.
    assert.deepEqual(I.staleReadMarks(merged, st1, NOW), []);
    const later = NOW + 20 * DAY;
    const stale = I.staleReadMarks(merged, st1, later);
    assert.deepEqual(stale.map((x) => x.id), [vac.id]);
    const st2 = I.markReadState(st1, stale, later);
    assert.deepEqual(I.staleReadMarks(merged, st2, later), [], 'no refresh loop');
    // (the next refresh is due 15 days later, well before this mark's prune)
    assert.equal(I.countUnread(merged, I.pruneReadState(st2, later + 25 * DAY)), 0);
    assert.ok(I.staleReadMarks(merged, st2, later + 16 * DAY).length === 1);
    // Unread items and missing state are never "stale".
    assert.deepEqual(I.staleReadMarks(merged, null, later), []);
    assert.deepEqual(I.staleReadMarks(merged, { v: 1, baselineAt: 1, read: {} }, later), []);
  });
  await t('parseReadState: valid JSON in, anything else → null', async () => {
    assert.deepEqual(I.parseReadState(JSON.stringify({ v: 1, baselineAt: 3, read: { a: 1, b: 'x' } })), { v: 1, baselineAt: 3, read: { a: 1 } });
    assert.equal(I.parseReadState('{bad'), null);
    assert.equal(I.parseReadState(JSON.stringify({ v: 2, read: {} })), null);
    assert.equal(I.parseReadState(JSON.stringify({ v: 1, read: [] })), null);
    assert.equal(I.parseReadState(null), null);
  });

  // ── days and times ──
  await t('groupByDay: local midnight splits Today / Yesterday / Earlier; empty groups left out; future → today', async () => {
    const now = local(2026, 12, 16, 0, 30);
    const items = [
      { id: 'future', atMs: now + 60000 },
      { id: 'justAfterMidnight', atMs: local(2026, 12, 16, 0, 0, 0) },
      { id: 'justBeforeMidnight', atMs: local(2026, 12, 15, 23, 59, 59) },
      { id: 'yStart', atMs: local(2026, 12, 15, 0, 0, 0) },
      { id: 'dayBefore', atMs: local(2026, 12, 14, 23, 59, 59) },
    ];
    const g = I.groupByDay(items, now);
    assert.deepEqual(g.map((x) => [x.key, x.title, x.data.map((d) => d.id)]), [
      ['today', 'Today', ['future', 'justAfterMidnight']],
      ['yesterday', 'Yesterday', ['justBeforeMidnight', 'yStart']],
      ['earlier', 'Earlier', ['dayBefore']],
    ]);
    const onlyOld = I.groupByDay([{ id: 'o', at: iso(local(2026, 1, 1, 12)) }], now);
    assert.deepEqual(onlyOld.map((x) => x.key), ['earlier']);
    assert.deepEqual(I.groupByDay([], now), []);
  });
  await t('formatRelativeTime boundaries: 59 s, 1 min, 59 min, 1 h, 23 h, yesterday, this year, other year', async () => {
    const now = local(2026, 12, 16, 23, 30);
    const f = (ms) => I.formatRelativeTime(ms, now);
    assert.equal(f(now), 'Just now');
    assert.equal(f(now - 59 * 1000), 'Just now');
    assert.equal(f(now + 30 * 1000), 'Just now', 'small clock skew');
    assert.equal(f(now - 60 * 1000), '1m');
    assert.equal(f(now - 59 * 60000 - 59000), '59m');
    assert.equal(f(now - HOUR), '1h');
    assert.equal(f(local(2026, 12, 16, 0, 30)), '23h');
    assert.equal(f(local(2026, 12, 15, 16, 10)), 'Yesterday, 4:10 PM');
    assert.equal(f(local(2026, 12, 15, 0, 5)), 'Yesterday, 12:05 AM');
    assert.equal(f(local(2026, 12, 15, 12, 0)), 'Yesterday, 12:00 PM');
    assert.equal(f(local(2026, 12, 14, 23, 59)), '14 Dec');
    assert.equal(f(local(2026, 1, 2, 9, 0)), '2 Jan');
    assert.equal(f(local(2025, 12, 12, 9, 0)), '12 Dec 2025');
    assert.equal(f(iso(local(2026, 12, 12, 9, 0))), '12 Dec', 'ISO strings accepted');
    assert.equal(I.formatRelativeTime('nope', now), '');
  });
  await t('formatRelativeTime: just after midnight, 50 min ago is minutes, 2 h ago is yesterday', async () => {
    const now = local(2026, 12, 16, 1, 0);
    assert.equal(I.formatRelativeTime(now - 50 * 60000, now), '50m');
    assert.equal(I.formatRelativeTime(local(2026, 12, 15, 23, 0), now), 'Yesterday, 11:00 PM');
  });
  await t('formatRelativeTime long form for screen readers', async () => {
    const now = local(2026, 12, 16, 23, 30);
    assert.equal(I.formatRelativeTime(now - 60000, now, { long: true }), '1 minute ago');
    assert.equal(I.formatRelativeTime(now - 5 * 60000, now, { long: true }), '5 minutes ago');
    assert.equal(I.formatRelativeTime(now - HOUR, now, { long: true }), '1 hour ago');
    assert.equal(I.formatRelativeTime(now - 3 * HOUR, now, { long: true }), '3 hours ago');
  });

  // ── navigation ──
  const ALL = ['ReportDetail', 'AppointmentDetail', 'Appointments', 'Vaccination', 'AdoptionDetail', 'ManageAdoptionRequests',
    'Adoption', 'CampaignDetail', 'DonationReceipt', 'MyDonations', 'AllPredictions', 'MedicalRecordDetail'];
  const STAFF = ['RescueCoordination', 'DonationManage'];
  await t('routeForInboxTarget: every contract screen for every role (staff screens for ngo / admin only)', async () => {
    for (const role of ['user', 'vet', 'ngo', 'admin']) {
      for (const screen of [...ALL, ...STAFF]) {
        const r = I.routeForInboxTarget({ tab: 'HomeTab', screen, params: { id: 'x1' } }, role);
        const allowed = ALL.includes(screen) || role === 'ngo' || role === 'admin';
        if (!allowed) {
          assert.equal(r, null, `${role} ${screen}`);
          continue;
        }
        assert.deepEqual(r, { name: 'Main', params: { screen: 'HomeTab', params: { screen, params: { id: 'x1' }, initial: false } } }, `${role} ${screen}`);
      }
    }
    for (const role of ['user', 'vet']) {
      assert.equal(I.routeForInboxTarget({ tab: 'HomeTab', screen: 'RescueCoordination', params: {} }, role), null);
      assert.equal(I.routeForInboxTarget({ tab: 'HomeTab', screen: 'DonationManage', params: {} }, role), null);
    }
  });
  await t('routeForInboxTarget: unknown screen / role / tab, null target → null; empty params → undefined', async () => {
    assert.equal(I.routeForInboxTarget({ tab: 'HomeTab', screen: 'Nope', params: {} }, 'user'), null);
    assert.equal(I.routeForInboxTarget({ tab: 'HomeTab', screen: 'ReportDetail', params: {} }, 'guest'), null);
    assert.equal(I.routeForInboxTarget({ tab: 'DonateTab', screen: 'MyDonations' }, 'user'), null);
    assert.equal(I.routeForInboxTarget(null, 'user'), null);
    assert.equal(I.routeForInboxTarget({ screen: 'Appointments' }, 'vet').params.params.params, undefined);
    assert.equal(I.routeForInboxTarget({ tab: 'HomeTab', screen: 'AllPredictions', params: {} }, 'user').params.params.params, undefined);
  });
  await t('routeForInboxTarget: same nested shape as notificationLogic.routeForTarget', async () => {
    for (const role of ['user', 'vet', 'ngo', 'admin']) {
      assert.deepEqual(
        I.routeForInboxTarget({ tab: 'HomeTab', screen: 'AppointmentDetail', params: { appointmentId: 'a1' } }, role),
        L.routeForTarget({ type: 'appointment', appointmentId: 'a1' }, role),
      );
      assert.deepEqual(
        I.routeForInboxTarget({ tab: 'HomeTab', screen: 'Appointments', params: {} }, role),
        L.routeForTarget({ type: 'appointment' }, role),
      );
      assert.deepEqual(
        I.routeForInboxTarget({ tab: 'HomeTab', screen: 'Vaccination', params: { petId: 'p1' } }, role),
        L.routeForTarget({ type: 'vaccination', petId: 'p1' }, role),
      );
    }
    // vet: donation targets open in the Home stack in both helpers
    assert.deepEqual(
      I.routeForInboxTarget({ tab: 'HomeTab', screen: 'DonationReceipt', params: { donationId: 'd1' } }, 'vet'),
      L.routeForTarget({ type: 'donation', donationId: 'd1' }, 'vet'),
    );
  });

  // ── filter ──
  await t('filterInbox: unread keeps only unread items; all keeps everything', async () => {
    const merged = I.mergeInbox(feed, []);
    const applied = I.applyReadState(merged, I.baselineReadState(merged, NOW));
    assert.deepEqual(I.filterInbox(applied, 'unread').map((x) => x.id), ['new1', 'new2']);
    assert.equal(I.filterInbox(applied, 'all').length, 4);
    assert.equal(I.filterInbox(applied).length, 4);
    assert.deepEqual(I.filterInbox(null, 'unread'), []);
  });

  // ── fresh=1 gate (pull-to-refresh / after the user's own action) ──
  await t('createFreshGate: force or a new invalidation → fresh once; polls stay cached', async () => {
    const g = I.createFreshGate();
    assert.equal(g.begin({ invalidation: 0 }), false, 'first load');
    assert.equal(g.inFlightFresh, false);
    assert.equal(g.begin({ invalidation: 0 }), false, 'poll');
    assert.equal(g.begin({ force: true, invalidation: 0 }), true, 'pull-to-refresh');
    assert.equal(g.inFlightFresh, true);
    assert.equal(g.begin({ invalidation: 0 }), false, 'next poll is cached again');
    assert.equal(g.begin({ invalidation: 2 }), true, 'after an invalidation');
    assert.equal(g.begin({ invalidation: 2 }), false, 'only once');
    assert.equal(g.begin({ invalidation: 0 }), true, 'new entry (user switch / logout wipe): once');
    assert.equal(g.begin({ invalidation: 0 }), false);
    assert.equal(g.begin(), false);
  });
  await t('createFreshGate + queryCache: invalidateQueries([notifications]) makes the next fetch fresh; a running poll is detectable', async () => {
    const w = fakeStorage();
    w.api.getAllKeys = async () => [...w.store.keys()];
    w.api.multiRemove = async (ks) => { ks.forEach((k) => w.store.delete(k)); };
    const loadQ = makeLoader({ '@react-native-async-storage/async-storage': { __esModule: true, default: w.api } });
    const Q = loadQ('src/utils/queryCache.js');
    const gate = I.createFreshGate();
    const KEY = 'notifications';
    Q.setQueryCacheScope('u1');
    const calls = [];
    let release = null;
    const fetcher = (force = false) => () => {
      calls.push(gate.begin({ force, invalidation: Q.getQueryEntry(KEY).invalidation }));
      if (!release) return Promise.resolve({ items: [] });
      return new Promise((r) => { release = () => r({ items: [] }); });
    };
    await Q.ensureQuery(KEY, fetcher(), { force: true });
    await Q.ensureQuery(KEY, fetcher(), { force: true }); // poll
    await Q.invalidateQueries(['reports'], ['notifications']); // user filed a report
    await Q.ensureQuery(KEY, fetcher(), { ttl: 30_000 }); // stale → refetch
    await Q.ensureQuery(KEY, fetcher(), { force: true }); // next poll
    await Q.ensureQuery(KEY, fetcher(true), { force: true }); // pull-to-refresh
    assert.deepEqual(calls, [false, false, true, false, true]);
    // A poll still running: the refresh would join it, and the hook can see that.
    release = true;
    const running = Q.ensureQuery(KEY, fetcher(), { force: true });
    await flush();
    assert.equal(Q.getQueryEntry(KEY).fetching, true);
    assert.equal(gate.inFlightFresh, false, 'the running request is a cached poll → refresh waits, then asks fresh');
    release();
    await running;
    assert.equal(Q.getQueryEntry(KEY).fetching, false);
    await Q.clearQueryCache();
  });

  // ── polling after a 429 ──
  await t('shouldPollTick: skipped until retryAt after a 429; while failing only every 5th tick', async () => {
    const now = 1_000_000;
    assert.equal(I.POLL_TICKS_WHILE_FAILING, 5);
    assert.equal(I.shouldPollTick({ ticks: 1, now }), true);
    assert.equal(I.shouldPollTick({ ticks: 1, failing: true, now }), false);
    assert.equal(I.shouldPollTick({ ticks: 5, failing: true, now }), true);
    // 429 with Retry-After 150 s: ticks at +60 s and +120 s are skipped, +180 s polls
    const retryAt = now + 150_000;
    const polled = [1, 2, 3].map((k) => I.shouldPollTick({ ticks: k, retryAt, now: now + k * 60_000 }));
    assert.deepEqual(polled, [false, false, true]);
    // even a 5th tick (failing) waits for retryAt
    assert.equal(I.shouldPollTick({ ticks: 5, failing: true, retryAt, now: now + 60_000 }), false);
    // both rules at once after retryAt
    assert.equal(I.shouldPollTick({ ticks: 4, failing: true, retryAt, now: now + 200_000 }), false);
    assert.equal(I.shouldPollTick({ ticks: 10, failing: true, retryAt, now: now + 200_000 }), true);
  });
  await t('shouldRefetchOnResume: stale feed refetched on return, unless a 429 asked to wait', async () => {
    const now = 5_000_000;
    assert.equal(I.shouldRefetchOnResume({ updatedAt: now - 31_000, staleMs: 30_000, now }), true);
    assert.equal(I.shouldRefetchOnResume({ updatedAt: now - 10_000, staleMs: 30_000, now }), false);
    assert.equal(I.shouldRefetchOnResume({ updatedAt: 0, staleMs: 30_000, now }), true);
    assert.equal(I.shouldRefetchOnResume({ updatedAt: now - 31_000, staleMs: 30_000, retryAt: now + 1, now }), false);
    assert.equal(I.shouldRefetchOnResume({ updatedAt: now - 31_000, staleMs: 30_000, retryAt: now, now }), true);
  });
  await t('shouldToastStaleError: background 429s never toast; a pulled 429 toasts at most once per 30 s; other errors as before', async () => {
    const RL = load('src/utils/rateLimit.js');
    const now = 10_000_000;
    const rl = { status: 429, rateLimited: true, message: 'wait' };
    const bg = { ...rl, background: true };
    assert.equal(RL.shouldToastStaleError(null), false);
    assert.equal(RL.shouldToastStaleError({ status: 503 }), true, 'other errors unchanged (background or not)');
    assert.equal(RL.shouldToastStaleError({ status: 503, background: true }), true);
    assert.equal(RL.shouldToastStaleError({ isNetworkError: true }, { userInitiated: false }), true);
    assert.equal(RL.shouldToastStaleError(rl, { userInitiated: false, now }), false, 'poll / focus refetch');
    assert.equal(RL.shouldToastStaleError(bg, { userInitiated: true, now }), false, 'flagged background');
    assert.equal(RL.shouldToastStaleError(rl, { userInitiated: true, now }), true, 'pull-to-refresh');
    assert.equal(RL.shouldToastStaleError(rl, { userInitiated: true, now, lastRateLimitToastAt: now - 10_000 }), false, 'throttled');
    assert.equal(RL.shouldToastStaleError(rl, { userInitiated: true, now, lastRateLimitToastAt: now - 30_000 }), true);
    // a 60 s poll failing with 429 for 10 minutes: zero toasts
    let toasts = 0;
    let last = -Infinity;
    for (let k = 0; k < 10; k++) {
      const err = { ...bg };
      if (RL.shouldToastStaleError(err, { userInitiated: !err.background, now: now + k * 60_000, lastRateLimitToastAt: last })) {
        toasts += 1;
        last = now + k * 60_000;
      }
    }
    assert.equal(toasts, 0);
  });

  // ── read store (AsyncStorage faked) ──
  const storeWith = (w) => makeLoader({ '@react-native-async-storage/async-storage': { __esModule: true, default: w.api } })(
    'src/utils/notificationReadStore.js',
  );
  await t('store: per-user key, baseline once after load, survives a fresh module (app restart)', async () => {
    const w = fakeStorage();
    const S = storeWith(w);
    const st = S.getReadStore('u1');
    let calls = 0;
    const off = st.subscribe(() => { calls++; });
    assert.equal(st.ensureBaseline(feed, NOW), false, 'not before storage was read');
    await flush();
    assert.equal(st.getSnapshot().loaded, true);
    assert.equal(st.getSnapshot().state, null);
    assert.equal(st.ensureBaseline(I.mergeInbox(feed, []), NOW), true);
    assert.equal(st.ensureBaseline(I.mergeInbox(feed, []), NOW), false, 'only once');
    await flush();
    assert.ok(calls >= 2);
    assert.ok(w.store.has('notif_inbox_v1:u1'));
    assert.equal(S.readStateKey('u1'), 'notif_inbox_v1:u1');
    st.markRead(['new1'], NOW);
    await flush();
    off();
    // A fresh module (new app session) reads the saved state.
    const S2 = storeWith(w);
    const st2 = S2.getReadStore('u1');
    st2.subscribe(() => {});
    await flush();
    const snap = st2.getSnapshot();
    assert.deepEqual(Object.keys(snap.state.read).sort(), ['new1', 'old1', 'old2']);
    assert.equal(st2.ensureBaseline(feed, NOW), false, 'stored state → no new baseline');
    // Another user has nothing yet.
    const other = S2.getReadStore('u2');
    other.subscribe(() => {});
    await flush();
    assert.equal(other.getSnapshot().state, null);
  });
  await t('store: a mark made while storage is still loading is merged with the stored marks', async () => {
    const w = fakeStorage();
    w.store.set('notif_inbox_v1:u1', JSON.stringify({ v: 1, baselineAt: 1, read: { a: NOW - DAY } }));
    let open;
    w.gate = new Promise((r) => { open = r; });
    const S = storeWith(w);
    const st = S.getReadStore('u1');
    st.subscribe(() => {});
    st.markRead(['b'], NOW);
    assert.equal(st.getSnapshot().loaded, false);
    open();
    await flush();
    await flush();
    const snap = st.getSnapshot();
    assert.equal(snap.loaded, true);
    assert.deepEqual(Object.keys(snap.state.read).sort(), ['a', 'b']);
    assert.deepEqual(Object.keys(JSON.parse(w.store.get('notif_inbox_v1:u1')).read).sort(), ['a', 'b']);
  });
  await t('store: a mark made before the first baseline (nothing stored) does not skip the baseline', async () => {
    const w = fakeStorage();
    let open;
    w.gate = new Promise((r) => { open = r; });
    const S = storeWith(w);
    const st = S.getReadStore('u1');
    st.subscribe(() => {});
    st.markRead(['new1'], NOW); // while loading
    open();
    await flush();
    await flush();
    assert.equal(st.getSnapshot().loaded, true);
    assert.equal(st.getSnapshot().state, null, 'still waiting for the baseline');
    st.markRead(['new2'], NOW); // loaded, feed not here yet
    assert.equal(st.getSnapshot().state, null);
    assert.equal(st.ensureBaseline(I.mergeInbox(feed, []), NOW), true);
    const merged = I.mergeInbox(feed, []);
    assert.equal(I.countUnread(merged, st.getSnapshot().state), 0, 'old items baselined, early marks kept');
    await flush();
    assert.deepEqual(Object.keys(JSON.parse(w.store.get('notif_inbox_v1:u1')).read).sort(), ['new1', 'new2', 'old1', 'old2']);
  });
  await t('store: storage failures are harmless (memory only)', async () => {
    const w = fakeStorage();
    w.fail = true;
    const S = storeWith(w);
    const st = S.getReadStore('u1');
    st.subscribe(() => {});
    await flush();
    assert.equal(st.getSnapshot().loaded, true);
    assert.equal(st.ensureBaseline([], NOW), true);
    st.markAllRead(I.mergeInbox(feed, []), NOW);
    await flush();
    assert.equal(I.countUnread(I.mergeInbox(feed, []), st.getSnapshot().state), 0);
  });

  // ── read-state sync with the server (fake transport) ──
  const syncRig = ({ user = 'u1', supported = true, server = null, failGet = false } = {}) => {
    const w = fakeStorage();
    const S = storeWith(w);
    const rig = {
      w, S, gets: 0, puts: [], user, supported, server, failGet, failPut: false, putSupported: true, getGate: null,
    };
    S.setReadSyncTransport({
      currentUserId: () => rig.user,
      get: async () => {
        rig.gets += 1;
        if (rig.getGate) await rig.getGate;
        if (rig.failGet) throw new Error('Network Error');
        if (!rig.supported) return { success: true, supported: false, userId: rig.user };
        return { success: true, supported: true, userId: rig.user, state: rig.server };
      },
      put: async (body) => {
        rig.puts.push(JSON.parse(JSON.stringify(body)));
        if (rig.failPut) throw new Error('Network Error');
        if (!rig.putSupported) return { success: true, supported: false, userId: rig.user };
        return { success: true, supported: true, userId: rig.user, count: body.readIds.length };
      },
    });
    return rig;
  };
  const settle = async () => { for (let i = 0; i < 6; i++) await flush(); };
  const nowMs = Date.now();
  const sItems = [
    srv('r:new', nowMs - HOUR), srv('r:mid', nowMs - 30 * HOUR), srv('r:old', nowMs - 3 * DAY), srv('r:older', nowMs - 9 * DAY),
  ];
  const sMerged = () => I.mergeInbox(sItems, [{ id: 'scan:q1', title: 'scan', at: iso(nowMs - 5 * DAY) }]);

  await t('sync: adopting a server state with no lastSeenAt is never noisier than the 48 h baseline', async () => {
    const rig = syncRig({ server: { readIds: ['r:mid'], lastSeenAt: null } });
    const st = rig.S.getReadStore('u1');
    st.subscribe(() => {});
    await settle();
    st.coverSeen(sMerged(), nowMs);
    assert.deepEqual(Object.keys(st.getSnapshot().state.read).sort(), ['r:mid', 'r:old', 'r:older']);
    assert.equal(I.countUnread(sMerged(), st.getSnapshot().state), 2, 'r:new and the scan item');
  });
  await t('sync: no local state → the server state is adopted instead of the 48 h baseline; lastSeenAt covers older server items only', async () => {
    const rig = syncRig({ server: { readIds: ['r:new'], lastSeenAt: iso(nowMs - 2 * DAY), updatedAt: iso(nowMs) } });
    const st = rig.S.getReadStore('u1');
    st.subscribe(() => {});
    assert.equal(st.ensureBaseline(sMerged(), nowMs), false, 'not before the pull settled');
    await settle();
    const snap = st.getSnapshot();
    assert.equal(snap.synced, true);
    assert.ok(snap.state, 'adopted');
    assert.equal(st.ensureBaseline(sMerged(), nowMs), false, 'no baseline after adopting');
    assert.equal(st.coverSeen(sMerged(), nowMs), true);
    const read = st.getSnapshot().state.read;
    assert.deepEqual(Object.keys(read).sort(), ['r:new', 'r:old', 'r:older'], 'r:mid is newer than lastSeenAt; scan:* never covered');
    assert.equal(st.coverSeen(sMerged(), nowMs), false, 'idempotent');
    assert.equal(I.countUnread(sMerged(), st.getSnapshot().state), 2);
    assert.ok(st.getSnapshot().lastSeenAt >= nowMs - 2 * DAY, 'the server\'s, or the baseline cutoff');
    // Nothing new for the server except what coverSeen marked: pushed as ids, never scan:*.
    await st.flush();
    const sent = rig.puts.flatMap((b) => b.readIds);
    assert.ok(sent.every((id) => !id.startsWith('scan:')));
    assert.ok(!sent.includes('r:new'), 'the server already has it');
  });

  await t('sync: nothing on the server → baseline after the pull, then everything goes up once (ids + lastSeenAt, with the user id)', async () => {
    const rig = syncRig({ server: null });
    const st = rig.S.getReadStore('u1');
    st.subscribe(() => {});
    await settle();
    assert.equal(st.getSnapshot().state, null);
    assert.equal(st.ensureBaseline(sMerged(), nowMs), true);
    assert.equal(st.getSnapshot().lastSeenAt, nowMs - 48 * HOUR);
    assert.equal(st.syncStatus().pending, true, 'debounced, not sent yet');
    assert.equal(rig.puts.length, 0);
    await st.flush();
    assert.equal(rig.puts.length, 1);
    assert.equal(rig.puts[0].userId, 'u1');
    assert.deepEqual([...rig.puts[0].readIds].sort(), ['r:old', 'r:older']);
    assert.equal(rig.puts[0].lastSeenAt, iso(nowMs - 48 * HOUR));
    await st.flush();
    assert.equal(rig.puts.length, 1, 'nothing pending → no request');
    // Only the delta afterwards.
    st.markRead(['r:new'], nowMs);
    await st.flush();
    assert.deepEqual(rig.puts[1], { userId: 'u1', readIds: ['r:new'] });
  });

  await t('sync: local + server merge (union, local marks kept); server-only ids never evict local marks from the 500 cap', async () => {
    const rig = syncRig({ server: null });
    const local = {};
    for (let i = 0; i < 300; i++) local[`l:${i}`] = nowMs - i * 60000;
    rig.w.store.set('notif_inbox_v1:u1', JSON.stringify({ v: 1, baselineAt: 1, read: local }));
    rig.server = { readIds: Array.from({ length: 500 }, (_, i) => `s:${i}`).concat([]), lastSeenAt: null };
    rig.server.readIds[0] = 'l:0'; // one shared id
    const st = rig.S.getReadStore('u1');
    st.subscribe(() => {});
    await settle();
    const read = st.getSnapshot().state.read;
    assert.equal(Object.keys(read).length, 500);
    for (let i = 0; i < 300; i++) assert.ok(read[`l:${i}`], `local l:${i} kept`);
    assert.equal(st.syncStatus().status, 'ready');
    await st.flush();
    // The 299 local-only ids go up (newest first); shared / server ids don't.
    assert.equal(rig.puts.length, 1);
    assert.equal(rig.puts[0].readIds.length, 299);
    assert.equal(rig.puts[0].readIds[0], 'l:1');
    assert.ok(!rig.puts[0].readIds.includes('l:0'));
  });

  await t('sync: server-only ids never evict local marks older than the 30-day floor either', async () => {
    const rig = syncRig({ server: null });
    const local = {};
    // 450 marks stamped 40 days ago (below the floor the server-only ids get).
    for (let i = 0; i < 450; i++) local[`o:${i}`] = nowMs - 40 * DAY - i * 1000;
    rig.w.store.set('notif_inbox_v1:u1', JSON.stringify({ v: 1, baselineAt: 1, read: local }));
    rig.server = { readIds: Array.from({ length: 500 }, (_, i) => `s:${i}`), lastSeenAt: null };
    const st = rig.S.getReadStore('u1');
    st.subscribe(() => {});
    await settle();
    const read = st.getSnapshot().state.read;
    assert.equal(Object.keys(read).length, 500);
    for (let i = 0; i < 450; i++) assert.ok(read[`o:${i}`], `local o:${i} kept`);
    assert.ok(read['s:0'] && read['s:49'] && !read['s:50'], 'server ids fill the free room, newest first');
  });

  await t('sync: an id the server would refuse (> 200 chars) stays local and does not block the push', async () => {
    const rig = syncRig({ server: { readIds: [], lastSeenAt: null } });
    const st = rig.S.getReadStore('u1');
    st.subscribe(() => {});
    await settle();
    st.ensureBaseline(sMerged(), nowMs);
    await st.flush();
    const before = rig.puts.length;
    const long = `vaccine_due:p1:other:${'x'.repeat(250)}:7d:2026-01-01`;
    st.markRead([long, 'r:new'], nowMs);
    await st.flush();
    assert.equal(rig.puts.length, before + 1);
    assert.deepEqual(rig.puts[before].readIds, ['r:new']);
    assert.ok(st.getSnapshot().state.read[long], 'still read on this phone');
  });

  await t('sync: marks within the debounce window go up as one request', async () => {
    const rig = syncRig({ server: { readIds: [], lastSeenAt: null } });
    const st = rig.S.getReadStore('u1');
    st.subscribe(() => {});
    await settle();
    st.ensureBaseline(sMerged(), nowMs);
    await st.flush();
    const before = rig.puts.length;
    st.markRead(['r:new'], nowMs);
    st.markRead(['r:mid'], nowMs);
    await new Promise((r) => setTimeout(r, 1700));
    await settle();
    assert.equal(rig.puts.length, before + 1);
    assert.deepEqual([...rig.puts[before].readIds].sort(), ['r:mid', 'r:new']);
  });

  await t('sync: server unsupported (not migrated) → local only, no pushes; baseline still applied', async () => {
    const rig = syncRig({ supported: false });
    const st = rig.S.getReadStore('u1');
    st.subscribe(() => {});
    await settle();
    assert.equal(st.getSnapshot().synced, true);
    assert.equal(st.ensureBaseline(sMerged(), nowMs), true);
    st.markAllRead(sMerged(), nowMs);
    await st.flush();
    assert.equal(rig.puts.length, 0);
    assert.equal(st.syncStatus().status, 'unsupported');
    assert.equal(I.countUnread(sMerged(), st.getSnapshot().state), 0);
    // Re-checked later (after the migration): a forced pull finds it and pushes everything.
    rig.supported = true;
    rig.server = null;
    await st.sync({ force: true });
    await st.flush();
    assert.equal(rig.puts.length, 1);
    assert.equal(rig.puts[0].readIds.length, 4);
  });

  await t('sync: offline → local stays the truth; the push is retried and the baseline is not held back', async () => {
    const rig = syncRig({ failGet: true });
    const st = rig.S.getReadStore('u1');
    st.subscribe(() => {});
    await settle();
    assert.equal(st.getSnapshot().synced, true, 'a failed pull settles');
    assert.equal(st.ensureBaseline(sMerged(), nowMs), true);
    rig.failPut = true;
    await st.flush();
    assert.equal(rig.puts.length, 1);
    st.markRead(['r:new'], nowMs);
    rig.failPut = false;
    await st.flush();
    assert.equal(rig.puts.length, 2);
    assert.deepEqual([...rig.puts[1].readIds].sort(), ['r:new', 'r:old', 'r:older'], 'the failed ids go with the retry');
    assert.equal(st.getSnapshot().state.read['r:new'] > 0, true);
  });

  await t('sync: a slow pull holds the first baseline back at most a few seconds', async () => {
    const rig = syncRig();
    let open;
    rig.getGate = new Promise((r) => { open = r; });
    const S2 = rig.S;
    const st = S2.getReadStore('u1');
    st.subscribe(() => {});
    await settle();
    assert.equal(st.getSnapshot().synced, false);
    assert.ok(S2.SYNC_SETTLE_MS <= 5000);
    open();
    await settle();
    assert.equal(st.getSnapshot().synced, true);
  });

  await t('sync: per user: another signed-in user blocks requests; a reply for someone else is ignored; PUT carries the user id', async () => {
    const rig = syncRig({ user: 'u2', server: { readIds: ['x:1'], lastSeenAt: null } });
    const st1 = rig.S.getReadStore('u1');
    st1.subscribe(() => {});
    await settle();
    assert.equal(rig.gets, 0, 'u1 is not signed in: no pull');
    assert.equal(st1.getSnapshot().synced, true);
    st1.ensureBaseline(sMerged(), nowMs);
    await st1.flush();
    assert.equal(rig.puts.length, 0, 'no push for a user who is not signed in');
    assert.equal(rig.S.flushReadSync() instanceof Promise, true);

    // u2 signs in: their store syncs, u1's marks never go to u2.
    const st2 = rig.S.getReadStore('u2');
    st2.subscribe(() => {});
    await settle();
    assert.equal(rig.gets, 1);
    assert.deepEqual(Object.keys(st2.getSnapshot().state.read), ['x:1']);
    st2.markRead(['y:1'], nowMs);
    await rig.S.flushReadSync();
    assert.equal(rig.puts.length, 1);
    assert.equal(rig.puts[0].userId, 'u2');
    assert.deepEqual(rig.puts[0].readIds, ['y:1']);

    // Account switch while a pull is in flight: the reply is dropped.
    const rig3 = syncRig({ user: 'u3', server: { readIds: ['z:1'], lastSeenAt: null } });
    let open;
    rig3.getGate = new Promise((r) => { open = r; });
    const st3 = rig3.S.getReadStore('u3');
    st3.subscribe(() => {});
    await settle();
    rig3.user = 'u4';
    open();
    await settle();
    assert.equal(st3.getSnapshot().state, null, 'nothing adopted from a reply that arrived after the switch');
  });

  await t('sync: a PUT answered "unsupported" stops further pushes; markAllRead lastSeenAt ignores device items and is persisted', async () => {
    const rig = syncRig({ server: null });
    const st = rig.S.getReadStore('u1');
    st.subscribe(() => {});
    await settle();
    st.ensureBaseline(sMerged(), nowMs);
    st.markAllRead(sMerged(), nowMs);
    assert.equal(st.getSnapshot().lastSeenAt, nowMs - HOUR, 'newest server item, not the newer scan item');
    rig.putSupported = false;
    await st.flush();
    st.markRead(['other:1'], nowMs);
    await st.flush();
    assert.equal(rig.puts.length, 1);
    assert.equal(st.syncStatus().status, 'unsupported');
    await settle();
    const saved = JSON.parse(rig.w.store.get('notif_inbox_v1:u1'));
    assert.equal(saved.lastSeenAt, nowMs - HOUR);
    // A fresh module (app restart) restores it.
    const S2 = storeWith(rig.w);
    const again = S2.getReadStore('u1');
    again.subscribe(() => {});
    await settle();
    assert.equal(again.getSnapshot().lastSeenAt, nowMs - HOUR);
    assert.ok(again.getSnapshot().state.read['other:1']);
  });

  await t('sync: resumeReadSync pulls the signed-in user (throttled), and picks up marks from another device', async () => {
    const rig = syncRig({ server: { readIds: [], lastSeenAt: null } });
    const st = rig.S.getReadStore('u1');
    st.subscribe(() => {});
    await settle();
    st.ensureBaseline(sMerged(), nowMs);
    assert.equal(rig.gets, 1);
    await rig.S.resumeReadSync();
    assert.equal(rig.gets, 1, 'throttled');
    rig.server = { readIds: ['r:new'], lastSeenAt: null };
    await st.sync({ force: true });
    assert.equal(rig.gets, 2);
    assert.ok(st.getSnapshot().state.read['r:new'], 'marked on another device');
    st.coverSeen(sMerged(), nowMs); // (the hook runs this on every change)
    assert.equal(I.countUnread(sMerged(), st.getSnapshot().state), 2, 'r:mid and the scan item stay unread');
  });

  return s;
};
