// Pure helpers for the in-app Notifications inbox (no React Native imports, so
// they can be unit-tested on the host; see test-ondevice/suites/inbox.js).
//
// The inbox shows two kinds of items:
//   - server items from GET /api/notifications (derived from the database:
//     report updates, appointment changes, adoption decisions, donations, …)
//   - device items built here from the background save queue (scans / records
//     waiting to upload), which the server can't know about.
//
// Read state is device-local, per user (see notificationReadStore.js):
//   { v: 1, baselineAt: <ms>, read: { [itemId]: <item at ms> } }
// Every state helper returns a NEW object (never mutates its input).
import { describeSaveState } from '../services/scanQueue';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Items newer than this stay unread when a user's read state is first created. */
export const BASELINE_WINDOW_MS = 48 * HOUR;
/** Read marks older than this (by item time) are dropped. */
export const READ_MAX_AGE_MS = 60 * DAY;
/** At most this many read marks are kept (newest by item time). */
export const READ_MAX_ENTRIES = 500;
/**
 * A read mark is stamped with its item's time, but never older than this, so
 * an item that stays in the feed for a long time (a vaccine overdue for
 * months, an old queued scan) is not pruned the moment it is marked read.
 */
export const READ_MARK_FLOOR_MS = 30 * DAY;
/** Marks of items still in the feed are re-stamped once they get this old. */
export const READ_REFRESH_AGE_MS = 45 * DAY;

const markTime = (atMs, now) => Math.min(Math.max(atMs, now - READ_MARK_FLOOR_MS), now);

// ── Items ────────────────────────────────────────────────────────────────

/** Epoch ms of an ISO string / Date / number, or NaN. */
export const toMs = (at) => {
  if (typeof at === 'number') return at;
  if (at instanceof Date) return at.getTime();
  if (typeof at === 'string' && at) return new Date(at).getTime();
  return NaN;
};

const AI_LABELS = [
  [/^breed/, 'Breed check'],
  [/^eye/, 'Eye check'],
  [/^emotion/, 'Mood check'],
];

const aiLabel = (predictionType) => {
  const t = typeof predictionType === 'string' ? predictionType : '';
  const hit = AI_LABELS.find(([re]) => re.test(t));
  return hit ? hit[1] : null;
};

const STATE_BODY = {
  offline: "Will save when you're back online",
  auth: 'Will save after you sign in again',
  saving: 'Saving now…',
  failed: 'Open it to retry or discard',
};

/**
 * Inbox items for the signed-in user's queued scans (pass the entries of
 * usePendingScans({}), which are already filtered to that user).
 *   saving | offline | auth → id "scan:<entryId>"
 *   failed                 → id "scan:<entryId>:failed" (a new, unread item)
 */
export function deviceItemsFromScans(entries, { now = Date.now() } = {}) {
  if (!Array.isArray(entries)) return [];
  const out = [];
  entries.forEach((entry) => {
    if (!entry || !entry.id) return;
    const state = describeSaveState(entry, null);
    if (!STATE_BODY[state]) return;
    const failed = state === 'failed';
    const ocr = entry.kind === 'ocr';
    const createdMs = toMs(entry.createdAt);
    const atMs = Number.isFinite(createdMs) ? Math.min(createdMs, now) : now;
    let title;
    let body = STATE_BODY[state];
    let target;
    if (ocr) {
      title = failed ? "Record couldn't be saved" : 'Record waiting to save';
      target = { tab: 'HomeTab', screen: 'MedicalRecordDetail', params: { pendingScanId: entry.id } };
    } else {
      title = failed ? "Scan couldn't be saved" : 'Scan waiting to save';
      const label = aiLabel(entry.meta?.predictionType);
      if (label) body = `${label} · ${body}`;
      const petId = entry.fields?.pet_id;
      target = { tab: 'HomeTab', screen: 'AllPredictions', params: petId ? { petId: String(petId) } : {} };
    }
    out.push({
      id: failed ? `scan:${entry.id}:failed` : `scan:${entry.id}`,
      type: 'scan_pending',
      title,
      body,
      at: new Date(atMs).toISOString(),
      atMs,
      icon: failed ? 'cloud-offline-outline' : 'cloud-upload-outline',
      tone: failed ? 'rose' : ocr ? 'sky' : 'lavender',
      pushed: false,
      target,
      meta: { scanId: entry.id, state, kind: ocr ? 'ocr' : 'ai' },
      source: 'device',
    });
  });
  return out;
}

