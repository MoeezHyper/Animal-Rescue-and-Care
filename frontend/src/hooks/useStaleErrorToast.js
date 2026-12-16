import { useEffect, useRef } from 'react';
import { useToast } from '../ui/Toast';
import { isRateLimited, shouldToastStaleError } from '../utils/rateLimit';

// Shared by every screen: a rate-limited refresh toasts at most once per 30 s.
let lastRateLimitToastAt = -Infinity;

// When a refresh fails but cached data is still on screen, the screen keeps
// showing that data. This tells the user once per failure that what they see
// may be out of date, instead of failing silently.
// A 429 ("slow down") from background work (polling, focus refetch flagged
// `background`) is never toasted; one from the user's own refresh shows the
// server's wait message instead, at most once per 30 s.
export function useStaleErrorToast(error, hasData, message = "Couldn't refresh — showing saved data.") {
  const toast = useToast();
  const lastShown = useRef(null);
  useEffect(() => {
    if (error && hasData && lastShown.current !== error) {
      lastShown.current = error;
      const now = Date.now();
      if (shouldToastStaleError(error, { userInitiated: !error.background, now, lastRateLimitToastAt })) {
        if (isRateLimited(error)) {
          lastRateLimitToastAt = now;
          toast.error(error.message || message);
        } else {
          toast.error(message);
        }
      }
    }
    if (!error) lastShown.current = null;
  }, [error, hasData, message, toast]);
}

export default useStaleErrorToast;
