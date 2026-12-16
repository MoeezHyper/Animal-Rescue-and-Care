// In-app updater (Android release builds): checks update.json of the latest
// GitHub release, downloads the APK with progress (resumable, also after an app
// restart), verifies size + SHA-256, pre-checks package / version / signing
// certificate, asks once for "Install unknown apps", and hands the APK to the
// system installer. Nothing is installed without the user tapping Install, and
// the system installer asks again.
//
// Enabled only when: Android, not __DEV__ (dev builds never prompt), and the
// app-updater native module is in the build. Everywhere else every export is a
// no-op and getState().enabled === false.
//
// The manifest URL defaults to the public repo's latest release; a build can
// point it elsewhere for testing with EXPO_PUBLIC_UPDATE_MANIFEST_URL.
//
// Pure rules live in ./appUpdateCore.js. UI: components/AppUpdateHost.jsx
// (banner + sheet), the Profile "App version" row (hooks/useAppUpdate.js).
import { AppState, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as LegacyFS from "expo-file-system/legacy";
import { Paths } from "expo-file-system";
import * as AppUpdater from "../../modules/app-updater";
import {
  DEFAULT_MANIFEST_URL,
  FETCH_TIMEOUT_MS,
  SNOOZE_MS,
  START_DELAY_MS,
  apkFileName,
  certMatches,
  classifyDownloadResult,
  compareVersions,
  errorMessage,
  isSnoozed,
  partFileName,
  requiredFreeBytes,
  shouldCheck,
  validateManifest,
  versionCodeOfFile,
} from "./appUpdateCore";

export const MANIFEST_URL = process.env.EXPO_PUBLIC_UPDATE_MANIFEST_URL || DEFAULT_MANIFEST_URL;
export const STORAGE_KEY = "appUpdate:v1";
const MAX_RESUMES = 3;

const computeEnabled = () => {
  try {
    return Platform.OS === "android" && !__DEV__ && Boolean(MANIFEST_URL) && AppUpdater.isAvailable();
  } catch {
    return false;
  }
};
const ENABLED = computeEnabled();
export const isEnabled = () => ENABLED;

const now = () => Date.now();
const updatesDir = () => (LegacyFS.cacheDirectory ? `${LegacyFS.cacheDirectory}updates/` : null);

// ─── Observable state (UI) ───────────────────────────────────────────────────
// phase: idle | upToDate | available | downloading | verifying | ready |
//        needsPermission | installing
let state = {
  enabled: ENABLED,
  phase: "idle",
  checking: false,
  manifest: null,
  mandatory: false,
  installed: null, // { versionCode, versionName, sdkInt }
  progress: null, // { written, total }
  partialBytes: 0, // bytes of an interrupted download (shown as "Resume")
  apkUri: null,
  error: null, // { kind, message, retryable }
  lastResult: null, // 'upToDate' | 'available' | 'unsupportedSdk' | 'error'
  snoozed: false,
  bannerHidden: false,
  sheetOpen: false,
  updatedTo: null, // versionName, once after an update was installed
};
const listeners = new Set();
const setState = (patch) => {
  state = { ...state, ...patch };
  listeners.forEach((fn) => {
    try {
      fn(state);
    } catch {
      // a listener must never break the updater
    }
  });
};
export const getState = () => state;
export const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

// ─── Persisted state ─────────────────────────────────────────────────────────
// { lastCheckAt, manifest, snoozedVersionCode, snoozeUntil,
//   download: { versionCode, sha256, partUri, apkUri, verified },
//   pendingInstall: { versionCode, versionName, at } }
let stored = {
  lastCheckAt: 0,
  manifest: null,
  snoozedVersionCode: null,
  snoozeUntil: 0,
  download: null,
  pendingInstall: null,
};
let storedPromise = null;
const loadStored = () => {
  if (!storedPromise) {
    storedPromise = Promise.resolve()
      .then(() => AsyncStorage.getItem(STORAGE_KEY))
      .then((raw) => {
        if (!raw) return;
        try {
          const j = JSON.parse(raw);
          if (j && typeof j === "object") stored = { ...stored, ...j };
        } catch {
          // corrupt: start fresh
        }
      })
      .catch(() => {});
  }
  return storedPromise;
};
const saveStored = async (patch) => {
  stored = { ...stored, ...patch };
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // in memory only for this session
  }
};

