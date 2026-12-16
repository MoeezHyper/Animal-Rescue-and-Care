// Read state of the Notifications inbox, one store per user id: kept on the
// device, and synced with the user's other devices through the server.
//
// AsyncStorage key `notif_inbox_v1:<userId>` →
//   { v: 1, baselineAt, read: { [itemId]: atMs }, lastSeenAt?: ms }
// It is deliberately NOT under queryCache's `qc:v1:` prefix: it survives
// logout (it only holds opaque item ids and times), so signing in again does
// not turn every old item unread.
//
// Screens subscribe through useSyncExternalStore (subscribe / getSnapshot),
// so the bell badge, the Profile row and the inbox list update together.
// Storage failures are harmless: the state then lives in memory only.
//
// Server sync (GET/PUT /api/notifications/read-state, installed by
// useNotificationInbox through setReadSyncTransport):
//   - The phone stays the source of truth. The server copy is merged in
//     (union of read ids, the later lastSeenAt) and never removes a local mark.
//   - First load of a user: the server state is pulled before the 48 h
//     baseline is applied (waiting at most SYNC_SETTLE_MS). A phone with no
//     local state adopts the server's instead of the baseline, and items at or
//     before the server's lastSeenAt count as read (coverSeen).
//   - Local changes are pushed debounced (PUSH_DEBOUNCE_MS), only the ids the
//     server doesn't have yet, and right away when the app goes to the
//     background (flushReadSync). Queued-scan items (`scan:*`) are device-only
//     and never sent.
//   - Requests only run for the signed-in user (transport.currentUserId), and
//     the PUT carries the user id, which the server checks: nothing is written
//     to another account after a switch. Unsupported (database not migrated)
//     or unreachable → local only; it is tried again on the next pull.
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  baselineReadState,
  BASELINE_WINDOW_MS,
  markAllReadState,
  markReadState,
  parseReadState,
  pruneReadState,
  READ_MARK_FLOOR_MS,
  READ_MAX_ENTRIES,
  toMs,
} from './notificationInbox';

const KEY_PREFIX = 'notif_inbox_v1:';
export const readStateKey = (userId) => `${KEY_PREFIX}${userId}`;

export const PUSH_DEBOUNCE_MS = 1500;
/** Pull again (foreground, re-mount) at most this often. */
export const PULL_MIN_INTERVAL_MS = 60_000;
/** While the server says "unsupported", ask again at most this often. */
export const UNSUPPORTED_RECHECK_MS = 10 * 60_000;
/** The first baseline waits this long for the first pull at most. */
export const SYNC_SETTLE_MS = 5000;
/** The server keeps this many ids; a push never sends more. */
export const MAX_SYNC_IDS = READ_MAX_ENTRIES;

const isDeviceOnlyId = (id) => typeof id === 'string' && id.startsWith('scan:');
// The server refuses a whole push over one id longer than 200 characters or with
// control characters (a vaccine_due id carries a custom vaccine name of up to
// 255): such ids stay on this phone instead of blocking every later push.
const SYNC_ID_MAX_LENGTH = 200;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const isSyncableId = (id) => typeof id === 'string' && id.length > 0 && id.length <= SYNC_ID_MAX_LENGTH
  && !CONTROL_RE.test(id) && !isDeviceOnlyId(id);
const finiteOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const laterOf = (a, b) => (a == null ? b : b == null ? a : Math.max(a, b));

/** Snapshot of a store: `loaded` once storage was read (or failed); `synced` once the first pull settled. */
const SIGNED_OUT = Object.freeze({ loaded: false, state: null, lastSeenAt: null, synced: false });

const stores = new Map();

// { currentUserId(): string|null, get(): Promise<body>, put(body): Promise<body> } — set by the hook module.
let transport = null;

/** Install (or remove, with null) the server transport. */
export function setReadSyncTransport(t) {
  transport = t && typeof t.get === 'function' && typeof t.put === 'function' ? t : null;
}

const currentUserId = () => {
  try {
    const id = transport && transport.currentUserId ? transport.currentUserId() : null;
    return id ? String(id) : null;
  } catch (_e) {
    return null;
  }
};