const byAtDescThenId = (a, b) => (b.atMs - a.atMs) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** A server item with `atMs` and `source`, or null when it is unusable. */
const normaliseItem = (item, source) => {
  if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) return null;
  const atMs = toMs(item.at);
  if (!Number.isFinite(atMs)) return null;
  return { ...item, atMs, source: item.source || source };
};

/**
 * Server + device items, deduped by id (the server's copy wins), newest
 * first (ties: id ascending). Items without an id or a valid `at` are dropped.
 */
export function mergeInbox(serverItems, deviceItems) {
  const byId = new Map();
  (Array.isArray(serverItems) ? serverItems : []).forEach((it) => {
    const n = normaliseItem(it, 'server');
    if (n && !byId.has(n.id)) byId.set(n.id, n);
  });
  (Array.isArray(deviceItems) ? deviceItems : []).forEach((it) => {
    const n = normaliseItem(it, 'device');
    if (n && !byId.has(n.id)) byId.set(n.id, n);
  });
  return [...byId.values()].sort(byAtDescThenId);
}

// ── Feed requests ────────────────────────────────────────────────────────

/**
 * Decides which feed requests carry `fresh=1` (skip the server's short
 * per-user cache): a pull-to-refresh (`force`) and the first fetch after the
 * user's own action, i.e. after invalidateQueries(['notifications']) bumped
 * the cache entry's `invalidation` counter. Polls and focus refetches stay
 * cached. One gate per feed key (the counter starts at 0 for a new entry).
 *
 *   const fresh = gate.begin({ force, invalidation: getQueryEntry(key).invalidation });
 */
export function createFreshGate() {
  let seen = 0;
  let inFlightFresh = false;
  return {
    begin({ force = false, invalidation = 0 } = {}) {
      const fresh = Boolean(force) || invalidation !== seen;
      seen = invalidation;
      inFlightFresh = fresh;
      return fresh;
    },
    /** Whether the latest request asked for fresh data (meaningful while it runs). */
    get inFlightFresh() {
      return inFlightFresh;
    },
  };
}

// ── Polling ──────────────────────────────────────────────────────────────

// While the last fetch failed (offline), poll only every Nth tick.
export const POLL_TICKS_WHILE_FAILING = 5;

/**
 * Should poll tick number `ticks` (1, 2, …) fetch the feed?
 *   - never before `retryAt` (the server answered 429: wait out Retry-After);
 *   - while the last fetch failed, only every POLL_TICKS_WHILE_FAILING-th tick.
 */
export function shouldPollTick({ ticks, failing = false, retryAt = 0, now = Date.now() } = {}) {
  if (retryAt && now < retryAt) return false;
  if (failing && ticks % POLL_TICKS_WHILE_FAILING !== 0) return false;
  return true;
}

/** Back in the foreground: refetch when the feed is older than `staleMs`, unless a 429 asked to wait. */
export function shouldRefetchOnResume({ updatedAt = 0, staleMs, retryAt = 0, now = Date.now() } = {}) {
  if (retryAt && now < retryAt) return false;
  return now - (updatedAt || 0) > staleMs;
}

// ── Read state ───────────────────────────────────────────────────────────

const readMap = (state) => (state && state.read && typeof state.read === 'object' ? state.read : null);

/**
 * Items with `unread: boolean`. Without a read state yet (still loading, or
 * before the first baseline) nothing is flagged unread, so the badge never
 * flashes a big number.
 */
export function applyReadState(items, state) {
  const read = readMap(state);
  return (Array.isArray(items) ? items : []).map((it) => ({ ...it, unread: read ? !read[it.id] : false }));
}

