// Host tests for the notification follow-ups (tap-to-open targets incl. migrated
// entries, tap de-duplication / deferred routing, honest donation result,
// throttled foreground resync, notifications-off decision, logout dismiss).
// Loads the REAL project files with stubbed RN / AsyncStorage / supabase / api /
// expo-notifications (same approach as ./rearm.test.mjs).
// Run: TZ=Asia/Karachi node test-notifications/followups.test.mjs  (or: node test-notifications/run.mjs)
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const FRONT = process.env.UTILS_DIR || fileURLToPath(new URL("../src/utils/", import.meta.url));

const asyncStore = new Map();
const apiCalls = { appts: 0, vacc: 0 };
let apiDelayMs = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
globalThis.__stubs = {
  "react-native": { Platform: { OS: "android" } },
  "@react-native-async-storage/async-storage": {
    default: {
      getItem: async (k) => (asyncStore.has(k) ? asyncStore.get(k) : null),
      setItem: async (k, v) => void asyncStore.set(k, v),
    },
  },
  supabase: { supabase: { auth: { getSession: async () => ({ data: { session: globalThis.__session } }) } } },
  api: {
    vaccinationApi: {
      getUpcoming: async () => {
        apiCalls.vacc++;
        if (apiDelayMs) await sleep(apiDelayMs);
        if (globalThis.__offline) throw new Error("offline");
        return { data: { vaccinations: globalThis.__vacc || [] } };
      },
    },
    appointmentApi: {
      getAll: async () => {
        apiCalls.appts++;
        if (apiDelayMs) await sleep(apiDelayMs);
        if (globalThis.__offline) throw new Error("offline");
        return { data: { appointments: globalThis.__appts || [] } };
      },
    },
  },
  donationFormat: { formatRs: (n) => `Rs ${n}` },
};

const nativeStore = new Map(); // identifier -> request
const alarms = new Map();
const delivered = [];
let seq = 0;
let failNextSchedules = 0;
let scheduleReturnsEmpty = false;
let dismissAllCalls = 0;
let presentMode = "all"; // "all" | "dropAll" | "dropFirst" | "throws"
const presented = new Set();
let clearLastCalls = 0;
let lastResponse = null;
const responseListeners = new Set();
const perm = { granted: true, canAskAgain: true, status: "granted" };
const channels = new Map();
const NOTIF = {
  SchedulableTriggerInputTypes: { DATE: "date" },
  AndroidImportance: { NONE: 2, HIGH: 6 },
  setNotificationHandler: () => {},
  setNotificationChannelAsync: async (id, c) => void channels.set(id, { importance: 6, ...c, ...(channels.get(id)?.userBlocked ? { importance: 2, userBlocked: true } : {}) }),
  getNotificationChannelAsync: async (id) => channels.get(id) || null,
  getPermissionsAsync: async () => ({ ...perm }),
  requestPermissionsAsync: async () => ({ ...perm }),
  scheduleNotificationAsync: async (req) => {
    if (failNextSchedules > 0) { failNextSchedules--; throw new Error("native failure"); }
    const t = req.trigger;
    const id = req.identifier || `rnd-${++seq}`;
    if (t && t.type === "date") {
      if (t.date.getTime() < Date.now()) return id;
      nativeStore.set(id, req);
      alarms.set(id, t.date.getTime());
      return id;
    }
    delivered.push(req);
    if (presentMode === "all" || (presentMode === "dropFirst" && globalThis.__dropped)) presented.add(id);
    else if (presentMode === "dropFirst") globalThis.__dropped = true;
    return scheduleReturnsEmpty ? "" : id;
  },
  cancelScheduledNotificationAsync: async (id) => { nativeStore.delete(id); alarms.delete(id); },
  dismissAllNotificationsAsync: async () => { dismissAllCalls++; },
  getPresentedNotificationsAsync: async () => { if (presentMode === "throws") throw new Error("x"); return [...presented].map((identifier) => ({ request: { identifier } })); },
  addNotificationResponseReceivedListener: (fn) => { responseListeners.add(fn); return { remove: () => responseListeners.delete(fn) }; },
  getLastNotificationResponse: () => lastResponse,
  clearLastNotificationResponse: () => { clearLastCalls++; lastResponse = null; },
};
globalThis.require = (name) => {
  if (name !== "expo-notifications") throw new Error("unexpected require " + name);
  return NOTIF;
};

