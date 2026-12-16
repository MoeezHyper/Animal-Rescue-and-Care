// The in-app Notifications inbox: server feed (GET /api/notifications, cached
// per user by queryCache) + this phone's queued scans, with read state kept on
// the phone and synced across the user's devices (utils/notificationReadStore.js,
// GET/PUT /api/notifications/read-state; local only while the server doesn't
// support it or can't be reached).
//
//   const { items, unreadCount, markRead, markAllRead, refresh } = useNotificationInbox({ poll: true });
//
// poll: refetch every minute while the host screen is focused and the app is
// in the foreground (the bell on the dashboards and the inbox screen). Frozen
// tabs blur, so polling stops there. Nothing runs while signed out. After a
// 429 the poll and the foreground refetch wait out Retry-After; polls and the
// read-state sync are background requests (never toasted, see utils/rateLimit).
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useAuth } from '../context/AuthContext';
import { notificationApi } from '../api/index';
import { usePendingScans } from '../services/scanSync';
import { useCachedQuery } from './useCachedQuery';
import { qk, TTL } from '../utils/queryKeys';
import { getQueryCacheScope, getQueryEntry } from '../utils/queryCache';
import {
  applyReadState,
  countUnread,
  createFreshGate,
  deviceItemsFromScans,
  mergeInbox,
  shouldPollTick,
  shouldRefetchOnResume,
  staleReadMarks,
} from '../utils/notificationInbox';
import {
  flushReadSync,
  getReadStore,
  resumeReadSync,
  setReadSyncTransport,
  signedOutSnapshot,
  subscribeNothing,
} from '../utils/notificationReadStore';

const POLL_MS = 60_000;
// Back in the foreground: refetch when the feed is older than this.
const RESUME_STALE_MS = 30_000;
// Background work: a 429 is never toasted and holds similar requests back.
const BACKGROUND = Object.freeze({ background: true });
const EMPTY = Object.freeze([]);
// fresh=1 on pull-to-refresh and on the first fetch after the user's own action
// (an invalidation of ['notifications']); shared by every mounted copy of the hook.
const freshGate = createFreshGate();

// Read-state sync with the server, for whoever is signed in right now (the
// query cache scope is switched synchronously with the auth header, so a
// request never goes out for one user with another user's token).
setReadSyncTransport({
  currentUserId: () => {
    const scope = getQueryCacheScope();
    return scope && scope !== 'anon' ? scope : null;
  },
  get: () => notificationApi.getReadState(BACKGROUND).then((r) => r.data),
  put: (body) => notificationApi.putReadState(body, BACKGROUND).then((r) => r.data),
});
// Pending read marks go up when the app leaves the foreground; coming back
// pulls what the user's other devices marked (both throttled / no-ops when idle).
// (One listener per app: a reloaded module replaces the previous one.)
if (AppState && typeof AppState.addEventListener === 'function') {
  const previous = globalThis.__notifReadSyncAppState;
  if (previous && typeof previous.remove === 'function') previous.remove();
  globalThis.__notifReadSyncAppState = AppState.addEventListener('change', (state) => {
    if (state === 'active') resumeReadSync();
    else if (state === 'background' || state === 'inactive') flushReadSync();
  });
}

