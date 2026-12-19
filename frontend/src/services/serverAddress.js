// Runtime "Server address": the backend base URL the app talks to.
//
// The build-time EXPO_PUBLIC_API_URL stays the default. Profile → Server address
// lets the user point the app at another backend (e.g. the laptop's LAN IP) without
// a new build. A new address is only saved after its /health route answers like
// our backend; it is applied to axios at once (api/axiosClient subscribes) and
// persisted in AsyncStorage. "Use default" removes it again.
//
// AsyncStorage is async, so the saved value is also mirrored to a tiny file that
// is read synchronously when this module loads: modules that compute a URL once at
// start-up (e.g. the scan-sync reachability check) and the very first requests see
// the right address. AsyncStorage stays the source of truth.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { File, Paths } from "expo-file-system";

export const STORAGE_KEY = "settings:serverAddress";
const MIRROR_NAME = "server-address.txt";
export const CHECK_TIMEOUT_MS = 8000;

const LOCAL_API_URL =
  Platform.OS === "android" ? "http://10.0.2.2:5000/api" : "http://localhost:5000/api";
/** Base URL baked in at build time (EXPO_PUBLIC_API_URL), "" when unset. */
export const BUILD_API_URL = process.env.EXPO_PUBLIC_API_URL || "";
/** What the app uses when no address was set in Profile. */
export const DEFAULT_API_URL = BUILD_API_URL || LOCAL_API_URL;

// ─── Pure helpers (host-tested) ──────────────────────────────────────────────
const SCHEME_RE = /^([a-z][a-z0-9+.-]*):\/\//i;
// scheme://host[:port][/path] - no user info, query or fragment.
const URL_RE = /^(https?):\/\/([^/?#\s@]+)(\/[^?#\s]*)?$/i;
const HOST_RE = /^(?:\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*)$/i;

/**
 * "192.168.1.5:5000" → { ok: true, url: "http://192.168.1.5:5000/api" }.
 * Adds http:// when no scheme is given and /api when no path is given; drops
 * trailing slashes. Only http and https.
 */
export const normalizeServerAddress = (input) => {
  let text = String(input ?? "").trim();
  if (!text) return { ok: false, reason: "empty", message: "Enter the server address." };
  const scheme = SCHEME_RE.exec(text);
  if (!scheme) text = `http://${text}`;
  else if (!/^https?$/i.test(scheme[1])) {
    return { ok: false, reason: "scheme", message: "Use an address that starts with http:// or https://." };
  }
  const m = URL_RE.exec(text);
  if (!m) return { ok: false, reason: "format", message: "That doesn't look like a server address (e.g. 192.168.1.5:5000)." };
  const [, proto, hostPort, rawPath = ""] = m;
  const pm = /^(.*?)(?::(\d{1,5}))?$/.exec(hostPort);
  const host = pm[1];
  const port = pm[2];
  if (!HOST_RE.test(host)) {
    return { ok: false, reason: "host", message: "That doesn't look like a server address (e.g. 192.168.1.5:5000)." };
  }
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) {
    return { ok: false, reason: "port", message: "The port must be between 1 and 65535." };
  }
  const path = rawPath.replace(/\/+$/, "") || "/api";
  const url = `${proto.toLowerCase()}://${host.toLowerCase()}${port !== undefined ? `:${Number(port)}` : ""}${path}`;
  return { ok: true, url };
};

/** The backend's liveness route for an API base URL (same rule as services/scanSync). */
export const healthUrlFor = (apiUrl) => `${String(apiUrl).replace(/\/api\/?$/, "")}/health`;

/** Short "host:port" form for display. */
export const displayAddress = (apiUrl) => String(apiUrl || "").replace(/^https?:\/\//i, "");

/**
 * Does `apiUrl` answer like our backend? GET <base>/health must return 2xx JSON
 * with a `status` field (backend/controllers/healthController.js).
 * → { ok: true } | { ok: false, reason, message }
 */
export const checkServer = async (apiUrl, { fetchImpl = globalThis.fetch, timeoutMs = CHECK_TIMEOUT_MS } = {}) => {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller?.abort();
  }, timeoutMs);
  try {
    const res = await fetchImpl(healthUrlFor(apiUrl), {
      method: "GET",
      headers: { Accept: "application/json", "Cache-Control": "no-store" },
      signal: controller?.signal,
    });
    if (!res || !res.ok) {
      return {
        ok: false,
        reason: "http",
        message: `The server answered with an error (HTTP ${res?.status ?? "?"}). Check the address.`,
      };
    }
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!body || typeof body !== "object" || typeof body.status !== "string") {
      return { ok: false, reason: "notOurServer", message: "Something answered, but it isn't the Animal Rescue server." };
    }
    return { ok: true };
  } catch {
    if (timedOut) {
      return { ok: false, reason: "timeout", message: "The server didn't answer in time. Check the address and that it's running." };
    }
    return {
      ok: false,
      reason: "unreachable",
      message: "Couldn't reach that address. Check the IP and port, that the server is running, and that your phone is on the same network.",
    };
  } finally {
    clearTimeout(timer);
  }
};