// ─── Small helpers ───────────────────────────────────────────────────────────
const readInstall = () => {
  try {
    const s = AppUpdater.getInstallState();
    return s && Number.isFinite(s.versionCode) ? s : null;
  } catch {
    return null;
  }
};
const installedOf = (inst) => (inst ? { versionCode: inst.versionCode, versionName: inst.versionName, sdkInt: inst.sdkInt } : null);

/** Size in bytes, or -1 when the file doesn't exist. */
const fileSize = async (uri) => {
  if (!uri) return -1;
  try {
    const info = await LegacyFS.getInfoAsync(uri);
    return info && info.exists ? Number(info.size) || 0 : -1;
  } catch {
    return -1;
  }
};
const deleteQuiet = async (uri) => {
  if (!uri) return;
  try {
    await LegacyFS.deleteAsync(uri, { idempotent: true });
  } catch {
    // best effort
  }
};
const freeBytes = () => {
  try {
    const n = Paths.availableDiskSpace;
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
};
const errorOf = (kind, extra = {}, retryable = true) => ({ kind, message: errorMessage(kind, extra), retryable });
const sameBuild = (a, b) => Boolean(a && b && a.versionCode === b.versionCode && a.sha256 === b.sha256);
const BUSY = ["downloading", "verifying", "installing"];

const fetchWithTimeout = async (url, options) => {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller?.signal });
  } finally {
    clearTimeout(timer);
  }
};

// ─── Start-up ────────────────────────────────────────────────────────────────
/**
 * After an update was installed (installed versionCode reached the pending one):
 * delete the downloaded files, clear the pending state, show "Updated to vX" once.
 * Also deletes any downloaded file that is not newer than the installed app.
 */
export const cleanupAfterUpdate = async () => {
  if (!ENABLED) return;
  await loadStored();
  const inst = readInstall();
  if (!inst) return;
  const installed = inst.versionCode;
  const patch = {};
  const dir = updatesDir();
  if (stored.pendingInstall && installed >= stored.pendingInstall.versionCode) {
    await deleteQuiet(dir);
    patch.download = null;
    patch.pendingInstall = null;
    setState({ updatedTo: inst.versionName || stored.pendingInstall.versionName || null });
  } else {
    if (dir) {
      let names = [];
      try {
        names = await LegacyFS.readDirectoryAsync(dir);
      } catch {
        names = [];
      }
      for (const name of names) {
        const vc = versionCodeOfFile(name);
        if (vc == null || vc <= installed) await deleteQuiet(dir + name);
      }
    }
    if (stored.download && stored.download.versionCode <= installed) patch.download = null;
    // An install that was started but not finished (cancelled, or the app was killed).
    if (stored.pendingInstall) patch.pendingInstall = null;
  }
  if (stored.manifest && stored.manifest.versionCode <= installed) patch.manifest = null;
  if (Object.keys(patch).length) await saveStored(patch);
};

/** Show what was known before the app was closed (a finished or partial download). */
const restoreFromStorage = async (inst) => {
  const m = stored.manifest;
  if (!m || !inst) return;
  const v = validateManifest(rawOf(m), { packageName: inst.packageName, manifestUrl: MANIFEST_URL });
  if (!v.ok) return;
  await applyManifest(v.manifest, inst, { manual: false, fromStorage: true });
};
// The stored manifest is the validated (normalised) one; re-validate it in its raw shape.
const rawOf = (m) => ({ schema: 1, ...m });

let initPromise = null;
let startTimer = null;
let appStateSub = null;

