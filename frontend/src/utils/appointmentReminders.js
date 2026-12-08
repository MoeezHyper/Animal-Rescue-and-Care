// Local reminders for upcoming vet appointments (24 h and 1 h before).
//
// Keeps a map apptId → { at, ids } in AsyncStorage so a resync can cancel
// reminders for appointments that were cancelled, rescheduled or belong to a
// previous account. Every call is best-effort: if notifications are not
// supported (web, some Expo Go builds) or permission is denied, it just no-ops.

import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { appointmentApi } from "../api/index";
import { supabase } from "../config/supabase";
import { formatDateTime, formatTime } from "./appointmentFormat";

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
  { ms: 24 * 60 * 60 * 1000, label: "tomorrow" },
  { ms: 60 * 60 * 1000, label: "in 1 hour" },
];

let initialized = false;
let channelReady = null;
let queue = Promise.resolve();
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

async function hasPermission() {
  if (!Notifications) return false;
  return safe(async () => {
    let perm = await Notifications.getPermissionsAsync();
    if (perm.granted || perm.ios?.status === 3 /* provisional */) return true;
    if (perm.canAskAgain === false) return false;
    perm = await Notifications.requestPermissionsAsync();
    return Boolean(perm.granted);
  }, false);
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

const isActiveFuture = (a) =>
  a && (a.status === "pending" || a.status === "confirmed") && new Date(a.appointment_date).getTime() > Date.now();

async function doSync(appointments, userId) {
  if (!Notifications || !userId) return;
  // Skip if this user is no longer signed in (logout raced an in-flight fetch).
  const session = await safe(async () => (await supabase.auth.getSession())?.data?.session);
  if (!session || session.user?.id !== userId || session.access_token === retiredToken) return;
  const store = await readStore();

  // A different account signed in → drop everything the previous one scheduled.
  if (store.userId && userId && store.userId !== userId) {
    await Promise.all(Object.values(store.map).map((e) => cancelIds(e.ids)));
    store.map = {};
  }
  store.userId = userId || store.userId;

  // Only the user's own bookings: admins get every appointment from scope=upcoming.
  const wanted = new Map(
    (appointments || []).filter((a) => isActiveFuture(a) && a.owner_id === userId).map((a) => [a.id, a])
  );

  // Cancel reminders for appointments that are gone, cancelled or moved.
  for (const [apptId, entry] of Object.entries(store.map)) {
    const a = wanted.get(apptId);
    if (!a || new Date(a.appointment_date).getTime() !== new Date(entry.at).getTime()) {
      await cancelIds(entry.ids);
      delete store.map[apptId];
    }
  }

  const toSchedule = [...wanted.values()].filter((a) => !store.map[a.id]);
  if (toSchedule.length && (await hasPermission())) {
    await ensureChannel();
    for (const a of toSchedule) {
      const start = new Date(a.appointment_date).getTime();
      const ids = [];
      for (const off of OFFSETS) {
        const fireAt = start - off.ms;
        if (fireAt <= Date.now() + 10 * 1000) continue;
        const pet = a.pets?.name || "your pet";
        const vet = a.vet?.name ? `Dr. ${a.vet.name}` : "the vet";
        const id = await safe(() =>
          Notifications.scheduleNotificationAsync({
            content: {
              title: `🩺 Vet appointment ${off.label}`,
              body: `${pet} with ${vet} at ${off.ms >= 24 * 3600 * 1000 ? formatDateTime(a.appointment_date) : formatTime(a.appointment_date)}`,
              data: { type: "appointment", appointmentId: a.id },
            },
            trigger: {
              type: Notifications.SchedulableTriggerInputTypes?.DATE ?? "date",
              date: new Date(fireAt),
              channelId: CHANNEL_ID,
            },
          })
        );
        if (id) ids.push(id);
      }
      // Record even when nothing was due (e.g. booked 30 min ahead) so we don't retry each sync.
      store.map[a.id] = { at: a.appointment_date, ids };
    }
  }
  await writeStore(store);
}

/**
 * Reconcile scheduled reminders with the user's full list of upcoming appointments.
 * Pass the complete `scope=upcoming` list (not a filtered page).
 */
export function syncAppointmentReminders(appointments, userId) {
  queue = queue.then(() => safe(() => doSync(appointments, userId)));
  return queue;
}

/** Fetch upcoming appointments and resync. Use after booking / cancelling. */
export async function refreshAppointmentReminders(userId) {
  const res = await safe(() => appointmentApi.getAll({ scope: "upcoming" }));
  const list = res?.data?.appointments;
  if (!Array.isArray(list)) return [];
  await syncAppointmentReminders(list, userId);
  return list;
}

/** Cancel everything (e.g. on logout). */
export async function clearAppointmentReminders() {
  if (!Notifications) return;
  const session = await safe(async () => (await supabase.auth.getSession())?.data?.session);
  if (session?.access_token) retiredToken = session.access_token;
  // Wrapped in safe() so a failure can't leave the queue rejected (that would skip every later sync).
  queue = queue.then(() => safe(async () => {
    const store = await readStore();
    await Promise.all(Object.values(store.map).map((e) => cancelIds(e.ids)));
    await writeStore({ userId: null, map: {} });
  }));
  return queue;
}
