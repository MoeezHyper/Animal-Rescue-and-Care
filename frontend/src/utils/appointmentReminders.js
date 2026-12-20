// Local reminders for upcoming vet appointments (24 h and 1 h before).
//
// Keeps a map apptId → { at, reminders: [{ id, fireAt, content }] } in
// AsyncStorage so a resync can cancel reminders for appointments that were
// cancelled, rescheduled or belong to a previous account. Every call is
// best-effort: if notifications are not supported (web, some Expo Go builds)
// or permission is denied, it just no-ops.
//
// Reminder identifiers are deterministic (appt_<id>_24h / appt_<id>_1h) and
// every sync re-arms the still-future ones with the same identifier. Android
// drops an app's alarms on Force stop (and some OEM task killers do the same)
// while expo-notifications only re-arms them on reboot / app update, so
// re-scheduling (which replaces, never duplicates) restores them the next time
// the app syncs.

import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { appointmentApi } from "../api/index";
import { supabase } from "../config/supabase";
import { formatDateTime, formatTime } from "./appointmentFormat";
import { PERMISSION_ASKED_KEY, withNavTarget } from "./notificationLogic";
import { withDr } from "./vetName";

let Notifications = null;
try {
  // eslint-disable-next-line global-require
  Notifications = Platform.OS === "web" ? null : require("expo-notifications");
} catch (e) {
  Notifications = null;
}

const STORAGE_KEY = "appointment_reminders_v1";
const CHANNEL_ID = "appointments";
const OFFSETS = [
  { key: "24h", ms: 24 * 60 * 60 * 1000, label: "tomorrow" },
  { key: "1h", ms: 60 * 60 * 1000, label: "in 1 hour" },
];
// Reminders closer than this are not (re-)scheduled: they'd fire immediately.
const MIN_LEAD_MS = 10 * 1000;

let initialized = false;
let channelReady = null;
let queue = Promise.resolve();
let permissionInFlight = null;
// Access token of the session that was active when reminders were last cleared
// (logout). A sync whose fetch was still in flight at logout must not
// re-schedule the old account's reminders afterwards.
let retiredToken = null;

const safe = async (fn, fallback = null) => {
  try {
    return await fn();
  } catch (e) {
    return fallback;
  }
};

/** Call once at app start (MainNavigator). Safe to call repeatedly. */
export function initAppointmentReminders() {
  if (initialized || !Notifications) return;
  initialized = true;
  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
  } catch (e) {}
  ensureChannel();
}

function ensureChannel() {
  if (!Notifications || Platform.OS !== "android") return Promise.resolve();
  if (!channelReady) {
    channelReady = safe(() =>
      Notifications.setNotificationChannelAsync(CHANNEL_ID, {
        name: "Appointment reminders",
        importance: Notifications.AndroidImportance?.HIGH ?? 4,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: "#16a34a",
      })
    );
  }
  return channelReady;
}

/**
 * Resolve true when notifications may be shown, asking the user once if needed.
 * Shared by the appointment, vaccine and donation modules: concurrent callers
 * get the same pending request, so Android never shows two prompts in a row.
 */
export function ensureNotificationPermission() {
  if (!Notifications) return Promise.resolve(false);
  if (!permissionInFlight) {
    permissionInFlight = safe(async () => {
      let perm = await Notifications.getPermissionsAsync();
      if (perm.granted || perm.ios?.status === 3 /* provisional */) return true;
      if (perm.canAskAgain === false) return false;
      perm = await Notifications.requestPermissionsAsync();
      // Remember that the user has been asked: on Android 13+ "denied" is also
      // reported before the first prompt, so the Settings hint needs this.
      await safe(() => AsyncStorage.setItem(PERMISSION_ASKED_KEY, "1"));
      return Boolean(perm.granted);
    }, false).finally(() => {
      permissionInFlight = null;
    });
  }
  return permissionInFlight;
}

async function readStore() {
  const raw = await safe(() => AsyncStorage.getItem(STORAGE_KEY));
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? { userId: parsed.userId || null, map: parsed.map || {} } : { userId: null, map: {} };
  } catch (e) {
    return { userId: null, map: {} };
  }
}

const writeStore = (store) => safe(() => AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(store)));

const cancelIds = (ids = []) =>
  Promise.all(ids.map((id) => safe(() => Notifications.cancelScheduledNotificationAsync(id))));

/** Every notification id an entry may own (current format + pre-re-arm `ids`). */
const entryIds = (entry) => [
  ...(Array.isArray(entry?.reminders) ? entry.reminders.map((r) => r.id) : []),
  ...(Array.isArray(entry?.ids) ? entry.ids : []),
];

const cancelEntry = (entry) => cancelIds(entryIds(entry));

const isActiveFuture = (a) =>
  a && (a.status === "pending" || a.status === "confirmed") && new Date(a.appointment_date).getTime() > Date.now();

/**
 * Schedule (or re-schedule: same identifier replaces) one stored reminder.
 * content.data always gets a tap target (stored content from older builds may
 * have none) and the owning account, so a tap opens the right screen.
 */
const arm = (r, userId) =>
  safe(() =>
    Notifications.scheduleNotificationAsync({
      identifier: r.id,
      content: withNavTarget(r.content, r.id, userId),
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes?.DATE ?? "date",
        date: new Date(r.fireAt),
        channelId: CHANNEL_ID,
      },
    })
  );

const isFuture = (r) => r && r.id && r.content && r.fireAt > Date.now() + MIN_LEAD_MS;