export function countUnread(items, state) {
  const read = readMap(state);
  if (!read || !Array.isArray(items)) return 0;
  return items.reduce((n, it) => (it && it.id && !read[it.id] ? n + 1 : n), 0);
}

/**
 * The first read state of a user: everything older than 48 h counts as read
 * (so the first badge isn't 40+); newer items stay unread.
 */
export function baselineReadState(items, now = Date.now()) {
  const read = {};
  (Array.isArray(items) ? items : []).forEach((it) => {
    const atMs = it ? toMs(it.atMs ?? it.at) : NaN;
    if (it && it.id && Number.isFinite(atMs) && atMs < now - BASELINE_WINDOW_MS) read[it.id] = markTime(atMs, now);
  });
  return { v: 1, baselineAt: now, read };
}

const emptyState = (now) => ({ v: 1, baselineAt: now, read: {} });

/**
 * Mark items (objects with id/at) or bare ids as read. A bare id is stamped
 * with `now` (its item time is unknown).
 */
export function markReadState(state, itemsOrIds, now = Date.now()) {
  const base = readMap(state) ? state : emptyState(now);
  const read = { ...base.read };
  (Array.isArray(itemsOrIds) ? itemsOrIds : [itemsOrIds]).forEach((x) => {
    if (typeof x === 'string' && x) {
      if (!read[x]) read[x] = now;
      return;
    }
    if (!x || typeof x.id !== 'string' || !x.id) return;
    const atMs = toMs(x.atMs ?? x.at);
    read[x.id] = Number.isFinite(atMs) ? markTime(atMs, now) : now;
  });
  return pruneReadState({ ...base, read }, now);
}

/**
 * Items of `items` that are read but whose mark is close to the 60-day prune
 * (they are still in the feed, e.g. a long-overdue vaccine): pass them to
 * markReadState to re-stamp them, so they never turn unread again.
 */
export function staleReadMarks(items, state, now = Date.now()) {
  const read = readMap(state);
  if (!read || !Array.isArray(items)) return [];
  return items.filter((it) => it && it.id && Number.isFinite(read[it.id]) && read[it.id] < now - READ_REFRESH_AGE_MS);
}

/** Mark every item of `items` (server and device) as read. */
export function markAllReadState(state, items, now = Date.now()) {
  return markReadState(state, Array.isArray(items) ? items : [], now);
}

/** Drop marks older than 60 days (by item time), then keep the newest 500. */
export function pruneReadState(state, now = Date.now()) {
  const read = readMap(state);
  if (!read) return emptyState(now);
  let entries = Object.entries(read).filter(([, at]) => Number.isFinite(at) && at >= now - READ_MAX_AGE_MS);
  if (entries.length > READ_MAX_ENTRIES) {
    entries = entries
      .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .slice(0, READ_MAX_ENTRIES);
  }
  return {
    v: 1,
    baselineAt: Number.isFinite(state.baselineAt) ? state.baselineAt : now,
    read: Object.fromEntries(entries),
  };
}

/** A stored value back into a read state, or null when it isn't one. */
export function parseReadState(raw) {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!v || v.v !== 1 || !v.read || typeof v.read !== 'object' || Array.isArray(v.read)) return null;
    const read = {};
    Object.entries(v.read).forEach(([id, at]) => {
      if (typeof at === 'number' && Number.isFinite(at)) read[id] = at;
    });
    return { v: 1, baselineAt: Number.isFinite(v.baselineAt) ? v.baselineAt : 0, read };
  } catch (_e) {
    return null;
  }
}

/** Only unread items ('unread'), or all of them. */
export function filterInbox(items, filter = 'all') {
  const list = Array.isArray(items) ? items : [];
  return filter === 'unread' ? list.filter((it) => it && it.unread) : list;
}

// ── Days and times (device-local calendar) ─────────────────────────────────

const startOfLocalDay = (ms) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
// The local midnight `days` calendar days before the one containing `ms`
// (calendar arithmetic, so DST days of 23 / 25 hours are handled).
const localDayStartBefore = (ms, days) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - days).getTime();
};