registerHooks({
  resolve(spec, ctx, next) {
    const map = {
      "react-native": "react-native",
      "@react-native-async-storage/async-storage": "@react-native-async-storage/async-storage",
      "../config/supabase": "supabase",
      "../api/index": "api",
      "./donationFormat": "donationFormat",
    };
    if (map[spec]) return { url: `stub:${map[spec]}`, shortCircuit: true };
    if (spec.startsWith("./")) return { url: pathToFileURL(FRONT + spec.slice(2) + (spec.endsWith(".js") ? "" : ".js")).href, shortCircuit: true, format: "module" };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url.startsWith("stub:")) {
      const name = url.slice(5);
      const keys = Object.keys(globalThis.__stubs[name]).filter((k) => k !== "default");
      const src = `const s = globalThis.__stubs[${JSON.stringify(name)}];\n` +
        keys.map((k) => `export const ${k} = s.${k};`).join("\n") +
        ("default" in globalThis.__stubs[name] ? "\nexport default s.default;" : "");
      return { format: "module", source: src, shortCircuit: true };
    }
    if (url.startsWith("file:")) return { ...next(url, { ...ctx, format: "module" }), format: "module" };
    return next(url, ctx);
  },
});

const imp = (f) => import(pathToFileURL(FRONT + f).href);
const appt = await imp("appointmentReminders.js");
const vacc = await imp("vaccineReminders.js");
const don = await imp("donationNotifications.js");
const L = await imp("notificationLogic.js");
const { notificationRouter } = await imp("notificationRouter.js");
const { resyncReminders, RESYNC_INTERVAL_MS } = await imp("reminderResync.js");