/** Called once by AppUpdateHost: restore, clean up, then check ~5 s later and on foreground. */
export const start = () => {
  if (!ENABLED) return Promise.resolve();
  if (!initPromise) {
    initPromise = (async () => {
      await loadStored();
      const inst = readInstall();
      setState({ installed: installedOf(inst) });
      await cleanupAfterUpdate();
      await restoreFromStorage(inst);
      if (!appStateSub && AppState?.addEventListener) {
        appStateSub = AppState.addEventListener("change", onAppState);
      }
      startTimer = setTimeout(() => {
        startTimer = null;
        checkForUpdate({ reason: "start" });
      }, START_DELAY_MS);
    })().catch(() => {});
  }
  return initPromise;
};

// ─── Check ───────────────────────────────────────────────────────────────────
let checkPromise = null;

/**
 * reason: 'start' | 'foreground' (throttled to every 6 h) | manual: true (always).
 * Resolves { status: 'disabled'|'throttled'|'upToDate'|'available'|'unsupportedSdk'|'error', ... }.
 * Automatic checks fail silently; a manual one marks the Profile row and returns the message. Never rejects.
 */
export const checkForUpdate = ({ manual = false, reason } = {}) => {
  if (!ENABLED) return Promise.resolve({ status: "disabled" });
  if (checkPromise) return checkPromise;
  const why = manual ? "manual" : reason || "foreground";
  checkPromise = runCheck(why, manual)
    .catch(() => checkFailed("unknown", manual))
    .finally(() => {
      checkPromise = null;
    });
  return checkPromise;
};

// A failed check only changes the Profile row (manual) and returns the message:
// the caller shows it; the banner is for download / install problems.
const checkFailed = (kind, manual) => {
  setState({ checking: false, ...(manual ? { lastResult: "error" } : {}) });
  return { status: "error", kind, message: errorMessage(kind, { manual: true }) };
};

const runCheck = async (why, manual) => {
  await loadStored();
  const t = now();
  if (!shouldCheck({ now: t, lastCheckAt: stored.lastCheckAt, reason: why })) return { status: "throttled" };
  const inst = readInstall();
  if (!inst) return checkFailed("unknown", manual);
  setState({ checking: true, installed: installedOf(inst) });

  let res;
  try {
    const sep = MANIFEST_URL.includes("?") ? "&" : "?";
    res = await fetchWithTimeout(`${MANIFEST_URL}${sep}t=${t}`, {
      method: "GET",
      headers: { "Cache-Control": "no-cache", Accept: "application/json" },
    });
  } catch {
    return checkFailed("offline", manual);
  }
  if (res.status === 404) {
    // No release published yet.
    await saveStored({ lastCheckAt: t });
    if (!BUSY.includes(state.phase)) setState({ phase: "upToDate" });
    setState({ checking: false, lastResult: "upToDate" });
    return { status: "upToDate", versionName: inst.versionName };
  }
  if (!res.ok) return checkFailed("http", manual);
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  const v = validateManifest(json, { packageName: inst.packageName, manifestUrl: MANIFEST_URL });
  if (!v.ok) return checkFailed("manifestInvalid", manual);
  await saveStored({ lastCheckAt: t, manifest: v.manifest });
  return applyManifest(v.manifest, inst, { manual });
};

