// Shared helpers for the AI detection screens (emotion / eye disease / breed).
import { Alert, Linking } from "react-native";
import * as ImagePicker from "expo-image-picker";
import {
  NETWORK_ERROR_MESSAGE,
  TIMEOUT_ERROR_MESSAGE,
  isNetworkError,
} from "../../api/axiosClient";
import { keepModelsWhile } from "../../hooks/useOnDeviceAi";
import { isRateLimited, rateLimitMessage } from "../../utils/rateLimit";
import { openGallery } from "../../utils/openGallery";

// MIME types the backend's multer filter accepts (backend/middleware/upload.js).
const IMAGE_MIME_BY_EXT = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};

const AUDIO_MIME_BY_EXT = {
  wav: "audio/wav",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  webm: "audio/webm",
  aac: "audio/aac",
  m4a: "audio/mp4",
  mp4: "audio/mp4",
};

// Android/iOS report a few non-standard aliases the backend would reject.
const AUDIO_MIME_ALIASES = {
  "audio/mp3": "audio/mpeg",
  "audio/mpeg3": "audio/mpeg",
  "audio/x-mp3": "audio/mpeg",
  "audio/x-mpeg": "audio/mpeg",
  "audio/vnd.wave": "audio/wav",
  "audio/x-aac": "audio/aac",
  "audio/aacp": "audio/aac",
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/mp4a-latm": "audio/mp4",
  "video/mp4": "audio/mp4",
};

const extOf = (nameOrUri = "") => {
  const clean = String(nameOrUri).split("?")[0].split("#")[0];
  const match = /\.([a-z0-9]+)$/i.exec(clean);
  return match ? match[1].toLowerCase() : "";
};

const extForMime = (table, mime) =>
  Object.keys(table).find((ext) => table[ext] === mime) || null;

/**
 * Build the {uri, name, type} part for an image picked with expo-image-picker.
 * Falls back to JPEG (the picker re-encodes to JPEG when quality < 1).
 */
export const imageFilePart = (asset, baseName = "photo") => {
  const ext = extOf(asset?.fileName) || extOf(asset?.uri);
  let type = asset?.mimeType || IMAGE_MIME_BY_EXT[ext] || "image/jpeg";
  if (!Object.values(IMAGE_MIME_BY_EXT).includes(type)) type = "image/jpeg";
  const finalExt = extForMime(IMAGE_MIME_BY_EXT, type) || "jpg";
  return { uri: asset.uri, name: `${baseName}.${finalExt}`, type };
};

/**
 * Build the {uri, name, type} part for an audio file. The name always carries
 * an extension that matches the MIME type.
 */
export const audioFilePart = (uri, name, mimeType) => {
  const ext = extOf(name) || extOf(uri);
  let type = AUDIO_MIME_ALIASES[mimeType] || mimeType || AUDIO_MIME_BY_EXT[ext];
  if (!type || !Object.values(AUDIO_MIME_BY_EXT).includes(type)) {
    type = AUDIO_MIME_BY_EXT[ext] || "audio/mp4"; // expo-audio records AAC/.m4a
  }
  const finalExt = AUDIO_MIME_BY_EXT[ext] === type ? ext : extForMime(AUDIO_MIME_BY_EXT, type);
  const base = (name || "recording").replace(/\.[a-z0-9]+$/i, "") || "recording";
  return { uri, name: `${base}.${finalExt || "m4a"}`, type };
};

const showSettingsAlert = (title, message) =>
  Alert.alert(title, message, [
    { text: "Cancel", style: "cancel" },
    { text: "Open Settings", onPress: () => Linking.openSettings().catch(() => {}) },
  ]);

/**
 * Open the camera (asking for permission first) or the photo library.
 * Returns the picked asset, or null if cancelled / denied.
 */