/** Reminders for one appointment: [{ id, fireAt, content }] (only future ones). */
function plan(a) {
  const start = new Date(a.appointment_date).getTime();
  const pet = a.pets?.name || "your pet";
  const vet = a.vet?.name ? withDr(a.vet.name) : "the vet";
  const out = [];
  for (const off of OFFSETS) {
    const fireAt = start - off.ms;
    if (fireAt <= Date.now() + MIN_LEAD_MS) continue;
    out.push({
      id: `appt_${a.id}_${off.key}`,
      fireAt,
      content: {
        title: `🩺 Vet appointment ${off.label}`,
        body: `${pet} with ${vet} at ${off.ms >= 24 * 3600 * 1000 ? formatDateTime(a.appointment_date) : formatTime(a.appointment_date)}`,
        data: { type: "appointment", appointmentId: a.id },
      },
    });
  }
  return out;
}

async function activeSession(userId) {
  const session = await safe(async () => (await supabase.auth.getSession())?.data?.session);
  return Boolean(session && session.user?.id === userId && session.access_token !== retiredToken);
}

async function doSync(appointments, userId) {
  if (!Notifications || !userId) return;
  // Skip if this user is no longer signed in (logout raced an in-flight fetch).
  if (!(await activeSession(userId))) return;
  const store = await readStore();

  // A different account signed in → drop everything the previous one scheduled.
  if (store.userId && userId && store.userId !== userId) {
    await Promise.all(Object.values(store.map).map(cancelEntry));
    store.map = {};
  }
  store.userId = userId || store.userId;

  // Only the user's own bookings: admins get every appointment from scope=upcoming.
  const wanted = new Map(
    (appointments || []).filter((a) => isActiveFuture(a) && a.owner_id === userId).map((a) => [a.id, a])
  );

  // Cancel reminders for appointments that are gone, cancelled or moved. Entries
  // from the old format (random ids, no stored reminders) are rebuilt below.
  for (const [apptId, entry] of Object.entries(store.map)) {
    const a = wanted.get(apptId);
    if (!a || new Date(a.appointment_date).getTime() !== new Date(entry.at).getTime() || !Array.isArray(entry.reminders)) {
      await cancelEntry(entry);
      delete store.map[apptId];
    }
  }

  const kept = Object.values(store.map);
  const toSchedule = [...wanted.values()].filter((a) => !store.map[a.id]);
  const fresh = [];
  if (toSchedule.length && (await ensureNotificationPermission())) {
    for (const a of toSchedule) {
      const reminders = plan(a);
      // Record even when nothing was due (e.g. booked 30 min ahead) so we don't retry each sync.
      store.map[a.id] = { at: a.appointment_date, reminders };
      fresh.push(...reminders);
    }
  }
  // Persist before touching the OS so an interrupted sync never leaves alarms
  // the store doesn't know about (the next sync re-arms anything missing).
  await writeStore(store);

  const toArm = [...fresh, ...kept.flatMap((e) => e.reminders)].filter(isFuture);
  if (toArm.length) {
    await ensureChannel();
    for (const r of toArm) await arm(r, userId);
  }
}

/** Re-arm what the store already holds (offline start: no list to reconcile with). */
async function doRearm(userId) {
  if (!Notifications || !userId) return;
  if (!(await activeSession(userId))) return;
  const store = await readStore();
  if (store.userId !== userId) return;
  const toArm = Object.values(store.map)
    .flatMap((e) => (Array.isArray(e.reminders) ? e.reminders : []))
    .filter(isFuture);
  if (!toArm.length) return;
  await ensureChannel();
  for (const r of toArm) await arm(r, userId);
}

/**
 * Reconcile scheduled reminders with the user's full list of upcoming appointments.
 * Pass the complete `scope=upcoming` list (not a filtered page).
 */
export function syncAppointmentReminders(appointments, userId) {
  queue = queue.then(() => safe(() => doSync(appointments, userId)));
  return queue;
}

/**
 * Fetch upcoming appointments and resync. Use after booking / cancelling.
 * `background: true` (periodic resync): a 429 is handled like offline.
 */
export async function refreshAppointmentReminders(userId, { background = false } = {}) {
  const res = await safe(() =>
    appointmentApi.getAll({ scope: "upcoming" }, background ? { background: true } : undefined));
  const list = res?.data?.appointments;
  if (!Array.isArray(list)) {
    // Offline / server error: keep what we have, but make sure it is armed.
    queue = queue.then(() => safe(() => doRearm(userId)));
    await queue;
    return [];
  }
  await syncAppointmentReminders(list, userId);
  return list;
}

/**
 * Remove this app's notifications that are already in the notification shade
 * (reminders, donation confirmations). Used on logout so the next person on a
 * shared device doesn't see - or tap - the previous account's notifications.
 */
export async function dismissDeliveredNotifications() {
  if (!Notifications) return;
  await safe(() => Notifications.dismissAllNotificationsAsync());
}

/** Cancel everything (e.g. on logout). */
export async function clearAppointmentReminders() {
  if (!Notifications) return;
  const session = await safe(async () => (await supabase.auth.getSession())?.data?.session);
  if (session?.access_token) retiredToken = session.access_token;
  // Wrapped in safe() so a failure can't leave the queue rejected (that would skip every later sync).
  queue = queue.then(() => safe(async () => {
    const store = await readStore();
    await Promise.all(Object.values(store.map).map(cancelEntry));
    await writeStore({ userId: null, map: {} });
  }));
  return queue;
}