export function useNotificationInbox({ poll = false } = {}) {
  const { user } = useAuth();
  const userId = user?.id ? String(user.id) : null;
  const enabled = !!userId;

  // refresh() asks the server to skip its short cache (pull-to-refresh), and so
  // does the first fetch after an invalidation (the user's own action).
  const forceRef = useRef(false);
  const fetcher = useCallback(() => {
    const force = forceRef.current;
    forceRef.current = false;
    const fresh = freshGate.begin({ force, invalidation: getQueryEntry(qk.notifications()).invalidation });
    // Only pull-to-refresh is the user's own request; polls and focus fetches are background.
    return notificationApi.list(fresh ? { fresh: 1 } : undefined, force ? undefined : BACKGROUND).then((r) => ({
      items: r.data?.items || [],
      server_time: r.data?.server_time || null,
      warnings: r.data?.warnings || [],
    }));
  }, []);

  const query = useCachedQuery(qk.notifications(), fetcher, { ttl: TTL.notifications, enabled });

  // Queued scans of the signed-in user (already filtered by scanSync).
  const scans = usePendingScans({});
  const deviceItems = useMemo(
    () => (enabled ? deviceItemsFromScans(scans, { now: Date.now() }) : EMPTY),
    [enabled, scans],
  );

  const store = userId ? getReadStore(userId) : null;
  const subscribe = useCallback((fn) => (store ? store.subscribe(fn) : subscribeNothing(fn)), [store]);
  const getSnapshot = useCallback(() => (store ? store.getSnapshot() : signedOutSnapshot()), [store]);
  const readSnap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  // Pull the server copy when this user's inbox is first used here, and again
  // on later mounts (throttled inside the store).
  useEffect(() => {
    if (store) store.sync();
  }, [store]);

  const serverItems = enabled && query.data?.items ? query.data.items : EMPTY;
  const merged = useMemo(() => mergeInbox(serverItems, deviceItems), [serverItems, deviceItems]);
  const items = useMemo(() => applyReadState(merged, readSnap.state), [merged, readSnap.state]);
  const unreadCount = useMemo(() => countUnread(merged, readSnap.state), [merged, readSnap.state]);

  // First feed for a user with no stored read state: older items count as read.
  // Waits for the first server pull (or its timeout): another device's state wins over the baseline.
  const { hasData } = query;
  useEffect(() => {
    if (store && hasData && readSnap.loaded && readSnap.synced && !readSnap.state) store.ensureBaseline(merged, Date.now());
  }, [store, hasData, readSnap.loaded, readSnap.synced, readSnap.state, merged]);

  // State adopted from another device: what it had seen (up to its lastSeenAt) is read here too.
  useEffect(() => {
    if (store && readSnap.state) store.coverSeen(merged, Date.now());
  }, [store, readSnap.state, merged]);

  // Read items that stay in the feed for weeks (a long-overdue vaccine) get
  // their mark re-stamped before the 60-day prune could turn them unread.
  useEffect(() => {
    if (!store || !readSnap.loaded || !readSnap.state) return;
    const now = Date.now();
    const stale = staleReadMarks(merged, readSnap.state, now);
    if (stale.length) store.markRead(stale, now);
  }, [store, readSnap.loaded, readSnap.state, merged]);

  const mergedRef = useRef(merged);
  mergedRef.current = merged;
  const markRead = useCallback(
    (ids) => {
      if (!store) return;
      const list = Array.isArray(ids) ? ids : [ids];
      const byId = new Map(mergedRef.current.map((it) => [it.id, it]));
      store.markRead(list.map((id) => byId.get(id) || id), Date.now());
    },
    [store],
  );
  const markAllRead = useCallback(() => {
    if (store) store.markAllRead(mergedRef.current, Date.now());
  }, [store]);

  const { refresh: queryRefresh, refetch } = query;
  // Covers the wait for a running poll too, so the spinner doesn't blink.
  const [pulling, setPulling] = useState(false);
  const refresh = useCallback(async () => {
    setPulling(true);
    try {
      // A cached poll already running would be joined (no fresh=1): let it
      // finish, then ask for fresh data.
      if (getQueryEntry(qk.notifications()).fetching && !freshGate.inFlightFresh) await refetch();
      forceRef.current = true;
      // Pull-to-refresh also picks up what was marked read on other devices.
      if (store) store.sync({ force: true });
      await queryRefresh();
    } finally {
      // Not consumed if the refresh joined a fetch: don't leak into the next poll.
      forceRef.current = false;
      setPulling(false);
    }
  }, [queryRefresh, refetch, store]);

  // ── polling ──
  const refetchRef = useRef(refetch);
  refetchRef.current = refetch;
  const updatedAtRef = useRef(query.updatedAt);
  updatedAtRef.current = query.updatedAt;
  const failingRef = useRef(false);
  failingRef.current = !!query.error;

  useFocusEffect(
    useCallback(() => {
      if (!poll || !enabled) return undefined;
      let ticks = 0;
      const timer = setInterval(() => {
        if (AppState.currentState !== 'active') return;
        ticks += 1;
        const { retryAt } = getQueryEntry(qk.notifications());
        if (!shouldPollTick({ ticks, failing: failingRef.current, retryAt, now: Date.now() })) return;
        refetchRef.current();
      }, POLL_MS);
      const sub = AppState.addEventListener('change', (state) => {
        if (state !== 'active') return;
        const { retryAt } = getQueryEntry(qk.notifications());
        if (shouldRefetchOnResume({ updatedAt: updatedAtRef.current, staleMs: RESUME_STALE_MS, retryAt, now: Date.now() })) {
          refetchRef.current();
        }
      });
      return () => {
        clearInterval(timer);
        sub.remove();
      };
    }, [poll, enabled, userId]),
  );

  return {
    items,
    unreadCount: enabled ? unreadCount : 0,
    loading: enabled && query.loading,
    hasData: enabled && query.hasData,
    error: enabled ? query.error : null,
    warnings: (enabled && query.data?.warnings) || EMPTY,
    refreshing: query.refreshing || pulling,
    refresh,
    markRead,
    markAllRead,
    updatedAt: query.updatedAt,
  };
}

export default useNotificationInbox;