export const pickImageAsset = async (fromCamera = false, options = {}) => {
  try {
    if (fromCamera) {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        if (perm.canAskAgain === false) {
          showSettingsAlert(
            "Permission Required",
            "Allow camera access in Settings to take a photo.",
          );
        } else {
          Alert.alert("Permission Required", "Please allow camera access to take a photo.");
        }
        return null;
      }
    }

    const pickerOptions = { mediaTypes: ["images"], quality: 0.85, ...options };
    // The picker / camera sends the app to the background: keep the on-device
    // models loaded so the scan that follows doesn't reload them.
    const res = await keepModelsWhile(() =>
      fromCamera
        ? ImagePicker.launchCameraAsync(pickerOptions)
        : openGallery(pickerOptions),
    );

    if (res.canceled || !res.assets?.[0]) return null;
    return res.assets[0];
  } catch (err) {
    Alert.alert("Error", err?.message || "Could not open the image picker.");
    return null;
  }
};

/** Supabase JSONB normally arrives as an object, but tolerate JSON strings. */
export const parseResult = (raw) => {
  if (raw == null) return null;
  if (typeof raw === "object") return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
};

/**
 * Parse a server timestamp (UTC). Postgres `timestamp` columns can arrive
 * without a zone suffix, which JS would read as local time - treat those as UTC.
 * Returns a Date or null.
 */
export const parseServerDate = (value) => {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  let str = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(str) && !/(Z|[+-]\d{2}(:?\d{2})?)$/i.test(str)) {
    str = `${str.replace(" ", "T")}Z`;
  }
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Pull the model output out of an AI endpoint response. */
export const extractPrediction = (responseData) =>
  parseResult(responseData?.prediction?.result) ||
  (responseData?.prediction ? null : parseResult(responseData)) ||
  null;

/** Normalise a 0–1 or 0–100 confidence to a 0–100 number (or null). */
export const toPercent = (value) => {
  const n = Number(value);
  if (value == null || !Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, n <= 1 ? n * 100 : n));
};

/** Normalise a 0–1 or 0–100 confidence to 0–1. */
export const toFraction = (value) => {
  const pct = toPercent(value);
  return pct == null ? 0 : pct / 100;
};

/**
 * Map a scan error to a friendly {title, message, code}.
 * Handles the structured 4xx payloads: image_mismatch, audio_mismatch,
 * species_mismatch, no_detection, low_confidence.
 */
// The three error codes that mean "not the animal this scan expects".
const MISMATCH_CODES = ["audio_mismatch", "image_mismatch", "species_mismatch"];

// "Cat eye" -> "cat"; "" -> fallback.
const firstWordLower = (value, fallback = "pet") => {
  const word = String(value ?? "").trim().split(/\s+/)[0].toLowerCase();
  return word || fallback;
};

// "dog" / "cat" when the model found the other animal; null for none/unknown.
const detectedAnimal = (data) => {
  const d = String(data?.detected_species ?? "").trim().toLowerCase();
  return d === "cat" || d === "dog" ? d : null;
};