function createStore(userId) {
  let snapshot = { loaded: false, state: null, lastSeenAt: null, synced: false };
  let loadStarted = false;
  // Marks made while there is no state yet (storage still loading, or loaded
  // but the first feed hasn't arrived for the baseline). They are folded into
  // the stored state or the baseline; starting a state from them alone would
  // skip the baseline and turn every item older than 48 h unread.
  let pendingMarks = null;
  const listeners = new Set();

  // ── sync bookkeeping (memory only) ──
  const sync = {
    status: 'unknown', // unknown | ready | unsupported | offline
    serverIds: new Set(), // ids the server is known to have
    serverSeenAt: null, // the server's lastSeenAt (ms)
    coverSeenAt: null, // adopted from the server on a phone without local state
    lastPullAt: 0,
    pulling: null,
    pushing: null,
    pushAgain: false,
    timer: null,
    settleTimer: null,
  };

  const emit = () => listeners.forEach((fn) => { try { fn(); } catch (_e) { /* not ours */ } });
  const isActive = () => !!transport && currentUserId() === userId;

  const write = (state, lastSeenAt) => {
    let raw;
    try {
      raw = JSON.stringify(lastSeenAt != null ? { ...state, lastSeenAt } : state);
    } catch (_e) {
      return;
    }
    AsyncStorage.setItem(readStateKey(userId), raw).catch(() => {});
  };

  const publish = (patch) => {
    snapshot = { ...snapshot, ...patch };
    emit();
  };

  // ── push (local → server) ──

  /** Read ids the server doesn't have yet, newest mark first (≤ MAX_SYNC_IDS). */
  const unsyncedIds = () => {
    const read = snapshot.state && snapshot.state.read ? snapshot.state.read : {};
    return Object.entries(read)
      .filter(([id]) => isSyncableId(id) && !sync.serverIds.has(id))
      .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .slice(0, MAX_SYNC_IDS)
      .map(([id]) => id);
  };

  const push = () => {
    if (sync.timer) {
      clearTimeout(sync.timer);
      sync.timer = null;
    }
    if (!transport || sync.status === 'unsupported' || !snapshot.state) return Promise.resolve();
    // Another account is signed in (or nobody): keep it for this user's next session.
    if (!isActive()) return Promise.resolve();
    if (sync.pushing) {
      sync.pushAgain = true;
      return sync.pushing;
    }
    const ids = unsyncedIds();
    const seen = snapshot.lastSeenAt != null && (sync.serverSeenAt == null || snapshot.lastSeenAt > sync.serverSeenAt)
      ? snapshot.lastSeenAt
      : null;
    if (!ids.length && seen == null) return Promise.resolve();
    const body = { userId, readIds: ids };
    if (seen != null) body.lastSeenAt = new Date(seen).toISOString();
    sync.pushing = Promise.resolve()
      .then(() => transport.put(body))
      .then((res) => {
        if (res && res.supported === false) {
          sync.status = 'unsupported';
          return;
        }
        if (!res || res.success !== true) return;
        sync.status = 'ready';
        ids.forEach((id) => sync.serverIds.add(id));
        if (seen != null) sync.serverSeenAt = laterOf(sync.serverSeenAt, seen);
      })
      .catch(() => {
        // Offline / server error: the ids stay unsynced and go with the next push or pull.
      })
      .then(() => {
        sync.pushing = null;
        if (sync.pushAgain) {
          sync.pushAgain = false;
          schedulePush();
        }
      });
    return sync.pushing;
  };

  const schedulePush = () => {
    if (!transport || sync.status === 'unsupported') return;
    if (sync.timer) clearTimeout(sync.timer);
    sync.timer = setTimeout(() => {
      sync.timer = null;
      push();
    }, PUSH_DEBOUNCE_MS);
  };

  // Only called once loaded (a write before that would clobber the stored state).
  const set = (state, { lastSeenAt = snapshot.lastSeenAt, local = true } = {}) => {
    snapshot = { ...snapshot, loaded: true, state, lastSeenAt };
    write(state, lastSeenAt);
    emit();
    if (local) schedulePush();
  };

  // ── pull (server → local) ──

  /** Merge the server copy in: union of ids, later lastSeenAt. Adopt it when there is no local state yet. */
  const applyServer = (server) => {
    sync.serverIds = new Set();
    sync.serverSeenAt = null;
    if (!server) return; // nothing stored on the server yet: ours goes up with the next push
    const ids = Array.isArray(server.readIds) ? server.readIds.filter((id) => typeof id === 'string' && id) : [];
    const serverSeen = finiteOrNull(toMs(server.lastSeenAt));
    sync.serverIds = new Set(ids);
    sync.serverSeenAt = serverSeen;

    const now = Date.now();
    // Server-only ids get the floor stamp and only fill free room under the 500
    // cap, so they never push a real local mark out (items still in the feed
    // are re-stamped by the hook).
    const floor = now - READ_MARK_FLOOR_MS;
    const lastSeenAt = laterOf(snapshot.lastSeenAt, serverSeen);
    if (snapshot.state) {
      // Only into free room: a local mark older than the floor (30-60 days) would
      // otherwise lose the 500 cap to a server-only id and turn its item unread.
      const kept = pruneReadState(snapshot.state, now);
      const read = { ...kept.read };
      let room = READ_MAX_ENTRIES - Object.keys(read).length;
      let added = 0;
      ids.forEach((id) => {
        if (room > 0 && !read[id]) {
          read[id] = floor;
          added += 1;
          room -= 1;
        }
      });
      if (added || lastSeenAt !== snapshot.lastSeenAt) {
        set(pruneReadState({ ...kept, read }, now), { lastSeenAt, local: false });
      }
      return;
    }
    // A phone with no read state for this user (new install, first use here):
    // take the server's instead of the baseline. Items at or before the
    // server's lastSeenAt, and never less than the usual 48 h baseline, count
    // as read (coverSeen), so this is never noisier than a first baseline.
    const read = {};
    ids.forEach((id) => { read[id] = floor; });
    if (pendingMarks) Object.assign(read, pendingMarks);
    pendingMarks = null;
    sync.coverSeenAt = laterOf(serverSeen, now - BASELINE_WINDOW_MS);
    set(pruneReadState({ v: 1, baselineAt: now, read }, now), {
      lastSeenAt: laterOf(lastSeenAt, now - BASELINE_WINDOW_MS),
      local: false,
    });
  };

  const settle = () => {
    if (sync.settleTimer) {
      clearTimeout(sync.settleTimer);
      sync.settleTimer = null;
    }
    if (!snapshot.synced) publish({ synced: true });
  };

  const pull = ({ force = false } = {}) => {
    if (!snapshot.loaded) return Promise.resolve();
    if (!transport || !isActive()) {
      settle();
      return Promise.resolve();
    }
    if (sync.pulling) return sync.pulling;
    const now = Date.now();
    const gap = sync.status === 'unsupported' ? UNSUPPORTED_RECHECK_MS : PULL_MIN_INTERVAL_MS;
    if (!force && sync.lastPullAt && now - sync.lastPullAt < gap) return Promise.resolve();
    sync.lastPullAt = now;
    sync.pulling = Promise.resolve()
      .then(() => transport.get())
      .then((res) => {
        // Signed out or switched accounts meanwhile: not this store's data.
        if (!isActive() || (res && res.userId != null && String(res.userId) !== userId)) return;
        if (!res || res.supported !== true) {
          sync.status = res && res.supported === false ? 'unsupported' : sync.status;
          return;
        }
        sync.status = 'ready';
        applyServer(res.state || null);
        // Whatever this phone has and the server doesn't (marks made offline or
        // before the migration) goes up now.
        if (unsyncedIds().length || (snapshot.lastSeenAt != null && snapshot.lastSeenAt !== sync.serverSeenAt)) {
          schedulePush();
        }
      })
      .catch(() => {
        if (sync.status === 'unknown') sync.status = 'offline';
      })
      .then(() => {
        sync.pulling = null;
        settle();
      });
    return sync.pulling;
  };

  const startSync = () => {
    if (!transport) {
      settle();
      return;
    }
    if (!snapshot.synced && !sync.settleTimer) {
      // Never hold the first baseline back for long (slow network).
      sync.settleTimer = setTimeout(() => {
        sync.settleTimer = null;
        settle();
      }, SYNC_SETTLE_MS);
    }
    pull();
  };

  const load = () => {
    if (loadStarted) return;
    loadStarted = true;
    Promise.resolve()
      .then(() => AsyncStorage.getItem(readStateKey(userId)))
      .catch(() => null)
      .then((raw) => {
        let state = raw ? parseReadState(raw) : null;
        let lastSeenAt = null;
        if (state) {
          try {
            lastSeenAt = finiteOrNull(JSON.parse(raw).lastSeenAt);
          } catch (_e) {
            lastSeenAt = null;
          }
        }
        let changed = false;
        if (state && pendingMarks) {
          // Marks made while loading win; keep the stored ones too.
          state = pruneReadState({ ...state, read: { ...state.read, ...pendingMarks } }, Date.now());
          pendingMarks = null;
          write(state, lastSeenAt);
          changed = true;
        }
        snapshot = { ...snapshot, loaded: true, state, lastSeenAt };
        emit();
        if (changed) schedulePush();
        startSync();
      });
  };

  const mark = (next, lastSeenAt = snapshot.lastSeenAt) => {
    if (snapshot.loaded && snapshot.state) {
      set(next(snapshot.state), { lastSeenAt });
      return;
    }
    // No state yet: nothing shows unread, so nothing visible changes.
    pendingMarks = next(pendingMarks ? { v: 1, baselineAt: 0, read: pendingMarks } : null).read;
  };

  return {
    subscribe(fn) {
      listeners.add(fn);
      load();
      return () => listeners.delete(fn);
    },
    getSnapshot() {
      return snapshot;
    },
    load,
    /**
     * First read state for this user (only when none exists yet, after loading
     * and after the first server pull settled).
     */
    ensureBaseline(items, now = Date.now()) {
      if (!snapshot.loaded || snapshot.state) return false;
      if (transport && !snapshot.synced) return false;
      const base = baselineReadState(items, now);
      if (pendingMarks) base.read = { ...base.read, ...pendingMarks };
      pendingMarks = null;
      // Everything older than the baseline window counts as seen (for the user's other devices).
      set(pruneReadState(base, now), { lastSeenAt: laterOf(snapshot.lastSeenAt, now - BASELINE_WINDOW_MS) });
      return true;
    },
    /**
     * After adopting another device's state: mark the server items at or
     * before its lastSeenAt as read. Returns true when something changed.
     */
    coverSeen(items, now = Date.now()) {
      const cutoff = sync.coverSeenAt;
      if (cutoff == null || !snapshot.state || !Array.isArray(items)) return false;
      const read = snapshot.state.read || {};
      const covered = items.filter((it) => {
        if (!it || !it.id || read[it.id] || it.source === 'device' || isDeviceOnlyId(it.id)) return false;
        const at = toMs(it.atMs ?? it.at);
        return Number.isFinite(at) && at <= cutoff;
      });
      if (!covered.length) return false;
      set(markReadState(snapshot.state, covered, now));
      return true;
    },
    markRead(itemsOrIds, now = Date.now()) {
      mark((state) => markReadState(state, itemsOrIds, now));
    },
    markAllRead(items, now = Date.now()) {
      // "Seen up to" the newest server item that was marked (device items are this phone's own).
      let newest = null;
      (Array.isArray(items) ? items : []).forEach((it) => {
        if (!it || it.source === 'device' || isDeviceOnlyId(it.id)) return;
        const at = toMs(it.atMs ?? it.at);
        if (Number.isFinite(at)) newest = laterOf(newest, Math.min(at, now));
      });
      mark((state) => markAllReadState(state, items, now), laterOf(snapshot.lastSeenAt, newest));
    },
    /** Pull the server copy (throttled unless forced). */
    sync(opts) {
      if (!loadStarted) load();
      return pull(opts);
    },
    /** Send pending changes now (app going to the background). */
    flush() {
      if (sync.timer) return push();
      return sync.pushing || Promise.resolve();
    },
    /** Tests / diagnostics. */
    syncStatus() {
      return { status: sync.status, serverIds: sync.serverIds.size, pending: !!sync.timer, coverSeenAt: sync.coverSeenAt };
    },
  };
}

/** The store of one user (created on first use). */
export function getReadStore(userId) {
  const id = String(userId);
  let s = stores.get(id);
  if (!s) {
    s = createStore(id);
    stores.set(id, s);
  }
  return s;
}

/** App going to the background: push pending changes of the signed-in user now. */
export function flushReadSync() {
  const id = currentUserId();
  const s = id ? stores.get(id) : null;
  return s ? s.flush() : Promise.resolve();
}

/** App back in the foreground: pull the signed-in user's server copy (throttled). */
export function resumeReadSync() {
  const id = currentUserId();
  const s = id ? stores.get(id) : null;
  return s ? s.sync() : Promise.resolve();
}

const noopUnsubscribe = () => {};
export const signedOutSnapshot = () => SIGNED_OUT;
export const subscribeNothing = () => noopUnsubscribe;
