import { useEffect, useRef } from 'react';
import { useToast } from '../ui/Toast';

// When a refresh fails but cached data is still on screen, the screen keeps
// showing that data. This tells the user once per failure that what they see
// may be out of date, instead of failing silently.
export function useStaleErrorToast(error, hasData, message = "Couldn't refresh — showing saved data.") {
  const toast = useToast();
  const lastShown = useRef(null);
  useEffect(() => {
    if (error && hasData && lastShown.current !== error) {
      lastShown.current = error;
      toast.error(message);
    }
    if (!error) lastShown.current = null;
  }, [error, hasData, message, toast]);
}

export default useStaleErrorToast;
