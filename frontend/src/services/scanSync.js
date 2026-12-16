// The app's background save queue (see services/scanQueue.js for the logic).
//
// Wires the queue to AsyncStorage, expo-file-system (a copy of each scanned
// file in the app's document directory), the upload API calls, AppState and
// the signed-in user (AuthContext calls setUser), and offers React hooks for
// the screens: save status of one scan, and the pending scans for history lists.
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Directory, File, Paths } from "expo-file-system";
import { aiApi, ocrApi } from "../api/index";
import { API_BASE_URL, addNetworkSuccessListener } from "../api/axiosClient";
import { invalidateAICache, invalidatePetsCache } from "../utils/petHealthCache";
import {
  createScanQueue,
  describeSaveState,
  toPendingPrediction,
  toPendingRecord,
} from "./scanQueue";

export { describeSaveState, toPendingPrediction, toPendingRecord };

/** Endpoint keys a queued scan can be uploaded to. */
export const UPLOADERS = {
  "ai/breed/cat": aiApi.detectCatBreed,
  "ai/breed/dog": aiApi.detectDogBreed,
  "ai/eye-disease/cat": aiApi.detectCatEyeDisease,
  "ai/eye-disease/dog": aiApi.detectDogEyeDisease,
  "ai/emotion/cat": aiApi.detectCatEmotion,
  "ai/emotion/dog": aiApi.detectDogEmotion,
  "ocr/upload": ocrApi.upload,
};

const QUEUE_DIR = "scan-queue";

const extOf = (name = "") => {
  const m = /\.([a-z0-9]{1,8})$/i.exec(String(name).split("?")[0]);
  return m ? `.${m[1].toLowerCase()}` : "";
};

// Copies live in documents/scan-queue/<client id>.<ext>; the picker's and the
// recorder's cache files can be cleared by the OS at any time.
const files = {
  persist(uri, id, name) {
    const dir = new Directory(Paths.document, QUEUE_DIR);
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    const dest = new File(dir, `${id}${extOf(name) || extOf(uri)}`);
    if (dest.exists) dest.delete();
    new File(uri).copy(dest);
    return { uri: dest.uri, size: dest.size };
  },
  remove(uri) {
    const f = new File(uri);
    if (f.exists) f.delete();
  },
  exists(uri) {
    return new File(uri).exists;
  },
  // A stored copy's uri in the current app container (iOS changes the
  // container path when the app is updated; the file moves with it).
  resolve(uri) {
    const m = /\/scan-queue\/([^/?#]+)$/.exec(String(uri || ""));
    if (!m) return uri;
    return new File(new Directory(Paths.document, QUEUE_DIR), m[1]).uri;
  },
  // The copies on disk, for cleaning up ones no queued scan refers to.
  list() {
    const dir = new Directory(Paths.document, QUEUE_DIR);
    if (!dir.exists) return [];
    return dir.list()
      .filter((item) => item instanceof File)
      .map((f) => ({ name: f.name, uri: f.uri }));
  },
};

// What the screens invalidated themselves when the save was synchronous.
const onSaved = async (entry) => {
  if (entry.kind !== "ai") return;
  const jobs = [invalidateAICache(entry.fields?.pet_id)];
  // The backend copies a detected breed onto the pet record.
  if (entry.endpoint.startsWith("ai/breed/") && entry.fields?.pet_id) jobs.push(invalidatePetsCache());
  await Promise.all(jobs).catch(() => {});
};

// "Is the backend reachable?" — the liveness route (no auth, no database),
// used while scans wait because the phone was offline (there is no NetInfo).
const HEALTH_URL = `${String(API_BASE_URL).replace(/\/api\/?$/, "")}/health`;
const probe = async () => {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
  try {
    const res = await fetch(HEALTH_URL, { method: "GET", signal: controller?.signal, headers: { "Cache-Control": "no-store" } });
    return res.ok;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export const scanSync = createScanQueue({
  storage: AsyncStorage,
  files,
  uploaders: UPLOADERS,
  onSaved,
  probe,
  log: (...args) => {
    if (__DEV__) console.log(...args);
  },
});

scanSync.init();
scanSync.setAppActive(AppState.currentState !== "background");
AppState.addEventListener("change", (state) => {
  // 'inactive' (iOS app switcher) keeps the current schedule.
  if (state === "active") scanSync.setAppActive(true);
  else if (state === "background") scanSync.setAppActive(false);
});
addNetworkSuccessListener(() => scanSync.nudge());

/**
 * `background` option for runDeviceFirst: queue the upload instead of waiting
 * for it. null when nobody is signed in (the screen then saves synchronously).
 *
 *   background: backgroundSaver({ endpoint: "ai/breed/dog", fileField: "image",
 *     file: { uri, name, type }, fields: { pet_id }, meta: { predictionType: "breed_dog" } })
 */
export const backgroundSaver = ({ endpoint, kind = "ai", fileField, file, fields, resultField = "device_result", meta }) => {
  if (!scanSync.canEnqueue() || !UPLOADERS[endpoint]) return null;
  return {
    enqueue: (payload) => scanSync.enqueue({ kind, endpoint, fileField, file, fields, resultField, payload, meta }),
  };
};

// ─── hooks ────────────────────────────────────────────────────────────────────
const subscribe = (onChange) => scanSync.subscribe(onChange);
const getSnapshot = () => scanSync.getSnapshot();

/** Every queued scan (all users; newest first). Re-renders on any change. */
export function useScanQueueSnapshot() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Queued scans of the signed-in user for a history list.
 * filter: { kind: 'ai' | 'ocr', petId }
 */
export function usePendingScans({ kind, petId } = {}) {
  const snapshot = useScanQueueSnapshot();
  const user = scanSync.getUser();
  return useMemo(
    () => snapshot.filter((e) => e.userId === user
      && (!kind || e.kind === kind)
      && (!petId || e.fields?.pet_id === String(petId))),
    [snapshot, user, kind, petId],
  );
}

/** Pending AI scans shaped like /ai/predictions rows (see toPendingPrediction). */
export function usePendingPredictions(petId) {
  const pending = usePendingScans({ kind: "ai", petId });
  return useMemo(() => pending.map(toPendingPrediction), [pending]);
}

/**
 * Save status of one queued scan (id from runDeviceFirst's `save`).
 * Returns { state, entry, outcome, message, retry, discard } where state is
 * saving | offline | auth | failed | saved | dropped | discarded | null.
 */
export function useScanSaveStatus(id) {
  // The snapshot changes on every queue event, which also covers outcomes.
  const snapshot = useScanQueueSnapshot();
  const entry = id ? snapshot.find((e) => e.id === id) || null : null;
  const outcome = id && !entry ? scanSync.getOutcome(id) : null;
  const state = id ? describeSaveState(entry, outcome) : null;
  const message = outcome?.message || entry?.lastError?.message || null;
  const retry = useCallback(() => (id ? scanSync.retry(id) : false), [id]);
  const discard = useCallback(() => (id ? scanSync.discard(id) : false), [id]);
  return { state, entry, outcome, message, retry, discard };
}

export default scanSync;
