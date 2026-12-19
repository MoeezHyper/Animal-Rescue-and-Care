// On-device AI: availability, model keep-alive and the screen prewarm hook.
//
// The models themselves live in src/ondevice (native module + JS pipelines).
// That layer is loaded lazily, on first use, so app start-up doesn't pay for
// parsing the bundled model metadata, and a build without the native module
// (Expo Go, web) simply reports "not available".
import { useEffect } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useIsFocused } from "@react-navigation/native";

let onDeviceModule; // undefined = not loaded yet, null = failed to load

/** The src/ondevice API, or null when it can't be loaded on this build. */
export const loadOnDevice = () => {
  if (onDeviceModule === undefined) {
    try {
      // eslint-disable-next-line global-require
      onDeviceModule = require("../ondevice");
    } catch (err) {
      if (__DEV__) console.warn("[ondevice] could not load the on-device AI layer:", err?.message || err);
      onDeviceModule = null;
    }
  }
  return onDeviceModule;
};

/**
 * Run `task` (a photo / file picker or the camera) while keeping the loaded
 * on-device models: those open another app, which sends this one to the
 * background, where the models are normally unloaded. Without this, every
 * scan picked from the gallery would reload its models first.
 * Does nothing extra when the on-device layer hasn't been loaded yet.
 */
export const keepModelsWhile = async (task) => {
  let release = null;
  try {
    release = onDeviceModule?.holdModels?.() || null;
  } catch {
    release = null;
  }
  try {
    return await task();
  } finally {
    if (typeof release === "function") release();
  }
};

/**
 * Get an AI scan screen ready while the user is still choosing what to scan:
 * while the screen is focused, its models / OCR engines are loaded in the
 * background, and once `uri` is set (a photo, recording or document has been
 * picked) the scan itself is computed ahead of time, so the scan button shows
 * the result at once. The button's normal call returns that same computation
 * (src/ondevice/index.js prewarm); nothing changes in the result.
 * Losing focus, or picking another file, cancels the work in progress.
 * Does nothing when on-device AI is unsupported on this build/device.
 *
 *   useOnDevicePrewarm({ feature: "breed", species: petType, uri: imageUri });
 *
 * feature: "breed" | "eye" | "emotion" | "document". species / mimeType /
 * dateOrder (document: "mdy" or "dmy"): the exact values the screen's scan passes. enabled: false pauses it (e.g. while
 * another tab of the screen is shown).
 */
export function useOnDevicePrewarm({ feature, species, uri, mimeType, dateOrder, enabled = true } = {}) {
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused || !enabled || !feature) return undefined;
    let cancel = null;
    let stopped = false;
    shouldRunOnDevice()
      .then((ok) => {
        if (!ok || stopped) return;
        const result = loadOnDevice()?.prewarm?.({ feature, species, uri: uri || undefined, mimeType, dateOrder });
        cancel = typeof result === "function" ? result : null;
      })
      .catch(() => {});
    return () => {
      stopped = true;
      if (cancel) {
        try {
          cancel();
        } catch {
          // best effort
        }
      }
    };
  }, [focused, enabled, feature, species, uri, mimeType, dateOrder]);
}

/** True when this build can run the AI models on the phone. */
export const isOnDeviceAiSupported = () => {
  try {
    return Boolean(loadOnDevice()?.isOnDeviceAvailable?.());
  } catch {
    return false;
  }
};

// ─── Always on ───────────────────────────────────────────────────────────────
// On-device AI is not a user setting: every scan tries the phone first and
// runDeviceFirst (src/api) falls back to the server by itself when this build
// or device can't run the model. Earlier builds stored a "Run AI on this
// device" switch under this key; it is ignored and removed once.
const LEGACY_SETTING_KEY = "settings:onDeviceAi";
let legacyPurged = false;
const purgeLegacySetting = () => {
  if (legacyPurged) return;
  legacyPurged = true;
  try {
    Promise.resolve(AsyncStorage.removeItem(LEGACY_SETTING_KEY)).catch(() => {});
  } catch {
    // best effort
  }
};

/** True when a scan should try the phone first: whenever this build/device supports it. */
export const shouldRunOnDevice = async () => {
  purgeLegacySetting();
  return isOnDeviceAiSupported();
};
