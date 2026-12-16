// Host test for the fixed reminder utils. Loads the REAL files from the project
// with stubbed RN / AsyncStorage / supabase / api / expo-notifications.
// The expo stub models Android: a persistent request store (SharedPreferences)
// separate from AlarmManager alarms, so a Force stop can drop alarms only.
// Run: TZ=Asia/Karachi node test-notifications/rearm.test.mjs  (or: node test-notifications/run.mjs)
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const FRONT = process.env.UTILS_DIR || fileURLToPath(new URL("../src/utils/", import.meta.url));

const asyncStore = new Map();
// Every reminder API call (name, args); __rateLimited makes them answer 429 like the API layer.
const apiCalls = [];
const apiCall = (name, args) => {
  apiCalls.push([name, args]);
  if (globalThis.__rateLimited) {
    throw Object.assign(new Error("You're doing that a bit too quickly."), { status: 429, rateLimited: true, retryAfterMs: 30000 });
  }
};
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
    vaccinationApi: { getUpcoming: async (...args) => { apiCall("getUpcoming", args); if (globalThis.__offline) throw new Error("offline"); return { data: { vaccinations: globalThis.__vacc || [] } }; } },
    appointmentApi: { getAll: async (...args) => { apiCall("getAll", args); if (globalThis.__offline) throw new Error("offline"); return { data: { appointments: globalThis.__appts || [] } }; } },
  },
  donationFormat: { formatRs: (n) => `Rs ${n}` },
};

