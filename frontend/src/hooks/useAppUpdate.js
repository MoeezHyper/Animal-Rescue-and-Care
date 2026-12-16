// The in-app updater's state for React (services/appUpdate.js).
//   const update = useAppUpdate();  // { enabled, phase, checking, manifest, progress, error, ... }
import { useSyncExternalStore } from "react";
import { getState, subscribe } from "../services/appUpdate";

export function useAppUpdate() {
  return useSyncExternalStore(subscribe, getState, getState);
}

export default useAppUpdate;