// ─── Current value ───────────────────────────────────────────────────────────
const mirrorFile = () => {
  if (Platform.OS === "web") return null;
  try {
    return new File(Paths.document, MIRROR_NAME);
  } catch {
    return null;
  }
};

const readMirror = () => {
  try {
    const f = mirrorFile();
    if (!f || !f.exists) return null;
    const n = normalizeServerAddress(f.textSync());
    return n.ok ? n.url : null;
  } catch {
    return null;
  }
};

const writeMirror = (url) => {
  try {
    const f = mirrorFile();
    if (!f) return;
    if (url) f.write(url);
    else if (f.exists) f.delete();
  } catch {
    // best effort: AsyncStorage still has the value
  }
};

let override = readMirror(); // normalized URL or null
let loaded = false;
let loadPromise = null;
let version = 0; // bumps on every set/reset, so a late load never overwrites a newer choice
const listeners = new Set();

const emit = () => {
  const url = getApiBaseUrl();
  listeners.forEach((fn) => {
    try {
      fn(url);
    } catch {
      // a listener must never break the setting
    }
  });
};

/** The backend base URL to use right now (ends in /api unless the user chose another path). */
export const getApiBaseUrl = () => override || DEFAULT_API_URL;
/** The address set in Profile, or null when the build default is used. */
export const getServerAddressOverride = () => override;
export const isServerAddressLoaded = () => loaded;

/** fn(url) after every change. Returns an unsubscribe function. */
export const subscribeServerAddress = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** Reads the saved address once (AsyncStorage). Safe to call many times. */
export const loadServerAddress = () => {
  if (!loadPromise) {
    const startedAt = version;
    loadPromise = Promise.resolve()
      .then(() => AsyncStorage.getItem(STORAGE_KEY))
      .then((stored) => {
        if (version !== startedAt) return; // set/reset happened meanwhile
        const n = stored ? normalizeServerAddress(stored) : null;
        const next = n && n.ok ? n.url : null;
        if (next !== override) {
          override = next;
          writeMirror(next);
          emit();
        }
      })
      .catch(() => {})
      .finally(() => {
        loaded = true;
      });
  }
  return loadPromise;
};

/** Resolves once the saved address is known, or after `timeoutMs` (never rejects). */
export const whenServerAddressLoaded = (timeoutMs = 1500) => {
  if (loaded) return Promise.resolve();
  let timer;
  return Promise.race([
    loadServerAddress(),
    new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
};

/**
 * Validate, check and save a new address.
 * → { ok: true, url } | { ok: false, reason, message }
 */
export const setServerAddress = async (input, { check = true, fetchImpl } = {}) => {
  const n = normalizeServerAddress(input);
  if (!n.ok) return n;
  if (check) {
    const res = await checkServer(n.url, fetchImpl ? { fetchImpl } : undefined);
    if (!res.ok) return res;
  }
  version += 1;
  loaded = true;
  // Same as the build default → just use the default.
  const next = n.url === DEFAULT_API_URL ? null : n.url;
  try {
    if (next) await AsyncStorage.setItem(STORAGE_KEY, next);
    else await AsyncStorage.removeItem(STORAGE_KEY);
  } catch {
    return { ok: false, reason: "storage", message: "Couldn't save the address on this phone. Try again." };
  }
  override = next;
  writeMirror(next);
  emit();
  return { ok: true, url: getApiBaseUrl() };
};

/** Back to the build default (EXPO_PUBLIC_API_URL). */
export const resetServerAddress = async () => {
  version += 1;
  loaded = true;
  try {
    await AsyncStorage.removeItem(STORAGE_KEY);
  } catch {
    // the in-memory reset still applies for this session
  }
  override = null;
  writeMirror(null);
  emit();
  return { ok: true, url: getApiBaseUrl() };
};

loadServerAddress();
