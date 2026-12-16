/**
 * Per-user throttle for "skip the cache" requests (in memory, single process).
 *
 *   const throttle = createFreshThrottle({ intervalMs: 5000 });
 *   if (throttle.allow(userId)) { ...rebuild... } else { ...serve the cached result... }
 *
 * allow() returns true at most once per `intervalMs` per id and records the
 * time only when it returns true (a refused call does not extend the window).
 * Old entries are dropped as new ones arrive, and at most `maxEntries` are kept.
 */
const createFreshThrottle = ({ intervalMs = 5000, maxEntries = 5000 } = {}) => {
  const last = new Map(); // id -> ms of the last allowed call (Map order = oldest first)

  const prune = (now) => {
    for (const [id, at] of last) {
      if (last.size <= maxEntries && now - at < intervalMs) break;
      last.delete(id);
    }
  };

  const allow = (id, now = Date.now()) => {
    const key = String(id);
    const prev = last.get(key);
    // A clock that went backwards (prev in the future) does not block.
    if (prev !== undefined && now >= prev && now - prev < intervalMs) return false;
    last.delete(key); // re-insert so the Map stays ordered by time
    last.set(key, now);
    prune(now);
    return true;
  };

  return { allow, size: () => last.size, clear: () => last.clear() };
};

module.exports = { createFreshThrottle };
