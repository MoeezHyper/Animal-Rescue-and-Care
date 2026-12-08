// Local reminders for pet vaccinations (Module 10).
//
// For every due vaccine of the user's own pets we schedule, at 9:00 AM local
// time: one reminder 7 days before the due date and one on the due date.
// A vaccine that is already overdue when first seen gets a single nudge at
// the next 9:00 AM.
//
// Same approach as appointmentReminders.js: a map itemId → { at, ids } in
// AsyncStorage so a resync can cancel reminders for vaccines that were
// recorded, re-dated or belong to a previous account. Every call is
// best-effort: if notifications are unsupported (web, some Expo Go builds) or
// permission is denied, it just no-ops.

import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { vaccinationApi } from "../api/index";
import { supabase } from "../config/supabase";

let Notifications = null;
try {
  // eslint-disable-next-line global-require
  Notifications = Platform.OS === "web" ? null : require("expo-notifications");
} catch (e) {
  Notifications = null;
}

const STORAGE_KEY = "vaccine_reminders_v1";
const CHANNEL_ID = "vaccinations";
const REMINDER_HOUR = 9;
const DAYS_BEFORE = 7;

let channelReady = null;
let queue = Promise.resolve();
// Access token of the session that was signed out; syncs started under it are dropped.
let retiredToken = null;

const safe = async (fn, fallback = null) => {
  try {
    return await fn();
  } catch (e) {
    return fallback;
  }
};

function ensureChannel() {
  if (!Notifications || Platform.OS !== "android") return Promise.resolve();
  if (!channelReady) {
    channelReady = safe(() =>
      Notifications.setNotificationChannelAsync(CHANNEL_ID, {
        name: "Vaccination reminders",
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

/** "2026-12-20" → Date at 9:00 AM device-local time on that day (shifted by `dayOffset`). */
const atReminderHour = (ymd, dayOffset = 0) => {
  const [y, m, d] = String(ymd).split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d + dayOffset, REMINDER_HOUR, 0, 0, 0);
};

const nextReminderHour = () => {
  const now = new Date();
  const t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), REMINDER_HOUR, 0, 0, 0);
  if (t.getTime() <= Date.now() + 60 * 1000) t.setDate(t.getDate() + 1);
  return t;
};

const prettyDate = (ymd) => {
  const d = atReminderHour(ymd);
  return d ? d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : ymd;
};

/** Reminders to create for one due item: [{ date, title, body }]. */
function plan(item) {
  const pet = item.pet_name || item.pets?.name || "Your pet";
  const vaccine = item.vaccine_name || "a vaccine";
  const due = item.next_due_date;
  const out = [];
  const dueAt = atReminderHour(due);
  if (!dueAt) return out;
  if (dueAt.getTime() < Date.now()) {
    out.push({
      date: nextReminderHour(),
      title: "💉 Vaccine overdue",
      body: `${pet}'s ${vaccine} was due on ${prettyDate(due)}. Book a vet visit soon.`,
    });
    return out;
  }
  out.push({
    date: atReminderHour(due, -DAYS_BEFORE),
    title: "💉 Vaccine due in 7 days",
    body: `${pet}'s ${vaccine} is due on ${prettyDate(due)}.`,
  });
  out.push({
    date: dueAt,
    title: "💉 Vaccine due today",
    body: `${pet}'s ${vaccine} is due today. Don't forget the vet visit!`,
  });
  return out;
}

async function doSync(items, userId) {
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

  // Only items with a concrete due date get reminders ("not started" ones are shown in-app).
  const wanted = new Map(
    (items || []).filter((i) => i && i.id && i.next_due_date).map((i) => [i.id, i])
  );

  // Cancel reminders for vaccines that were recorded (due date moved) or are gone.
  for (const [id, entry] of Object.entries(store.map)) {
    const i = wanted.get(id);
    if (!i || i.next_due_date !== entry.at) {
      await cancelIds(entry.ids);
      delete store.map[id];
    }
  }

  const toSchedule = [...wanted.values()].filter((i) => !store.map[i.id]);
  if (toSchedule.length && (await hasPermission())) {
    await ensureChannel();
    for (const item of toSchedule) {
      const ids = [];
      for (const r of plan(item)) {
        if (!r.date || r.date.getTime() <= Date.now() + 10 * 1000) continue;
        const id = await safe(() =>
          Notifications.scheduleNotificationAsync({
            content: {
              title: r.title,
              body: r.body,
              data: { type: "vaccination", petId: item.pet_id, vaccineKey: item.vaccine_key },
            },
            trigger: {
              type: Notifications.SchedulableTriggerInputTypes?.DATE ?? "date",
              date: r.date,
              channelId: CHANNEL_ID,
            },
          })
        );
        if (id) ids.push(id);
      }
      // Record even when nothing was scheduled so an overdue nudge isn't repeated every sync.
      store.map[item.id] = { at: item.next_due_date, ids };
    }
  }
  await writeStore(store);
}

/**
 * Reconcile scheduled reminders with the full `/vaccinations/upcoming` list
 * (overdue + due within 30 days, all of the user's pets).
 */
export function syncVaccineReminders(items, userId) {
  queue = queue.then(() => safe(() => doSync(items, userId)));
  return queue;
}

/** Fetch the upcoming list and resync. Use after adding / editing / deleting a record. */
export async function refreshVaccineReminders(userId) {
  const res = await safe(() => vaccinationApi.getUpcoming());
  const list = res?.data?.vaccinations;
  if (!Array.isArray(list)) return [];
  await syncVaccineReminders(list, userId);
  return list;
}

/** Cancel everything (e.g. on logout). */
export async function clearVaccineReminders() {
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
