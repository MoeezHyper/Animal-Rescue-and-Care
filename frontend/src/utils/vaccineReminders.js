// Local reminders for pet vaccinations (Module 10).
//
// For every due vaccine of the user's own pets we schedule, at 9:00 AM local
// time: one reminder 7 days before the due date and one on the due date.
// A vaccine that is already overdue when first seen gets a single nudge at
// the next 9:00 AM.
//
// Same approach as appointmentReminders.js: a map
// itemId → { at, reminders: [{ id, fireAt, content }] } in AsyncStorage so a
// resync can cancel reminders for vaccines that were recorded, re-dated or
// belong to a previous account, and re-arm (same deterministic identifier, so
// it replaces rather than duplicates) any still-future reminder whose Android
// alarm was dropped by a Force stop / OEM task killer. Every call is
// best-effort: if notifications are unsupported (web, some Expo Go builds) or
// permission is denied, it just no-ops.

import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { vaccinationApi } from "../api/index";
import { supabase } from "../config/supabase";
import { ensureNotificationPermission } from "./appointmentReminders";
import { withNavTarget } from "./notificationLogic";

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
// Reminders closer than this are not (re-)scheduled: they'd fire immediately.
const MIN_LEAD_MS = 10 * 1000;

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

/** Reminders to create for one due item: [{ key, date, title, body }]. */
function plan(item) {
  const pet = item.pet_name || item.pets?.name || "Your pet";
  const vaccine = item.vaccine_name || "a vaccine";
  const due = item.next_due_date;
  const out = [];
  const dueAt = atReminderHour(due);
  if (!dueAt) return out;
  if (dueAt.getTime() < Date.now()) {
    out.push({
      key: "overdue",
      date: nextReminderHour(),
      title: "💉 Vaccine overdue",
      body: `${pet}'s ${vaccine} was due on ${prettyDate(due)}. Book a vet visit soon.`,
    });
    return out;
  }
  out.push({
    key: "7d",
    date: atReminderHour(due, -DAYS_BEFORE),
    title: "💉 Vaccine due in 7 days",
    body: `${pet}'s ${vaccine} is due on ${prettyDate(due)}.`,
  });
  out.push({
    key: "due",
    date: dueAt,
    title: "💉 Vaccine due today",
    body: `${pet}'s ${vaccine} is due today. Don't forget the vet visit!`,
  });
  return out;
}

async function activeSession(userId) {
  const session = await safe(async () => (await supabase.auth.getSession())?.data?.session);
  return Boolean(session && session.user?.id === userId && session.access_token !== retiredToken);
}

/** True when the item's due time has passed, i.e. plan() gives the one-off overdue nudge. */
const isOverdue = (item) => {
  const dueAt = atReminderHour(item.next_due_date);
  return Boolean(dueAt) && dueAt.getTime() < Date.now();
};

async function doSync(items, userId) {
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

  // Only items with a concrete due date get reminders ("not started" ones are shown in-app).
  const wanted = new Map(
    (items || []).filter((i) => i && i.id && i.next_due_date).map((i) => [i.id, i])
  );

  // Cancel reminders for vaccines that were recorded (due date moved) or are gone.
  // Entries from the old format (random ids, no stored reminders) are rebuilt
  // below, except an overdue one: its single nudge was already scheduled once.
  for (const [id, entry] of Object.entries(store.map)) {
    const i = wanted.get(id);
    const legacy = !Array.isArray(entry.reminders);
    if (!i || i.next_due_date !== entry.at || (legacy && !isOverdue(i))) {
      await cancelEntry(entry);
      delete store.map[id];
    }
  }

  const kept = Object.values(store.map);
  const toSchedule = [...wanted.values()].filter((i) => !store.map[i.id]);
  const fresh = [];
  if (toSchedule.length && (await ensureNotificationPermission())) {
    for (const item of toSchedule) {
      const reminders = plan(item)
        .filter((r) => r.date && r.date.getTime() > Date.now() + MIN_LEAD_MS)
        .map((r) => ({
          id: `vacc_${item.id}_${r.key}`,
          fireAt: r.date.getTime(),
          content: {
            title: r.title,
            body: r.body,
            data: { type: "vaccination", petId: item.pet_id, vaccineKey: item.vaccine_key },
          },
        }));
      // Record even when nothing was scheduled so an overdue nudge isn't repeated every sync.
      store.map[item.id] = { at: item.next_due_date, reminders };
      fresh.push(...reminders);
    }
  }
  // Persist before touching the OS so an interrupted sync never leaves alarms
  // the store doesn't know about (the next sync re-arms anything missing).
  await writeStore(store);

  const toArm = [...fresh, ...kept.flatMap((e) => (Array.isArray(e.reminders) ? e.reminders : []))].filter(isFuture);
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
 * Reconcile scheduled reminders with the full `/vaccinations/upcoming` list
 * (overdue + due within 30 days, all of the user's pets).
 */
export function syncVaccineReminders(items, userId) {
  queue = queue.then(() => safe(() => doSync(items, userId)));
  return queue;
}

/**
 * Fetch the upcoming list and resync. Use after adding / editing / deleting a record.
 * `background: true` (periodic resync): a 429 is handled like offline.
 */
export async function refreshVaccineReminders(userId, { background = false } = {}) {
  const res = await safe(() => vaccinationApi.getUpcoming(background ? { background: true } : undefined));
  const list = res?.data?.vaccinations;
  if (!Array.isArray(list)) {
    // Offline / server error: keep what we have, but make sure it is armed.
    queue = queue.then(() => safe(() => doRearm(userId)));
    await queue;
    return [];
  }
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
    await Promise.all(Object.values(store.map).map(cancelEntry));
    await writeStore({ userId: null, map: {} });
  }));
  return queue;
}