const applyManifest = async (manifest, inst, { manual, fromStorage = false }) => {
  const installed = installedOf(inst);
  const kind = compareVersions(inst.versionCode, manifest, inst.sdkInt);
  if (kind === "none") {
    if (!BUSY.includes(state.phase)) {
      setState({ phase: "upToDate", manifest: null, mandatory: false, apkUri: null, partialBytes: 0, error: null });
    }
    setState({ checking: false, installed, lastResult: "upToDate" });
    return { status: "upToDate", versionName: inst.versionName };
  }
  if (kind === "unsupportedSdk") {
    setState({ checking: false, installed, lastResult: "unsupportedSdk" });
    return { status: "unsupportedSdk", message: errorMessage("unsupportedSdk") };
  }
  const mandatory = kind === "mandatory";

  // This exact build is already downloading / ready / being installed: keep that.
  if (sameBuild(state.manifest, manifest) && ["downloading", "verifying", "ready", "needsPermission", "installing"].includes(state.phase)) {
    setState({ checking: false, manifest, mandatory, installed, lastResult: "available", ...(manual ? { bannerHidden: false, snoozed: false } : {}) });
    return { status: "available", manifest };
  }
  // Busy with another (older) build: leave it alone, the next check picks this one up.
  if (BUSY.includes(state.phase)) {
    setState({ checking: false });
    return { status: "available", manifest: state.manifest };
  }

  // A different build than the one on disk: drop the old files.
  const dl = stored.download;
  if (dl && (dl.versionCode !== manifest.versionCode || dl.sha256 !== manifest.sha256)) {
    await deleteQuiet(dl.partUri);
    await deleteQuiet(dl.apkUri);
    await saveStored({ download: null });
  }
  let phase = "available";
  let apkUri = null;
  let partialBytes = 0;
  const cur = stored.download;
  if (cur && cur.versionCode === manifest.versionCode && cur.sha256 === manifest.sha256) {
    if (cur.verified && (await fileSize(cur.apkUri)) === manifest.size) {
      phase = "ready";
      apkUri = cur.apkUri;
    } else {
      partialBytes = Math.max(0, await fileSize(cur.partUri));
    }
  }
  const snoozed = !manual && isSnoozed(stored, manifest, now(), mandatory);
  setState({
    checking: false,
    phase,
    manifest,
    mandatory,
    installed,
    apkUri,
    partialBytes,
    progress: null,
    snoozed,
    bannerHidden: false,
    lastResult: "available",
    ...(fromStorage ? {} : { error: null }),
  });
  return { status: "available", manifest };
};

// ─── Download ────────────────────────────────────────────────────────────────
let downloadPromise = null;
let currentTask = null;
let cancelRequested = false;

const failDownload = async (kind, extra = {}, retryable = true) => {
  const dl = stored.download;
  const partialBytes = dl ? Math.max(0, await fileSize(dl.partUri)) : 0;
  setState({
    phase: state.apkUri ? "ready" : "available",
    progress: null,
    partialBytes,
    error: errorOf(kind, extra, retryable),
    bannerHidden: false,
  });
  return false;
};

/** Starts (or resumes) downloading the available update. Resolves true when it is ready to install. */
export const startDownload = () => {
  if (!ENABLED || !state.manifest) return Promise.resolve(false);
  if (downloadPromise) return downloadPromise;
  if (state.phase === "ready" && state.apkUri) return Promise.resolve(true);
  if (!["available", "upToDate", "idle"].includes(state.phase)) return Promise.resolve(false);
  downloadPromise = runDownload(state.manifest)
    .catch(() => failDownload("unknown"))
    .finally(() => {
      downloadPromise = null;
      currentTask = null;
    });
  return downloadPromise;
};