export const describeAiError = (err, petLabel = "pet") => {
  const data = err?.response?.data || {};
  const code = data.error || err?.code || null;
  const status = err?.response?.status || err?.status;
  const serverMsg = data.message || err?.message;
  const pet = String(petLabel).toLowerCase();

  // Wrong animal / nothing found. The server text talks about app "sections",
  // so it is never shown for these codes.
  if (MISMATCH_CODES.includes(code)) {
    const expected = firstWordLower(data.expected_species, firstWordLower(petLabel));
    const detected = detectedAnimal(data);
    const audio = code === "audio_mismatch";
    if (detected && detected !== expected) {
      return {
        code,
        title: "Wrong animal",
        message: audio
          ? `This sounds like a ${detected}, not a ${expected}.`
          : `This looks like a ${detected}, not a ${expected}.`,
        inline: true,
      };
    }
    return audio
      ? {
          code,
          title: `No ${expected} sound found`,
          message: `We couldn't hear a ${expected} in this clip. Record closer, in a quiet room.`,
          inline: true,
        }
      : {
          code,
          title: `No ${expected} found`,
          message: `We couldn't find a ${expected} in this photo. Try a clearer, closer photo.`,
          inline: true,
        };
  }

  switch (code) {
    case "no_detection":
      return {
        code,
        title: "Nothing Detected",
        message: serverMsg || `Could not detect a ${pet} in this file. Please try a clearer one.`,
        inline: true,
      };
    case "low_confidence":
      return {
        code,
        title: "Low Confidence",
        message: serverMsg || "The AI is not confident about this photo. Please upload a clearer one.",
        inline: true,
      };
    case "invalid_input":
      return { code, title: "Can't Use This File", message: serverMsg || "Please try another file." };
    // The phone couldn't finish the check (api/index.js deviceProblem).
    case "device_unavailable":
      return { code, title: "Update Needed", message: serverMsg };
    case "device_timeout":
      return { code, title: "Taking Too Long", message: serverMsg };
    case "device_failed":
      return { code, title: "Couldn't Finish", message: serverMsg };
    default:
      break;
  }

  // Saving. No HTTP response at all: offline, server unreachable, or our 120s timeout.
  if (!status && (err?.isTimeout || /timed out|timeout/i.test(String(err?.message || "")))) {
    return { code: "timeout", title: "Taking Too Long", message: TIMEOUT_ERROR_MESSAGE };
  }
  if (!status && isNetworkError(err)) {
    return { code: "network", title: "No Connection", message: NETWORK_ERROR_MESSAGE };
  }

  // Too many requests in a short time (429): the server's wait message.
  if (isRateLimited(err)) {
    return {
      code: "rate_limited",
      title: "Slow Down",
      message: data.message || err?.message || rateLimitMessage(err?.retryAfterMs),
      inline: true,
    };
  }
  if (status === 413) {
    return { code: "too_large", title: "File Too Large", message: "Please choose a smaller file." };
  }
  if (status >= 500) {
    return { code: "unavailable", title: "Couldn't Save", message: "The scan couldn't be saved. Please try again in a minute." };
  }
  if (/unsupported file type/i.test(serverMsg || "")) {
    return { code: "bad_type", title: "Unsupported File", message: serverMsg };
  }
  return { code: code || "error", title: "Error", message: serverMsg || "Something went wrong" };
};

const capitalize = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/**
 * Scan screen error copy that knows who the check is for.
 *   scanErrorInfo(err, { species: "cat", petName: "Bella", isQuick: false, input: "image" })
 * Returns { code, title, message, inline, switchTo }. `switchTo` ("cat"/"dog") is
 * set only for a quick check where the model found the other animal, so the
 * screen can offer "Check as a dog" with the same photo or sound. A pet's
 * species is never switched (it comes from the pet).
 */
export const scanErrorInfo = (err, { species, petName, isQuick = !petName, input = "image" } = {}) => {
  const data = err?.response?.data || {};
  const code = data.error || err?.code || null;
  if (!MISMATCH_CODES.includes(code)) {
    return { ...describeAiError(err, species || "pet"), switchTo: null };
  }

  const expected = firstWordLower(species || data.expected_species);
  const detected = detectedAnimal(data);
  const audio = input === "audio" || code === "audio_mismatch";
  const name = petName || "your pet";
  const Name = capitalize(name);

  if (detected && detected !== expected) {
    if (!isQuick) {
      return {
        code,
        title: "Wrong animal",
        message: audio
          ? `This doesn't sound like a ${expected}. ${Name} is saved as a ${expected}. Try recording ${name} again.`
          : `This doesn't look like a ${expected}. ${Name} is saved as a ${expected}. Try a clearer photo of ${name}.`,
        inline: true,
        switchTo: null,
      };
    }
    return {
      code,
      title: "Wrong animal",
      message: audio
        ? `This sounds like a ${detected}, not a ${expected}.`
        : `This looks like a ${detected}, not a ${expected}.`,
      inline: true,
      switchTo: detected,
    };
  }

  if (audio) {
    return {
      code,
      title: `No ${expected} sound found`,
      message: isQuick
        ? `We couldn't hear a ${expected} in this clip. Record closer, in a quiet room.`
        : `We couldn't hear ${name} in this clip. Record closer, in a quiet room.`,
      inline: true,
      switchTo: null,
    };
  }
  return {
    code,
    title: `No ${expected} found`,
    message: isQuick
      ? `We couldn't find a ${expected} in this photo. Try a clearer, closer photo.`
      : `We couldn't find ${name} in this photo. Try a clearer, closer photo.`,
    inline: true,
    switchTo: null,
  };
};
