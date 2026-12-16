// In-app updater: pure rules (no React Native / Expo imports, host-tested in
// test-ondevice/suites/updater.js). services/appUpdate.js wires them to fetch,
// expo-file-system, AsyncStorage and the app-updater native module.
//
// update.json (written by frontend/scripts/make-update-json.js in CI, published
// as an asset of every GitHub release):
//   { schema: 1, packageName, versionCode, versionName, tag, commit, publishedAt,
//     minSdk, minSupportedVersionCode, apkName, apkUrl, size, sha256, md5,
//     signingCertSha256, notes, notesUrl }

export const DEFAULT_MANIFEST_URL =
  "https://github.com/MoeezHyper/Animal-Rescue-and-Care/releases/latest/download/update.json";

/** First check after app start (doesn't compete with start-up). */
export const START_DELAY_MS = 5000;
/** Coming back to the app re-checks at most this often (manual checks always run). */
export const CHECK_THROTTLE_MS = 6 * 3600 * 1000;
/** "Later" hides that version for this long (a newer version shows at once). */
export const SNOOZE_MS = 24 * 3600 * 1000;
export const FETCH_TIMEOUT_MS = 15000;
export const LARGE_DOWNLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_APK_BYTES = 1024 * 1024 * 1024;

const HEX64 = /^[0-9a-f]{64}$/;
const HEX32 = /^[0-9a-f]{32}$/;
const TAG_RE = /^v\d+\.\d+\.\d+$/;