const runDownload = async (manifest) => {
  await loadStored();
  cancelRequested = false;
  const dir = updatesDir();
  if (!dir) return failDownload("unknown");
  const partName = partFileName(manifest);
  const apkName = apkFileName(manifest);
  const partUri = dir + partName;
  const apkUri = dir + apkName;
  setState({
    phase: "downloading",
    error: null,
    snoozed: false,
    bannerHidden: false,
    progress: { written: state.partialBytes || 0, total: manifest.size },
  });

  try {
    await LegacyFS.makeDirectoryAsync(dir, { intermediates: true });
  } catch {
    // already there
  }
  // Only this build's files may stay in the folder.
  try {
    const names = await LegacyFS.readDirectoryAsync(dir);
    for (const n of names) if (n !== partName && n !== apkName) await deleteQuiet(dir + n);
  } catch {
    // empty folder
  }

  let existing = Math.max(0, await fileSize(partUri));
  if (existing > manifest.size) {
    await deleteQuiet(partUri);
    existing = 0;
  }
  const need = requiredFreeBytes(manifest.size) - existing;
  const free = freeBytes();
  if (free != null && free < need) return failDownload("noSpace", { neededBytes: need - free });

  await saveStored({
    download: { versionCode: manifest.versionCode, sha256: manifest.sha256, partUri, apkUri, verified: false },
  });

  let checksumRetried = false;
  for (;;) {
    const outcome = await fetchToPart(manifest, partUri);
    if (outcome === "cancelled") {
      setState({ phase: "available", progress: null, partialBytes: Math.max(0, await fileSize(partUri)) });
      return false;
    }
    if (outcome !== "ok") return failDownload(outcome);
    setState({ phase: "verifying", progress: { written: manifest.size, total: manifest.size } });
    let sha = null;
    try {
      sha = await AppUpdater.sha256File(partUri);
    } catch {
      sha = null;
    }
    if (sha === manifest.sha256) break;
    await deleteQuiet(partUri);
    if (checksumRetried) {
      await saveStored({ download: null });
      return failDownload("checksum");
    }
    checksumRetried = true;
    setState({ phase: "downloading", progress: { written: 0, total: manifest.size } });
  }

  await deleteQuiet(apkUri);
  await LegacyFS.moveAsync({ from: partUri, to: apkUri });
  await saveStored({
    download: { versionCode: manifest.versionCode, sha256: manifest.sha256, partUri, apkUri, verified: true },
  });
  setState({ phase: "ready", apkUri, progress: null, partialBytes: 0, bannerHidden: false, error: null });
  return true;
};

/** One download (+ resumes) into partUri. → 'ok' | 'cancelled' | 'http' | 'download' */
const fetchToPart = async (manifest, partUri) => {
  let restarted = false;
  let resumes = 0;
  let lastPct = -1;
  const onProgress = (p) => {
    const written = Math.min(Number(p?.totalBytesWritten) || 0, manifest.size);
    const pct = Math.floor((written / manifest.size) * 100);
    if (pct === lastPct) return;
    lastPct = pct;
    setState({ progress: { written, total: manifest.size } });
  };
  for (;;) {
    if (cancelRequested) return "cancelled";
    const existing = Math.max(0, await fileSize(partUri));
    // Already complete (e.g. the app was closed while checking it): verify it as is.
    // A Range request past the end would get a 416 error body appended to the file.
    if (existing === manifest.size) return "ok";
    const resumed = existing > 0;
    // Always the versioned release URL (redirect targets are short-lived signed links).
    const task = LegacyFS.createDownloadResumable(
      manifest.apkUrl,
      partUri,
      {},
      onProgress,
      resumed ? String(existing) : undefined,
    );
    currentTask = task;
    let result;
    try {
      result = resumed ? await task.resumeAsync() : await task.downloadAsync();
    } catch {
      currentTask = null;
      return cancelRequested ? "cancelled" : "download";
    }
    currentTask = null;
    if (result == null) return "cancelled";
    const size = Math.max(0, await fileSize(partUri));
    const c = classifyDownloadResult({ result, resumed, fileSize: size, expectedSize: manifest.size });
    if (c === "ok") return "ok";
    if (c === "cancelled") return "cancelled";
    if (c === "httpError") {
      await deleteQuiet(partUri);
      return "http";
    }
    if (c === "restart") {
      await deleteQuiet(partUri);
      if (restarted) return "http";
      restarted = true;
      continue;
    }
    resumes += 1;
    if (resumes > MAX_RESUMES) return "download";
  }
};

/** Stops the download; the part already downloaded is kept ("Resume"). */
export const cancelDownload = async () => {
  if (!downloadPromise) return;
  cancelRequested = true;
  const task = currentTask;
  if (task) {
    try {
      await task.cancelAsync();
    } catch {
      // already finished
    }
  }
};

// ─── Install ─────────────────────────────────────────────────────────────────
let awaiting = null; // 'permission' | 'installer': waiting for the user to come back
let leftApp = false;