const GROUPS = [
  { key: 'today', title: 'Today' },
  { key: 'yesterday', title: 'Yesterday' },
  { key: 'earlier', title: 'Earlier' },
];

/** Sections for a SectionList: Today / Yesterday / Earlier (empty ones left out). */
export function groupByDay(items, now = Date.now()) {
  const today = startOfLocalDay(now);
  const yesterday = localDayStartBefore(now, 1);
  const buckets = { today: [], yesterday: [], earlier: [] };
  (Array.isArray(items) ? items : []).forEach((it) => {
    const atMs = toMs(it.atMs ?? it.at);
    // A slightly future time (clock skew) still counts as today.
    if (atMs >= today) buckets.today.push(it);
    else if (atMs >= yesterday) buckets.yesterday.push(it);
    else buckets.earlier.push(it);
  });
  return GROUPS.filter((g) => buckets[g.key].length).map((g) => ({ ...g, data: buckets[g.key] }));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "4:10 PM" (local time; no Intl, so Hermes builds without ICU agree). */
export const formatClock = (ms) => {
  const d = new Date(ms);
  const h = d.getHours();
  const m = d.getMinutes();
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

/**
 * "Just now" (< 1 min) · "5m" · "3h" (same day) · "Yesterday, 4:10 PM" ·
 * "12 Dec" · "12 Dec 2025" (another year).
 * `{ long: true }` spells it out for screen readers ("5 minutes ago").
 */
export function formatRelativeTime(at, now = Date.now(), { long = false } = {}) {
  const ms = toMs(at);
  if (!Number.isFinite(ms)) return '';
  const diff = now - ms;
  if (diff < MIN) return 'Just now';
  if (diff < HOUR) {
    const m = Math.floor(diff / MIN);
    return long ? `${m} minute${m === 1 ? '' : 's'} ago` : `${m}m`;
  }
  if (ms >= startOfLocalDay(now)) {
    const h = Math.floor(diff / HOUR);
    return long ? `${h} hour${h === 1 ? '' : 's'} ago` : `${h}h`;
  }
  if (ms >= localDayStartBefore(now, 1)) return `Yesterday, ${formatClock(ms)}`;
  const d = new Date(ms);
  const day = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === new Date(now).getFullYear() ? day : `${day} ${d.getFullYear()}`;
}

// ── Navigation ───────────────────────────────────────────────────────────

const KNOWN_ROLES = ['user', 'vet', 'ngo', 'admin'];
const ALL_ROLES_SCREENS = [
  'ReportDetail',
  'AppointmentDetail',
  'Appointments',
  'Vaccination',
  'AdoptionDetail',
  'ManageAdoptionRequests',
  'Adoption',
  'CampaignDetail',
  'DonationReceipt',
  'MyDonations',
  'AllPredictions',
  'MedicalRecordDetail',
];
const STAFF_SCREENS = ['RescueCoordination', 'DonationManage'];

/** True when `role` has `screen` in its Home stack (MainNavigator). */
export function canOpenScreen(screen, role) {
  if (!KNOWN_ROLES.includes(role) || typeof screen !== 'string') return false;
  if (ALL_ROLES_SCREENS.includes(screen)) return true;
  return STAFF_SCREENS.includes(screen) && (role === 'ngo' || role === 'admin');
}

/**
 * Root-navigator route for an item's target ({ tab, screen, params }), same
 * shape as notificationLogic.routeForTarget, or null when this role can't
 * open it. Every inbox target lives in the Home stack.
 */
export function routeForInboxTarget(target, role) {
  if (!target || typeof target !== 'object') return null;
  if (target.tab && target.tab !== 'HomeTab') return null;
  if (!canOpenScreen(target.screen, role)) return null;
  const p = target.params;
  const params = p && typeof p === 'object' && !Array.isArray(p) && Object.keys(p).length ? { ...p } : undefined;
  return { name: 'Main', params: { screen: 'HomeTab', params: { screen: target.screen, params, initial: false } } };
}