const isInt = (v, min = 0) => Number.isSafeInteger(v) && v >= min;
const originOf = (url) => {
  const m = /^(https?:\/\/[^/?#]+)/i.exec(String(url || ""));
  return m ? m[1].toLowerCase() : null;
};
/** "https://github.com/<owner>/<repo>/releases/..." → "https://github.com/<owner>/<repo>" */
const githubRepoOf = (url) => {
  const m = /^(https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/releases\//.exec(String(url || ""));
  return m ? m[1] : null;
};

/**
 * Strict check of a fetched update.json.
 * → { ok: true, manifest } | { ok: false, reason }
 * apkUrl must be the versioned release download of the same repo as the manifest
 * (`<repo>/releases/download/<tag>/<name>.apk`, never `latest`), or, for local
 * tests, on the same origin as the manifest URL.
 */
export const validateManifest = (json, { packageName, manifestUrl } = {}) => {
  const bad = (reason) => ({ ok: false, reason });
  if (!json || typeof json !== "object" || Array.isArray(json)) return bad("not an object");
  if (json.schema !== 1) return bad("schema");
  if (packageName && json.packageName !== packageName) return bad("packageName");
  if (!isInt(json.versionCode, 1)) return bad("versionCode");
  if (typeof json.versionName !== "string" || !json.versionName.trim() || json.versionName.length > 40) return bad("versionName");
  if (typeof json.tag !== "string" || !TAG_RE.test(json.tag)) return bad("tag");
  const minSdk = json.minSdk ?? 0;
  const minSupportedVersionCode = json.minSupportedVersionCode ?? 0;
  if (!isInt(minSdk)) return bad("minSdk");
  if (!isInt(minSupportedVersionCode)) return bad("minSupportedVersionCode");
  if (!isInt(json.size, 1) || json.size >= MAX_APK_BYTES) return bad("size");
  if (typeof json.sha256 !== "string" || !HEX64.test(json.sha256)) return bad("sha256");
  if (json.md5 != null && (typeof json.md5 !== "string" || !HEX32.test(json.md5))) return bad("md5");
  if (json.signingCertSha256 != null && (typeof json.signingCertSha256 !== "string" || !HEX64.test(json.signingCertSha256))) {
    return bad("signingCertSha256");
  }

  const apkUrl = json.apkUrl;
  if (typeof apkUrl !== "string" || !/\.apk$/i.test(apkUrl) || /[\s?#]/.test(apkUrl)) return bad("apkUrl");
  if (/\/latest\//i.test(apkUrl)) return bad("apkUrl latest");
  const repo = githubRepoOf(manifestUrl);
  const onRelease = repo != null
    && apkUrl.startsWith(`${repo}/releases/download/${json.tag}/`)
    && !apkUrl.slice(`${repo}/releases/download/${json.tag}/`.length).includes("/");
  // Same-origin downloads only for a non-GitHub (local test) manifest.
  const sameOrigin = repo == null && originOf(manifestUrl) != null && originOf(apkUrl) === originOf(manifestUrl);
  if (!onRelease && !sameOrigin) return bad("apkUrl origin");

  let notes = typeof json.notes === "string" ? json.notes.trim() : "";
  if (notes.length > 4000) notes = `${notes.slice(0, 3997)}…`;
  const notesUrl = typeof json.notesUrl === "string" && /^https:\/\/github\.com\//.test(json.notesUrl) ? json.notesUrl : null;
  const apkName = typeof json.apkName === "string" && json.apkName ? json.apkName : apkUrl.split("/").pop();

  return {
    ok: true,
    manifest: {
      packageName: json.packageName,
      versionCode: json.versionCode,
      versionName: json.versionName.trim(),
      tag: json.tag,
      commit: typeof json.commit === "string" ? json.commit : null,
      publishedAt: typeof json.publishedAt === "string" ? json.publishedAt : null,
      minSdk,
      minSupportedVersionCode,
      apkName,
      apkUrl,
      size: json.size,
      sha256: json.sha256,
      signingCertSha256: json.signingCertSha256 || null,
      notes,
      notesUrl,
    },
  };
};

/** 'none' | 'optional' | 'mandatory' | 'unsupportedSdk' */
export const compareVersions = (installedCode, manifest, sdkInt) => {
  if (!manifest || !(manifest.versionCode > installedCode)) return "none";
  if (Number.isFinite(sdkInt) && sdkInt < (manifest.minSdk || 0)) return "unsupportedSdk";
  if (installedCode < (manifest.minSupportedVersionCode || 0)) return "mandatory";
  return "optional";
};

/** reason: 'start' | 'foreground' | 'manual' */
export const shouldCheck = ({ now, lastCheckAt, reason }) => {
  if (reason === "manual" || reason === "start") return true;
  if (!lastCheckAt) return true;
  return now - lastCheckAt >= CHECK_THROTTLE_MS;
};

export const isSnoozed = (stored, manifest, now, mandatory = false) =>
  Boolean(stored && manifest && !mandatory
    && stored.snoozedVersionCode === manifest.versionCode
    && now < (stored.snoozeUntil || 0));

/** Room needed before downloading: the APK, its install copy, and some slack. */
export const requiredFreeBytes = (size) => Math.ceil(size * 2.2) + 100 * 1024 * 1024;

/**
 * Outcome of one legacy DownloadResumable run.
 * → 'ok' | 'resume' | 'restart' | 'httpError' | 'cancelled'
 */
export const classifyDownloadResult = ({ result, resumed, fileSize, expectedSize }) => {
  if (result == null) return "cancelled";
  const status = Number(result.status);
  if (resumed) {
    if (status !== 206) return "restart"; // 200 = server ignored Range (bytes would be appended twice)
  } else if (status !== 200) {
    return "httpError";
  }
  if (fileSize === expectedSize) return "ok";
  if (fileSize < expectedSize) return "resume";
  return "restart";
};

const fileStem = (manifest) => `app-${manifest.versionCode}-${String(manifest.sha256).slice(0, 12)}`;
export const partFileName = (manifest) => `${fileStem(manifest)}.apk.part`;
export const apkFileName = (manifest) => `${fileStem(manifest)}.apk`;
/** versionCode encoded in one of our file names, or null. */
export const versionCodeOfFile = (name) => {
  const m = /^app-(\d+)-[0-9a-f]{12}\.apk(\.part)?$/.exec(String(name));
  return m ? Number(m[1]) : null;
};

/** 'match' | 'mismatch' | 'unknown' (any overlap counts: key rotation keeps old certs in the history). */
export const certMatches = (installed, apk) => {
  if (!Array.isArray(apk) || !apk.length || !Array.isArray(installed) || !installed.length) return "unknown";
  const set = new Set(installed.map((c) => String(c).toLowerCase()));
  return apk.some((c) => set.has(String(c).toLowerCase())) ? "match" : "mismatch";
};

export const formatMB = (bytes) => {
  const mb = (Number(bytes) || 0) / (1024 * 1024);
  return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
};

/** User-facing text for an error kind. */
export const errorMessage = (kind, extra = {}) => {
  switch (kind) {
    case "offline":
      return extra.manual
        ? "Couldn't check for updates. Check your connection."
        : "No connection. We'll try again later.";
    case "http":
      return extra.manual ? "Couldn't check for updates right now. Try again later." : "The download failed. Try again.";
    case "download":
      return "The download stopped. Check your connection and try again.";
    case "manifestInvalid":
      return "The update information looks wrong. Try again later.";
    case "noSpace":
      return `Not enough space. Free up about ${Math.ceil((extra.neededBytes || 0) / (1024 * 1024))} MB and try again.`;
    case "checksum":
      return "The download was damaged. Try again.";
    case "signatureMismatch":
      return "This update is signed differently from the installed app. Uninstall this version once, then install the new one from the release page.";
    case "downgrade":
      return "This update is older than the installed app.";
    case "installerCancelled":
      return "Installation was cancelled.";
    case "permissionDenied":
      return "Installs from this app are still blocked. Open settings to allow them.";
    case "unsupportedSdk":
      return "This update needs a newer Android version.";
    case "apkInvalid":
      return "The downloaded file isn't a valid app package. Try again.";
    default:
      return "Something went wrong with the update. Try again.";
  }
};
