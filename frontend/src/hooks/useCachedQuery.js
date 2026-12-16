import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import {
  DEFAULT_TTL_MS,
  ensureQuery,
  getQueryEntry,
  retryDelayOf,
  serializeKey,
  setQueryData,
  subscribeQuery,
} from '../utils/queryCache';

const DISABLED = Object.freeze({ data: undefined, hasData: false, updatedAt: 0, error: null, fetching: false, invalidation: 0 });
const noopUnsubscribe = () => {};

/**
 * Stale-while-revalidate data for a screen (see utils/queryCache.js).
 *
 *   const { data, error, loading, refreshing, refresh } =
 *     useCachedQuery(['vets', q], () => vetApi.list(q).then((r) => r.data.vets || []), { ttl: 120_000 });
 *
 * - Shows cached data (memory, then AsyncStorage) immediately.
 * - Fetches on mount / key change / screen focus only when the entry is older
 *   than `ttl`, and again whenever the key is invalidated after a mutation.
 * - `refresh()` always refetches (pull-to-refresh, retry).
 * - State is per key, so a slow response for an old key (e.g. the previous
 *   pet) can never overwrite the data shown for the current key.
 *
 * `keepPreviousData: true` keeps showing the last key's data while a new key
 * (e.g. a new search term) loads for the first time.
 *
 * Pass `key = null` or `enabled: false` to skip.
 * `fetcher` must resolve to plain data (not the axios response).
 */
export function useCachedQuery(
  key,
  fetcher,
  { ttl = DEFAULT_TTL_MS, enabled = true, persist = true, keepPreviousData = false } = {},
) {
  const keyStr = enabled && key != null ? serializeKey(key) : null;

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const optsRef = useRef({ ttl, persist });
  optsRef.current = { ttl, persist };
  const focusedRef = useRef(false);
  const mountedRef = useRef(true);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // A serialised key used as a single-part key maps to itself.
  const subscribe = useCallback(
    (onChange) => (keyStr == null ? noopUnsubscribe : subscribeQuery(keyStr, onChange)),
    [keyStr],
  );
  const getSnapshot = useCallback(() => (keyStr == null ? DISABLED : getQueryEntry(keyStr)), [keyStr]);
  const entry = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const run = useCallback(
    (force) => {
      if (keyStr == null) return Promise.resolve(undefined);
      // Capture the fetcher that belongs to this key now — the ref may point
      // to a newer key's fetcher by the time an awaited hydrate finishes.
      const fn = fetcherRef.current;
      const { ttl: t, persist: p } = optsRef.current;
      return ensureQuery(keyStr, () => fn(), { ttl: t, force, persist: p });
    },
    [keyStr],
  );

  // Mount, key change and every focus: refetch only when stale.
  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      run(false).catch(() => {});
      return () => { focusedRef.current = false; };
    }, [run]),
  );

  // Invalidated after a mutation while this screen is visible → refetch now.
  // (When it isn't, the focus effect above refetches on return.) While a 429's
  // Retry-After is still running that refetch serves the cached data, so it is
  // tried once more when the wait is over (never sooner, and only once).
  const { invalidation } = entry;
  const lastInvalidation = useRef(invalidation);
  useEffect(() => {
    const bumped = invalidation > lastInvalidation.current;
    // Also follows resets (key change, logout wipe) without refetching for them.
    lastInvalidation.current = invalidation;
    if (!bumped || !focusedRef.current) return undefined;
    run(false).catch(() => {});
    const wait = keyStr == null ? 0 : retryDelayOf(keyStr);
    if (!wait) return undefined;
    const timer = setTimeout(() => {
      if (focusedRef.current && mountedRef.current) run(false).catch(() => {});
    }, wait + 50);
    return () => clearTimeout(timer);
  }, [invalidation, run, keyStr]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await run(true);
    } catch (_e) {
      // Exposed through `error`.
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  }, [run]);

  // Background refetch without the pull-to-refresh spinner (after a mutation).
  const refetch = useCallback(() => run(true).catch(() => undefined), [run]);

  const setData = useCallback(
    (updater) => {
      if (keyStr != null) setQueryData(keyStr, updater, { persist: optsRef.current.persist });
    },
    [keyStr],
  );

  const previousData = useRef(undefined);
  if (entry.hasData) previousData.current = entry.data;
  const showPrevious = keepPreviousData && !entry.hasData && previousData.current !== undefined;

  return {
    data: entry.hasData ? entry.data : showPrevious ? previousData.current : undefined,
    hasData: entry.hasData,
    isPreviousData: showPrevious,
    error: entry.error,
    // First load: nothing to show yet and no error to show instead.
    loading: keyStr != null && !entry.hasData && !entry.error && !showPrevious,
    fetching: entry.fetching,
    refreshing,
    refresh,
    refetch,
    setData,
    updatedAt: entry.updatedAt,
  };
}

export default useCachedQuery;