const U1 = "user-1", U2 = "user-2";
const login = (uid, tok) => (globalThis.__session = { user: { id: uid }, access_token: tok });
const H = 3600e3, D = 24 * H;
const iso = (ms) => new Date(ms).toISOString();
const ymd = (o) => { const d = new Date(Date.now() + o * D); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const reset = () => { asyncStore.clear(); nativeStore.clear(); alarms.clear(); delivered.length = 0; };
const response = (identifier, data, date = 1000, actionIdentifier = L.DEFAULT_ACTION_IDENTIFIER) => ({
  actionIdentifier,
  notification: { date, request: { identifier, content: { title: "t", body: "b", data } } },
});

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ── 1. data targets on scheduled reminders ──────────────────────────────
test("targets: fresh appointment + vaccine reminders carry type/id/uid and open the right route", async () => {
  reset(); login(U1, "t1");
  const a = { id: "a1", owner_id: U1, status: "confirmed", appointment_date: iso(Date.now() + 3 * D), pets: { name: "Rex" } };
  const v = { id: "p1:rabies", pet_id: "p1", pet_name: "Rex", vaccine_name: "Rabies", vaccine_key: "rabies", next_due_date: ymd(10) };
  await appt.syncAppointmentReminders([a], U1);
  await vacc.syncVaccineReminders([v], U1);
  assert.deepEqual(nativeStore.get("appt_a1_24h").content.data, { type: "appointment", appointmentId: "a1", uid: U1 });
  assert.deepEqual(nativeStore.get("appt_a1_1h").content.data, { type: "appointment", appointmentId: "a1", uid: U1 });
  assert.deepEqual(nativeStore.get("vacc_p1:rabies_7d").content.data, { type: "vaccination", petId: "p1", vaccineKey: "rabies", uid: U1 });
  const r1 = L.routeForTarget(L.targetFromResponse(response("appt_a1_1h", nativeStore.get("appt_a1_1h").content.data)), "user");
  assert.deepEqual(r1, { name: "Main", params: { screen: "HomeTab", params: { screen: "AppointmentDetail", params: { appointmentId: "a1" }, initial: false } } });
  const r2 = L.routeForTarget(L.targetFromResponse(response("vacc_p1:rabies_due", nativeStore.get("vacc_p1:rabies_due").content.data)), "user");
  assert.deepEqual(r2, { name: "Main", params: { screen: "HomeTab", params: { screen: "Vaccination", params: { petId: "p1", vaccineKey: "rabies" }, initial: false } } });
  // stored (AsyncStorage) content is unchanged; the target is added when arming
  const stored = JSON.parse(asyncStore.get("appointment_reminders_v1")).map.a1.reminders[0];
  assert.equal(stored.id, "appt_a1_24h");
});

test("targets: migrated store entries whose content has NO data get a target when re-armed (sync + offline rearm)", async () => {
  reset(); login(U1, "t2");
  const a = { id: "a2", owner_id: U1, status: "pending", appointment_date: iso(Date.now() + 3 * D) };
  const start = new Date(a.appointment_date).getTime();
  asyncStore.set("appointment_reminders_v1", JSON.stringify({ userId: U1, map: { a2: { at: a.appointment_date, reminders: [
    { id: "appt_a2_24h", fireAt: start - D, content: { title: "old", body: "old body" } },
    { id: "appt_a2_1h", fireAt: start - H, content: { title: "old", body: "old body" } },
  ] } } }));
  asyncStore.set("vaccine_reminders_v1", JSON.stringify({ userId: U1, map: { "p9:dhpp": { at: ymd(20), reminders: [
    { id: "vacc_p9:dhpp_7d", fireAt: Date.now() + 13 * D, content: { title: "old v", body: "b" } },
  ] } } }));
  // offline cold start: rearm path
  globalThis.__offline = true;
  await appt.refreshAppointmentReminders(U1);
  await vacc.refreshVaccineReminders(U1);
  globalThis.__offline = false;
  assert.deepEqual(nativeStore.get("appt_a2_24h").content, { title: "old", body: "old body", data: { type: "appointment", appointmentId: "a2", uid: U1 } });
  assert.deepEqual(nativeStore.get("vacc_p9:dhpp_7d").content.data, { type: "vaccination", petId: "p9", vaccineKey: "dhpp", uid: U1 });
  // online sync with the same appointment: entry kept, re-armed with target
  nativeStore.clear(); alarms.clear();
  await appt.syncAppointmentReminders([a], U1);
  assert.equal(nativeStore.get("appt_a2_1h").content.title, "old"); // kept, not rebuilt
  assert.deepEqual(nativeStore.get("appt_a2_1h").content.data, { type: "appointment", appointmentId: "a2", uid: U1 });
});

test("targets: legacy v1 {ids} entries are rebuilt with data; old delivered content without data still routes", async () => {
  reset(); login(U1, "t3");
  const a = { id: "a3", owner_id: U1, status: "pending", appointment_date: iso(Date.now() + 2 * D) };
  asyncStore.set("appointment_reminders_v1", JSON.stringify({ userId: U1, map: { a3: { at: a.appointment_date, ids: ["old-x"] } } }));
  await appt.syncAppointmentReminders([a], U1);
  assert.equal(nativeStore.get("appt_a3_24h").content.data.appointmentId, "a3");
  // tap on a notification whose content had no data at all
  assert.deepEqual(L.targetFromResponse(response("appt_a3_1h", undefined)), { type: "appointment", appointmentId: "a3", userId: null });
  assert.deepEqual(L.targetFromResponse(response("vacc_p1:other:Lepto_overdue", null)), { type: "vaccination", petId: "p1", userId: null });
  // random-id legacy notification with only {type}: opens the list screen
  const t = L.targetFromResponse(response("6c1f-random", { type: "appointment" }));
  assert.deepEqual(L.routeForTarget(t, "user").params.params.screen, "Appointments");
  assert.deepEqual(L.routeForTarget(L.targetFromResponse(response("rnd", { type: "vaccination" })), "user").params.params, { screen: "Vaccination", params: undefined, initial: false });
  assert.equal(L.targetFromResponse(response("someone-elses", { foo: 1 })), null);
  assert.equal(L.targetFromResponse(response("appt_a3_1h", {}, 1, "some.custom.action")), null);
  assert.equal(L.withNavTarget(null, "x", null).data && Object.keys(L.withNavTarget(null, "x", null).data).length, 0);
});

test("routes: per role (donation tab only for user/admin/ngo; vet via HomeTab; unknown role -> none)", async () => {
  const d = { type: "donation", donationId: "d1", userId: null };
  assert.equal(L.routeForTarget(d, "user").params.screen, "DonateTab");
  assert.equal(L.routeForTarget(d, "ngo").params.screen, "DonateTab");
  assert.equal(L.routeForTarget(d, "vet").params.screen, "HomeTab");
  assert.deepEqual(L.routeForTarget(d, "admin").params.params, { screen: "DonationReceipt", params: { donationId: "d1" }, initial: false });
  assert.equal(L.routeForTarget({ type: "donation", donationId: null }, "user").params.params.screen, "MyDonations");
  assert.equal(L.routeForTarget(d, undefined), null);
  assert.equal(L.routeForTarget(d, "hacker"), null);
  assert.equal(L.routeForTarget({ type: "nope" }, "user"), null);
});

// ── 2. tap routing / dedupe ──────────────────────────────────────────────
function makeRouter(opts = {}) {
  const fake = {
    listeners: new Set(), last: null, cleared: 0,
    addNotificationResponseReceivedListener(fn) { this.listeners.add(fn); return { remove: () => this.listeners.delete(fn) }; },
    getLastNotificationResponse() { return this.last; },
    clearLastNotificationResponse() { this.cleared++; this.last = null; },
    tap(r) { this.last = r; for (const fn of [...this.listeners]) fn(r); },
  };
  let t = 0;
  const router = L.createNotificationRouter({ notifications: fake, now: () => t, ...opts });
  const navs = [];
  let ready = true;
  const ctx = (userId, role = "user") => router.setContext({ userId, role, isReady: () => ready, navigate: (n, p) => navs.push([n, p]) });
  return { fake, router, navs, ctx, setReady: (v) => (ready = v), tick: (ms) => (t += ms) };
}

test("router: warm tap navigates once even when listener + getLast + remount all see it", async () => {
  const { fake, router, navs, ctx } = makeRouter();
  ctx(U1);
  router.start();
  router.start(); // idempotent
  assert.equal(fake.listeners.size, 1);
  const r = response("appt_a1_1h", { type: "appointment", appointmentId: "a1", uid: U1 }, 5000);
  fake.tap(r);
  fake.tap(r); // duplicate event
  router.accept(r); // e.g. useLastNotificationResponse-style re-read
  // remount (ErrorBoundary "Try again"): stop + start re-reads the last response
  fake.last = r; router.stop(); router.start();
  assert.equal(navs.length, 1);
  assert.equal(navs[0][1].params.screen, "AppointmentDetail");
  assert.ok(fake.cleared >= 1, "last response cleared after handling");
  // a later delivery of the same identifier (new date) is a new tap
  fake.tap(response("appt_a1_1h", { type: "appointment", appointmentId: "a1" }, 9000));
  assert.equal(navs.length, 2);
});

test("review: a tap for the screen already showing (same id) does not re-navigate / wipe its params", async () => {
  const { fake, router, navs } = makeRouter();
  let current = { name: "DonationReceipt", params: { donationId: "d1", justPaid: true, receipt: {} } };
  router.setContext({ userId: U1, role: "user", isReady: () => true, navigate: (n, p) => navs.push([n, p]), getCurrentRoute: () => current });
  router.start();
  fake.tap(response("rnd-1", { type: "donation", donationId: "d1", uid: U1 }, 100));
  assert.equal(navs.length, 0, "same receipt: no navigate");
  assert.equal(router.hasPending(), false);
  fake.tap(response("rnd-2", { type: "donation", donationId: "d2", uid: U1 }, 200));
  assert.equal(navs.length, 1, "other receipt: navigates");
  current = { name: "Appointments", params: undefined };
  fake.tap(response("appt_x_1h", {}, 300)); // id-derived appointment target with id -> detail
  assert.equal(navs.length, 2);
  // getCurrentRoute throwing never blocks navigation
  router.setContext({ getCurrentRoute: () => { throw new Error("x"); } });
  fake.tap(response("appt_y_1h", {}, 400));
  assert.equal(navs.length, 3);
  // list targets (no id) always navigate
  assert.equal(L.isShowingRoute({ name: "Appointments" }, L.routeForTarget({ type: "appointment" }, "user")), false);
  assert.equal(L.isShowingRoute({ name: "Vaccination", params: { petId: "p1" } }, L.routeForTarget({ type: "vaccination", petId: "p1" }, "user")), true);
  assert.equal(L.isShowingRoute({ name: "Vaccination", params: { petId: "p2" } }, L.routeForTarget({ type: "vaccination", petId: "p1" }, "user")), false);
  assert.equal(L.isShowingRoute(null, L.routeForTarget({ type: "vaccination", petId: "p1" }, "user")), false);
});

test("router: cold start before navigator ready -> navigates once when ready (onReady/onStateChange flush)", async () => {
  const { fake, router, navs, ctx, setReady } = makeRouter();
  fake.last = response("vacc_p1:rabies_due", { type: "vaccination", petId: "p1" }, 7);
  setReady(false);
  router.start(); // AppNavigator mounts while auth is loading
  assert.equal(navs.length, 0);
  assert.ok(router.hasPending());
  ctx(U1); // signed in, but Main not focused yet
  assert.equal(navs.length, 0);
  setReady(true);
  assert.equal(router.flush(), true);
  assert.equal(router.flush(), false);
  assert.equal(navs.length, 1);
  assert.deepEqual(navs[0][1].params, { screen: "Vaccination", params: { petId: "p1" }, initial: false });
});

test("router: tap while signed out waits for sign-in; other account / expired / signed-out-again are dropped", async () => {
  // waits for sign-in
  let h = makeRouter(); h.router.start(); h.ctx(null);
  h.fake.tap(response("appt_a5_24h", { type: "appointment", appointmentId: "a5", uid: U1 }, 1));
  assert.equal(h.navs.length, 0);
  h.tick(60e3); h.ctx(U1);
  assert.equal(h.navs.length, 1);
  // another account signs in -> dropped (not navigated, not kept)
  h = makeRouter(); h.router.start(); h.ctx(null);
  h.fake.tap(response("appt_a5_24h", { type: "appointment", appointmentId: "a5", uid: U1 }, 2));
  h.ctx(U2);
  assert.equal(h.navs.length, 0); assert.equal(h.router.hasPending(), false);
  // expired (> 10 min)
  h = makeRouter(); h.router.start(); h.ctx(null);
  h.fake.tap(response("vacc_p1:x_due", { type: "vaccination", petId: "p1" }, 3));
  h.tick(11 * 60e3); h.ctx(U1);
  assert.equal(h.navs.length, 0);
  // signed in but navigator not ready, then signed out -> forgotten
  h = makeRouter(); h.router.start(); h.setReady(false); h.ctx(U1);
  h.fake.tap(response("vacc_p1:x_due", { type: "vaccination", petId: "p1" }, 4));
  h.ctx(null); h.setReady(true); h.ctx(U2);
  assert.equal(h.navs.length, 0);
  // role without a route -> dropped
  h = makeRouter(); h.router.start(); h.ctx(U1, "weird");
  h.fake.tap(response("vacc_p1:x_due", { type: "vaccination", petId: "p1" }, 5));
  assert.equal(h.navs.length, 0); assert.equal(h.router.hasPending(), false);
});

test("router: navigate throwing / isReady throwing never escapes", async () => {
  const h = makeRouter(); h.router.start();
  h.router.setContext({ userId: U1, role: "user", isReady: () => { throw new Error("x"); }, navigate: () => {} });
  h.fake.tap(response("appt_z_1h", { type: "appointment", appointmentId: "z" }, 1));
  assert.ok(h.router.hasPending());
  h.router.setContext({ isReady: () => true, navigate: () => { throw new Error("nav"); } });
  assert.equal(h.router.hasPending(), false);
});

test("router (real module + expo stub): last response picked up at start, listener wired, cleared", async () => {
  lastResponse = response("donation-uuid", { type: "donation", donationId: "d9", uid: U1 }, 42);
  const navs = [];
  notificationRouter.start();
  notificationRouter.setContext({ userId: U1, role: "user", isReady: () => true, navigate: (n, p) => navs.push(p) });
  assert.equal(navs.length, 1);
  assert.deepEqual(navs[0].params, { screen: "DonationReceipt", params: { donationId: "d9" }, initial: false });
  assert.equal(responseListeners.size, 1);
  assert.equal(clearLastCalls, 1);
  for (const fn of responseListeners) fn(response("appt_q_1h", { type: "appointment", appointmentId: "q" }, 43));
  assert.equal(navs.length, 2);
  notificationRouter.stop();
  assert.equal(responseListeners.size, 0);
});

// ── 3. donation result ──────────────────────────────────────────────────
test("donation: true only when posted; denied / blocked channel / native error / empty id -> false; never throws", async () => {
  reset(); login(U1, "t9");
  const rc = { amount: 500, campaign_title: "Shelter", receipt_number: "R-1", donation_id: "d1" };
  assert.equal(await don.notifyDonationReceived(rc, { userId: U1 }), true);
  assert.deepEqual(delivered.at(-1).content.data, { type: "donation", donationId: "d1", receiptNumber: "R-1", uid: U1 });
  assert.equal(delivered.at(-1).trigger.channelId, "donations");
  assert.equal(await don.notifyDonationReceived(rc, null), true); // opts null ok
  assert.equal(delivered.at(-1).content.data.uid, undefined);
  assert.equal(await don.notifyDonationReceived(null), false);
  failNextSchedules = 1;
  assert.equal(await don.notifyDonationReceived(rc), false);
  scheduleReturnsEmpty = true;
  assert.equal(await don.notifyDonationReceived(rc), false);
  scheduleReturnsEmpty = false;
  channels.set("donations", { importance: 2, userBlocked: true }); // user switched the channel off
  const n = delivered.length;
  assert.equal(await don.notifyDonationReceived(rc), false);
  assert.equal(delivered.length, n);
  channels.set("donations", { importance: 6 });
  Object.assign(perm, { granted: false, canAskAgain: false, status: "denied" });
  assert.equal(await don.notifyDonationReceived(rc), false);
  Object.assign(perm, { granted: true, canAskAgain: true, status: "granted" });
  // a tap on it opens the receipt
  const route = L.routeForTarget(L.targetFromResponse(response("rnd", delivered.at(-1).content.data)), "user");
  assert.equal(route.params.params.screen, "DonationReceipt");
});

// ── 4. throttled resync ─────────────────────────────────────────────────
test("throttle (factory): once per 5 min per user, never concurrent, force waits, errors swallowed", async () => {
  let t = 0, running = 0, maxRunning = 0, runs = [];
  const run = async (k) => { running++; maxRunning = Math.max(maxRunning, running); runs.push(k); await sleep(30); running--; if (k === "boom") throw new Error("x"); };
  const trig = L.createThrottledRunner(run, { intervalMs: 5 * 60e3, now: () => t });
  const p1 = trig("u1");
  const p2 = trig("u1"); // in flight -> skipped
  const p3 = trig("u1", { force: true }); // waits, then runs
  assert.equal(await p2, false);
  assert.equal(await p1, true);
  assert.equal(await p3, true);
  assert.equal(maxRunning, 1);
  assert.deepEqual(runs, ["u1", "u1"]);
  t += 60e3; assert.equal(await trig("u1"), false); // within 5 min
  t += 5 * 60e3; assert.equal(await trig("u1"), true);
  assert.equal(await trig("u2"), true); // other account: not throttled by u1
  assert.equal(await trig(null), false);
  assert.equal(await trig("boom"), true); // never rejects
  const many = await Promise.all([trig("u3", { force: true }), trig("u3", { force: true }), trig("u3")]);
  assert.deepEqual(many, [true, true, false]);
  assert.equal(maxRunning, 1);
});

test("throttle (real reminderResync): AppState bursts hit the API once; offline still re-arms", async () => {
  reset(); login(U1, "t10");
  assert.equal(RESYNC_INTERVAL_MS, 5 * 60 * 1000);
  globalThis.__appts = [{ id: "a7", owner_id: U1, status: "pending", appointment_date: iso(Date.now() + 2 * D) }];
  globalThis.__vacc = [];
  apiCalls.appts = 0; apiCalls.vacc = 0; apiDelayMs = 20;
  const first = resyncReminders(U1, { force: true }); // sign-in
  const results = await Promise.all([resyncReminders(U1), resyncReminders(U1), resyncReminders(U1)]);
  assert.deepEqual(results, [false, false, false]);
  assert.equal(await first, true);
  assert.equal(await resyncReminders(U1), false); // < 5 min later
  assert.equal(apiCalls.appts, 1); assert.equal(apiCalls.vacc, 1);
  assert.ok(nativeStore.has("appt_a7_24h"));
  assert.equal(nativeStore.get("appt_a7_24h").content.data.uid, U1);
  apiDelayMs = 0;
});

// ── 5. notifications-off decision ───────────────────────────────────────
test("blocked: never while undetermined (incl. Android 13 pre-prompt 'denied'+canAskAgain), yes when it can't ask", async () => {
  const B = L.isNotificationsBlocked;
  assert.equal(B({ granted: false, status: "undetermined", canAskAgain: true }), false);
  assert.equal(B({ granted: false, status: "undetermined", canAskAgain: false }), false);
  assert.equal(B({ granted: false, status: "denied", canAskAgain: true }, { platform: "android" }), false); // API 33 never asked / asked once
  assert.equal(B({ granted: false, status: "denied", canAskAgain: false }, { platform: "android" }), true);
  assert.equal(B({ granted: false, status: "denied", canAskAgain: true }, { platform: "ios" }), true);
  assert.equal(B({ granted: false, status: "denied", ios: { status: 3 } }, { platform: "ios" }), false); // provisional
  assert.equal(B({ granted: true, status: "granted", canAskAgain: true }), false);
  assert.equal(B({ granted: true, status: "granted" }, { platform: "android", channelImportance: 2 }), true); // channel off
  assert.equal(B({ granted: true, status: "granted" }, { platform: "android", channelImportance: 6 }), false);
  assert.equal(B(null), false);
  // review: Android 13+ "denied" counts once the user was asked / had granted before
  assert.equal(B({ granted: false, status: "denied", canAskAgain: true }, { platform: "android", askedBefore: true }), true);
  assert.equal(B({ granted: false, status: "denied", canAskAgain: true }, { platform: "android", askedBefore: false }), false);
  assert.equal(B({ granted: false, status: "undetermined", canAskAgain: true }, { platform: "android", askedBefore: true }), false);
  assert.equal(B({ granted: true, status: "granted" }, { platform: "android", askedBefore: true }), false);
});

test("review: ensureNotificationPermission records that the user was asked (only when it really prompts)", async () => {
  asyncStore.delete(L.PERMISSION_ASKED_KEY);
  const saved = { ...perm };
  Object.assign(perm, { granted: true, status: "granted", canAskAgain: true });
  assert.equal(await appt.ensureNotificationPermission(), true);
  assert.equal(asyncStore.has(L.PERMISSION_ASKED_KEY), false); // already granted: no prompt
  Object.assign(perm, { granted: false, status: "denied", canAskAgain: false });
  assert.equal(await appt.ensureNotificationPermission(), false);
  assert.equal(asyncStore.has(L.PERMISSION_ASKED_KEY), false); // can't ask: no prompt
  Object.assign(perm, { granted: false, status: "denied", canAskAgain: true });
  assert.equal(await appt.ensureNotificationPermission(), false);
  assert.equal(asyncStore.get(L.PERMISSION_ASKED_KEY), "1");
  Object.assign(perm, saved);
});

// ── 6. logout ───────────────────────────────────────────────────────────
test("logout: dismissDeliveredNotifications calls dismissAllNotificationsAsync; clear still cancels", async () => {
  reset(); login(U1, "t11");
  const a = { id: "a8", owner_id: U1, status: "pending", appointment_date: iso(Date.now() + 2 * D) };
  await appt.syncAppointmentReminders([a], U1);
  const before = dismissAllCalls;
  await appt.clearAppointmentReminders();
  await vacc.clearVaccineReminders();
  await appt.dismissDeliveredNotifications();
  assert.equal(dismissAllCalls, before + 1);
  assert.equal(nativeStore.size, 0);
  const orig = NOTIF.dismissAllNotificationsAsync;
  NOTIF.dismissAllNotificationsAsync = async () => { throw new Error("native"); };
  await appt.dismissDeliveredNotifications(); // must not throw
  NOTIF.dismissAllNotificationsAsync = orig;
});

let fail = 0;
test("donation: confirms the banner is really shown; retries once if the OS dropped it", async () => {
  reset(); login(U1, "t9");
  const rc = { amount: 500, campaign_title: "Shelter", receipt_number: "R-2", donation_id: "d2" };
  presentMode = "all";
  let n = delivered.length;
  assert.equal(await don.notifyDonationReceived(rc, { userId: U1 }), true);
  assert.equal(delivered.length, n + 1); // no retry when shown
  presentMode = "dropFirst"; globalThis.__dropped = false;
  n = delivered.length;
  let t0 = Date.now();
  assert.equal(await don.notifyDonationReceived(rc, { userId: U1 }), true);
  assert.equal(delivered.length, n + 2); // dropped once, retried once, shown
  assert.ok(Date.now() - t0 >= 3500, "waited for the 3 s handler timeout before retrying");
  presentMode = "dropAll";
  n = delivered.length;
  assert.equal(await don.notifyDonationReceived(rc, { userId: U1 }), false); // never shown -> honest false
  assert.equal(delivered.length, n + 2); // at most one retry
  presentMode = "throws";
  assert.equal(await don.notifyDonationReceived(rc, { userId: U1 }), true); // can't check -> trust the id
  presentMode = "all";
});

for (const [name, fn] of tests) {
  try {
    const out = await fn();
    console.log("PASS", name, out !== undefined ? "\n     " + JSON.stringify(out) : "");
  } catch (e) {
    fail++;
    console.log("FAIL", name, "\n     ", e.stack.split("\n").slice(0, 12).join("\n      "));
  }
}
console.log(`\n${tests.length - fail}/${tests.length} passed`);
process.exit(fail ? 1 : 0);