const nativeStore = new Map(); // identifier -> request (expo SharedPreferencesNotificationsStore)
const alarms = new Map(); // identifier -> fire ms (AlarmManager; PendingIntent keyed by identifier)
const delivered = [];
let seq = 0;
let scheduleCalls = 0;
let failNextSchedules = 0;
const perm = { granted: false, canAskAgain: true, dialogs: 0 };
const channels = new Map();
globalThis.require = (name) => {
  if (name !== "expo-notifications") throw new Error("unexpected require " + name);
  return {
    SchedulableTriggerInputTypes: { DATE: "date" },
    AndroidImportance: { HIGH: 4 },
    setNotificationHandler: () => {},
    setNotificationChannelAsync: async (id, c) => void channels.set(id, c),
    getPermissionsAsync: async () => ({ granted: perm.granted, canAskAgain: perm.canAskAgain }),
    // Models expo-modules-core PermissionsService: each call is a separate system dialog.
    requestPermissionsAsync: async () => {
      perm.dialogs++;
      await new Promise((r) => setTimeout(r, 20));
      if (perm.answer !== undefined) perm.granted = perm.answer;
      return { granted: perm.granted, canAskAgain: perm.canAskAgain };
    },
    scheduleNotificationAsync: async (req) => {
      scheduleCalls++;
      if (failNextSchedules > 0) { failNextSchedules--; throw new Error("native failure"); }
      const t = req.trigger;
      if (t !== null && !(typeof t === "object" && ("type" in t || "channelId" in t))) throw new TypeError("invalid trigger");
      const id = req.identifier || `rnd-${++seq}`;
      if (t && t.type === "date") {
        if (!(t.date instanceof Date) || Number.isNaN(t.date.getTime())) throw new Error("bad date");
        if (t.channelId && !channels.has(t.channelId)) throw new Error("channel missing " + t.channelId);
        if (t.date.getTime() < Date.now()) return id; // DateTrigger.nextTriggerDate() null -> removed
        nativeStore.set(id, req); // saveNotificationRequest overwrites same identifier
        alarms.set(id, t.date.getTime()); // same PendingIntent -> replaces alarm
        return id;
      }
      delivered.push(req); // channel-only / null trigger -> immediate
      return id;
    },
    cancelScheduledNotificationAsync: async (id) => { nativeStore.delete(id); alarms.delete(id); },
  };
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

const appt = await import(pathToFileURL(FRONT + "appointmentReminders.js").href);
const vacc = await import(pathToFileURL(FRONT + "vaccineReminders.js").href);
const don = await import(pathToFileURL(FRONT + "donationNotifications.js").href);
const resync = await import(pathToFileURL(FRONT + "reminderResync.js").href);

const U1 = "user-1", U2 = "user-2";
const login = (uid, tok) => (globalThis.__session = { user: { id: uid }, access_token: tok });
const H = 3600e3, D = 24 * H;
const iso = (ms) => new Date(ms).toISOString();
const ymd = (o) => { const d = new Date(Date.now() + o * D); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const armed = (t) => [...nativeStore.entries()].filter(([id, r]) => r.content.data.type === t && alarms.has(id));
const stored = (t) => [...nativeStore.values()].filter((r) => r.content.data.type === t);
const forceStop = () => alarms.clear(); // Android drops the package's alarms; expo's store survives
const reset = () => { asyncStore.clear(); nativeStore.clear(); alarms.clear(); delivered.length = 0; };

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test("permission: appointment + vaccine + donation in parallel -> ONE system dialog", async () => {
  login(U1, "t1");
  perm.answer = true;
  const a = { id: "a1", owner_id: U1, status: "confirmed", appointment_date: iso(Date.now() + 3 * D), pets: { name: "Rex" }, vet: { name: "Ali" } };
  const v = { id: "p1:rabies", pet_id: "p1", pet_name: "Rex", vaccine_name: "Rabies", vaccine_key: "rabies", next_due_date: ymd(10) };
  const [, , shown] = await Promise.all([
    appt.syncAppointmentReminders([a], U1),
    vacc.syncVaccineReminders([v], U1),
    don.notifyDonationReceived({ amount: 500, receipt_number: "R-1", donation_id: "d1" }),
  ]);
  assert.equal(perm.dialogs, 1);
  assert.equal(shown, true);
  assert.equal(delivered.length, 1);
  assert.equal(armed("appointment").length, 2);
  assert.equal(armed("vaccination").length, 2);
  return `dialogs=${perm.dialogs}`;
});

test("appointment: deterministic ids, idempotent, 24h/1h offsets", async () => {
  const a = { id: "a1", owner_id: U1, status: "confirmed", appointment_date: iso(Date.now() + 3 * D), pets: { name: "Rex" }, vet: { name: "Ali" } };
  for (let i = 0; i < 3; i++) await appt.syncAppointmentReminders([a], U1);
  await Promise.all([appt.syncAppointmentReminders([a], U1), appt.syncAppointmentReminders([a], U1)]);
  const list = armed("appointment");
  assert.deepEqual(list.map(([id]) => id).sort(), ["appt_a1_1h", "appt_a1_24h"]);
  const start = new Date(a.appointment_date).getTime();
  assert.equal(alarms.get("appt_a1_24h"), start - D);
  assert.equal(alarms.get("appt_a1_1h"), start - H);
  return list.map(([, r]) => r.content.body);
});

test("FIX: force stop drops alarms -> next sync re-arms (no duplicates)", async () => {
  forceStop();
  assert.equal(armed("appointment").length, 0);
  const a = { id: "a1", owner_id: U1, status: "confirmed", appointment_date: iso(Date.now() + 3 * D), pets: { name: "Rex" }, vet: { name: "Ali" } };
  const v = { id: "p1:rabies", pet_id: "p1", pet_name: "Rex", vaccine_name: "Rabies", vaccine_key: "rabies", next_due_date: ymd(10) };
  await appt.syncAppointmentReminders([a], U1);
  await vacc.syncVaccineReminders([v], U1);
  assert.equal(armed("appointment").length, 2);
  assert.equal(armed("vaccination").length, 2);
  assert.equal(stored("appointment").length, 2);
  assert.equal(stored("vaccination").length, 2);
});

test("FIX: force stop + offline cold start -> refresh re-arms from the store", async () => {
  forceStop();
  globalThis.__offline = true;
  const r1 = await appt.refreshAppointmentReminders(U1);
  const r2 = await vacc.refreshVaccineReminders(U1);
  globalThis.__offline = false;
  assert.deepEqual(r1, []); assert.deepEqual(r2, []);
  assert.equal(armed("appointment").length, 2);
  assert.equal(armed("vaccination").length, 2);
});

test("429 on the periodic resync: background requests, existing reminders kept (like offline), never rejects", async () => {
  forceStop();
  apiCalls.length = 0;
  globalThis.__rateLimited = true;
  let ran;
  try {
    ran = await resync.resyncReminders(U1, { force: true });
  } finally {
    globalThis.__rateLimited = false;
  }
  assert.equal(ran, true);
  assert.deepEqual(apiCalls.map(([n]) => n).sort(), ["getAll", "getUpcoming"]);
  const getAll = apiCalls.find(([n]) => n === "getAll")[1];
  assert.deepEqual(getAll, [{ scope: "upcoming" }, { background: true }]);
  assert.deepEqual(apiCalls.find(([n]) => n === "getUpcoming")[1], [{ background: true }]);
  assert.equal(armed("appointment").length, 2, "re-armed from the store");
  assert.equal(armed("vaccination").length, 2);
  // A user action (after booking) is not background work. (Offline, so the
  // reminders armed above stay as they are for the next tests.)
  apiCalls.length = 0;
  globalThis.__offline = true;
  try {
    await appt.refreshAppointmentReminders(U1);
    await vacc.refreshVaccineReminders(U1);
  } finally {
    globalThis.__offline = false;
  }
  assert.deepEqual(apiCalls.map(([, a]) => a), [[{ scope: "upcoming" }, undefined], [undefined]]);
  resync.resyncReminders.reset();
});

test("vaccine: 7d-before + due-day at 09:00 local on channel 'vaccinations'", async () => {
  const list = armed("vaccination");
  assert.deepEqual(list.map(([id]) => id).sort(), ["vacc_p1:rabies_7d", "vacc_p1:rabies_due"]);
  for (const [, r] of list) { assert.equal(r.trigger.date.getHours(), 9); assert.equal(r.trigger.channelId, "vaccinations"); }
  return list.map(([, r]) => `${r.trigger.date.toString().slice(0, 24)} | ${r.content.title} | ${r.content.body}`);
});

test("appointment: reschedule replaces, cancel removes, other owner ignored", async () => {
  const moved = { id: "a1", owner_id: U1, status: "confirmed", appointment_date: iso(Date.now() + 5 * D), pets: { name: "Rex" } };
  const other = { id: "a3", owner_id: "x", status: "pending", appointment_date: iso(Date.now() + 2 * D) };
  await appt.syncAppointmentReminders([moved, other], U1);
  assert.equal(armed("appointment").length, 2);
  assert.equal(alarms.get("appt_a1_1h"), new Date(moved.appointment_date).getTime() - H);
  await appt.syncAppointmentReminders([{ ...moved, status: "cancelled" }], U1);
  assert.equal(stored("appointment").length, 0);
});

test("appointment booked 30 min ahead: nothing scheduled, recorded once", async () => {
  const soon = { id: "a5", owner_id: U1, status: "pending", appointment_date: iso(Date.now() + 30 * 60e3) };
  const before = scheduleCalls;
  await appt.syncAppointmentReminders([soon], U1);
  await appt.syncAppointmentReminders([soon], U1);
  assert.equal(scheduleCalls, before);
  assert.deepEqual(JSON.parse(asyncStore.get("appointment_reminders_v1")).map.a5.reminders, []);
});

test("vaccine overdue: single nudge; once its time passed it is never re-armed", async () => {
  const v = { id: "p1:dhpp", pet_id: "p1", pet_name: "Rex", vaccine_name: "DHPP", next_due_date: ymd(-3) };
  const rab = { id: "p1:rabies", pet_id: "p1", next_due_date: ymd(10) };
  await vacc.syncVaccineReminders([rab, v], U1);
  await vacc.syncVaccineReminders([rab, v], U1);
  assert.equal(stored("vaccination").filter((r) => r.content.title.includes("overdue")).length, 1);
  // Simulate the nudge having fired: its stored time is in the past now.
  const s = JSON.parse(asyncStore.get("vaccine_reminders_v1"));
  s.map["p1:dhpp"].reminders[0].fireAt = Date.now() - 60e3;
  asyncStore.set("vaccine_reminders_v1", JSON.stringify(s));
  nativeStore.delete("vacc_p1:dhpp_overdue"); alarms.delete("vacc_p1:dhpp_overdue");
  await vacc.syncVaccineReminders([rab, v], U1);
  assert.equal(stored("vaccination").filter((r) => r.content.title.includes("overdue")).length, 0);
});

test("FIX: native schedule failure is retried on the next sync", async () => {
  const a = { id: "a6", owner_id: U1, status: "pending", appointment_date: iso(Date.now() + 2 * D) };
  failNextSchedules = 2;
  await appt.syncAppointmentReminders([a], U1);
  assert.equal(armed("appointment").filter(([id]) => id.startsWith("appt_a6")).length, 0);
  await appt.syncAppointmentReminders([a], U1);
  assert.equal(armed("appointment").filter(([id]) => id.startsWith("appt_a6")).length, 2);
});

test("user switch cancels old user's reminders; logout clears; late sync dropped", async () => {
  login(U2, "t2");
  await appt.syncAppointmentReminders([], U2);
  await vacc.syncVaccineReminders([], U2);
  assert.equal(stored("appointment").length, 0);
  assert.equal(stored("vaccination").length, 0);
  const a = { id: "a7", owner_id: U2, status: "pending", appointment_date: iso(Date.now() + 2 * D) };
  await appt.syncAppointmentReminders([a], U2);
  assert.equal(armed("appointment").length, 2);
  await appt.clearAppointmentReminders();
  await vacc.clearVaccineReminders();
  assert.equal(stored("appointment").length, 0);
  await appt.syncAppointmentReminders([a], U2); // session not yet signed out -> retiredToken guard
  globalThis.__offline = true;
  await appt.refreshAppointmentReminders(U2); // offline re-arm path must also respect logout
  globalThis.__offline = false;
  assert.equal(stored("appointment").length, 0);
});

test("permission denied: nothing recorded; granted later -> scheduled; denial = no re-prompt when canAskAgain=false", async () => {
  reset();
  login(U1, "t5");
  perm.granted = false; perm.answer = false; perm.dialogs = 0;
  const a = { id: "a8", owner_id: U1, status: "pending", appointment_date: iso(Date.now() + 2 * D) };
  await appt.syncAppointmentReminders([a], U1);
  assert.equal(stored("appointment").length, 0);
  perm.canAskAgain = false;
  await appt.syncAppointmentReminders([a], U1);
  assert.equal(perm.dialogs, 1);
  perm.granted = true; perm.answer = undefined; perm.canAskAgain = true; // user enabled it in Settings
  await appt.syncAppointmentReminders([a], U1);
  assert.equal(armed("appointment").length, 2);
});

test("legacy v1 store: appointments rebuilt with deterministic ids, old ids cancelled", async () => {
  reset();
  login(U1, "t6");
  const a = { id: "a9", owner_id: U1, status: "pending", appointment_date: iso(Date.now() + 3 * D) };
  const start = new Date(a.appointment_date).getTime();
  for (const [id, at] of [["old-1", start - D], ["old-2", start - H]]) {
    nativeStore.set(id, { content: { data: { type: "appointment" } }, trigger: { date: new Date(at) } }); alarms.set(id, at);
  }
  asyncStore.set("appointment_reminders_v1", JSON.stringify({ userId: U1, map: { a9: { at: a.appointment_date, ids: ["old-1", "old-2"] } } }));
  await appt.syncAppointmentReminders([a], U1);
  assert.deepEqual(armed("appointment").map(([id]) => id).sort(), ["appt_a9_1h", "appt_a9_24h"]);
});

test("legacy v1 store: overdue vaccine kept (no repeat nudge); due-later vaccine rebuilt", async () => {
  const od = { id: "p2:dhpp", pet_id: "p2", next_due_date: ymd(-2) };
  const later = { id: "p2:rabies", pet_id: "p2", next_due_date: ymd(12) };
  nativeStore.set("old-od", { content: { title: "💉 Vaccine overdue", data: { type: "vaccination" } }, trigger: {} }); alarms.set("old-od", Date.now() + 5 * H);
  nativeStore.set("old-7d", { content: { data: { type: "vaccination" } }, trigger: {} }); alarms.set("old-7d", Date.now() + 5 * D);
  asyncStore.set("vaccine_reminders_v1", JSON.stringify({ userId: U1, map: { "p2:dhpp": { at: od.next_due_date, ids: ["old-od"] }, "p2:rabies": { at: later.next_due_date, ids: ["old-7d"] } } }));
  await vacc.syncVaccineReminders([od, later], U1);
  const ids = armed("vaccination").map(([id]) => id).sort();
  assert.deepEqual(ids, ["old-od", "vacc_p2:rabies_7d", "vacc_p2:rabies_due"]);
  await vacc.syncVaccineReminders([later], U1); // overdue one recorded -> its legacy id is cancelled
  assert.ok(!nativeStore.has("old-od"));
});

test("donation: immediate on 'donations' channel; permission denied -> false, no throw", async () => {
  delivered.length = 0;
  assert.equal(await don.notifyDonationReceived({ amount: 1000, campaign_title: "Shelter", receipt_number: "R-2", donation_id: "d2" }), true);
  assert.equal(delivered[0].trigger.channelId, "donations");
  perm.granted = false; perm.canAskAgain = false;
  assert.equal(await don.notifyDonationReceived({ amount: 1, receipt_number: "R-3" }), false);
  perm.granted = true; perm.canAskAgain = true;
  return delivered[0].content.body;
});

let fail = 0;
for (const [name, fn] of tests) {
  try {
    const out = await fn();
    console.log("PASS", name, out !== undefined ? "\n     " + JSON.stringify(out) : "");
  } catch (e) {
    fail++;
    console.log("FAIL", name, "\n     ", e.message);
  }
}
console.log(`\n${tests.length - fail}/${tests.length} passed`);
process.exit(fail ? 1 : 0);