const dropDownload = async () => {
  const dl = stored.download;
  if (dl) {
    await deleteQuiet(dl.partUri);
    await deleteQuiet(dl.apkUri);
  }
  await saveStored({ download: null });
  setState({ apkUri: null, partialBytes: 0, phase: state.manifest ? "available" : "upToDate" });
};

/** Pre-checks the downloaded APK, then opens the system installer (after the one-time permission). */
export const installUpdate = async () => {
  if (!ENABLED || !state.apkUri || !state.manifest) return false;
  if (!["ready", "needsPermission"].includes(state.phase)) return false;
  const inst = readInstall();
  if (!inst) return failDownload("unknown");
  const apkUri = state.apkUri;
  let info;
  try {
    info = await AppUpdater.inspectApk(apkUri);
  } catch {
    await dropDownload();
    return failDownload("apkInvalid");
  }
  if (!info || info.packageName !== inst.packageName) {
    await dropDownload();
    return failDownload("apkInvalid");
  }
  if (!(info.versionCode > inst.versionCode)) return failDownload("downgrade", {}, false);
  if (certMatches(inst.signingCertSha256, info.signingCertSha256) === "mismatch") {
    return failDownload("signatureMismatch", {}, false);
  }
  if (!inst.canRequestPackageInstalls) {
    awaiting = "permission";
    leftApp = false;
    setState({ phase: "needsPermission", error: null, bannerHidden: false });
    return false;
  }
  await saveStored({
    pendingInstall: { versionCode: info.versionCode, versionName: info.versionName || state.manifest.versionName, at: now() },
  });
  awaiting = "installer";
  leftApp = false;
  setState({ phase: "installing", error: null, sheetOpen: false });
  try {
    AppUpdater.installApk(apkUri);
  } catch {
    awaiting = null;
    await saveStored({ pendingInstall: null });
    setState({ phase: "ready" });
    return failDownload("unknown");
  }
  return true;
};

/** Opens Android's "Install unknown apps" page for this app; the install continues on return. */
export const openPermissionSettings = () => {
  if (!ENABLED) return;
  awaiting = "permission";
  leftApp = false;
  try {
    AppUpdater.openInstallPermissionSettings();
  } catch {
    setState({ error: errorOf("unknown") });
  }
};

const onAppState = (next) => {
  if (next !== "active") {
    leftApp = true;
    return;
  }
  if (awaiting === "permission" && state.phase === "needsPermission") {
    if (!leftApp) return;
    leftApp = false;
    const inst = readInstall();
    if (inst && inst.canRequestPackageInstalls) {
      awaiting = null;
      installUpdate();
    } else {
      setState({ error: errorOf("permissionDenied"), bannerHidden: false });
    }
    return;
  }
  if (awaiting === "installer" && state.phase === "installing") {
    if (!leftApp) return;
    leftApp = false;
    awaiting = null;
    // Still running the old version: the user backed out of the installer (or it failed).
    saveStored({ pendingInstall: null });
    setState({ phase: "ready", error: errorOf("installerCancelled"), bannerHidden: false });
    return;
  }
  checkForUpdate({ reason: "foreground" });
};

// ─── Small UI actions ────────────────────────────────────────────────────────
/** "Later": hide this version for 24 h (not possible for a required update). */
export const snooze = async () => {
  if (!state.manifest || state.mandatory) return;
  await saveStored({ snoozedVersionCode: state.manifest.versionCode, snoozeUntil: now() + SNOOZE_MS });
  setState({ snoozed: true, sheetOpen: false });
};
/** Hide the banner for now (a running download continues; it shows again when ready). */
export const hideBanner = () => setState({ bannerHidden: true });
export const dismissError = () => setState({ error: null });
export const openSheet = () => {
  if (state.manifest) setState({ sheetOpen: true });
};
export const closeSheet = () => setState({ sheetOpen: false });
export const consumeUpdatedNotice = () => setState({ updatedTo: null });
