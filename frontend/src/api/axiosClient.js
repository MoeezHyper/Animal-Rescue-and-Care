import axios from "axios";
import { supabase } from "../config/supabase";
import {
  BUILD_API_URL,
  DEFAULT_API_URL,
  getApiBaseUrl,
  isServerAddressLoaded,
  subscribeServerAddress,
  whenServerAddressLoaded,
} from "../services/serverAddress";
import { isRegionLoaded, regionHeaders, whenRegionLoaded } from "../services/region";
import {
  cooldowns,
  getRetryAfterMs,
  headerValue,
  isRateLimited,
  rateLimitedError,
  rateLimitMessage,
  requestClass,
  retryAfterMsFrom,
} from "../utils/rateLimit";

export { getRetryAfterMs, isRateLimited, regionHeaders };

// The backend base URL: the address set in Profile → Server address, else the
// build-time EXPO_PUBLIC_API_URL, else the emulator/simulator alias.
if (__DEV__ && !BUILD_API_URL) {
  // localhost only works on a simulator/emulator; a real device needs your PC's LAN IP.
  console.warn(`EXPO_PUBLIC_API_URL is not set, falling back to ${DEFAULT_API_URL}`);
}
/**
 * Base URL when the app started. Prefer getApiBaseUrl(): it follows a change made
 * in Profile → Server address while the app is running.
 */
export const API_BASE_URL = getApiBaseUrl();
export { getApiBaseUrl };

export const axiosClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30000,
});

// A new Server address applies to the next request.
subscribeServerAddress((url) => {
  axiosClient.defaults.baseURL = url;
});

const isFormData = (data) => typeof FormData !== "undefined" && data instanceof FormData;

// Limiter class of a request (read / write / upload / readState), as the backend counts it.
const classOf = (config) => {
  const type = headerValue(config?.headers, "Content-Type");
  return requestClass({
    method: config?.method,
    url: config?.url,
    multipart: isFormData(config?.data) || /multipart/i.test(String(type || "")),
  });
};

axiosClient.interceptors.request.use(async (config) => {
  // Background work (config.background: inbox polling, read-state sync,
  // reminder resync, scan queue, role retry) never sends a request while an
  // earlier 429 for the same kind of request is still cooling down: it gets
  // the same 429 locally. Requests the user started are always sent.
  if (config?.background) {
    const left = cooldowns.remaining(classOf(config));
    if (left > 0) {
      const err = rateLimitedError(left);
      err.background = true;
      err.isApiError = true;
      throw err;
    }
  }
  // Requests sent while the saved address is still being read (app start) wait
  // for it briefly, so they never go to the build default by mistake.
  if (!isServerAddressLoaded()) await whenServerAddressLoaded();
  config.baseURL = getApiBaseUrl();
  // The user's region (Settings > Region) and the phone's time zone: the server
  // uses them for "today", money text and country rules. Old servers ignore them.
  if (!isRegionLoaded()) await whenRegionLoaded();
  const region = regionHeaders();
  if (config.headers && typeof config.headers.set === "function") {
    Object.entries(region).forEach(([name, value]) => config.headers.set(name, value));
  } else {
    config.headers = { ...(config.headers || {}), ...region };
  }
  // For FormData, React Native needs Content-Type "multipart/form-data" (it adds
  // the boundary itself). Without it axios falls back to x-www-form-urlencoded and
  // Android rejects the upload ("multipart != application/x-www-form-urlencoded").
  if (isFormData(config?.data)) {
    if (config.headers && typeof config.headers.setContentType === "function") {
      config.headers.setContentType("multipart/form-data");
    } else if (config?.headers) {
      config.headers["Content-Type"] = "multipart/form-data";
    }
  }
  return config;
});

export const NETWORK_ERROR_MESSAGE =
  "Can't reach the server. Check your connection and try again.";
export const TIMEOUT_ERROR_MESSAGE =
  "The server is taking too long to respond. Check your connection and try again.";

const isTimeoutError = (error) =>
  error?.code === "ECONNABORTED" ||
  error?.code === "ETIMEDOUT" ||
  /timeout/i.test(String(error?.message || ""));

// One user-facing message per failure: server message if there is one,
// otherwise a clear network / timeout / server-error text (never "Network Error").
const describeAxiosError = (error, retryAfterMs = null) => {
  if (axios.isCancel(error)) return "Request cancelled";
  const data = error?.response?.data;
  const serverMessage = data && typeof data === "object" ? data.message : null;
  if (serverMessage) return String(serverMessage);
  if (!error?.response) {
    return isTimeoutError(error) ? TIMEOUT_ERROR_MESSAGE : NETWORK_ERROR_MESSAGE;
  }
  const status = error.response.status;
  if (status === 429) return rateLimitMessage(retryAfterMs);
  if (status >= 500) return "The server ran into a problem. Please try again in a moment.";
  if (status === 404) return "The requested item could not be found.";
  if (status === 403) return "You don't have permission to do that.";
  if (status === 401) return "Your session has expired. Please sign in again.";
  return error.message || "Something went wrong";
};

/**
 * Message to show for any error (axios-wrapped, fetch, or thrown in code).
 * Raw fetch failures ("Network request failed") become the same friendly text.
 */
export const getErrorMessage = (err, fallback = "Something went wrong") => {
  if (!err) return fallback;
  const message = String(err.message || "");
  if (err.isNetworkError) return message || NETWORK_ERROR_MESSAGE;
  if (/network request failed|network error|failed to fetch/i.test(message)) return NETWORK_ERROR_MESSAGE;
  if (!err.status && !err.response && /timeout|timed out|aborted/i.test(message)) {
    return TIMEOUT_ERROR_MESSAGE;
  }
  return message || fallback;
};

export const isNetworkError = (err) =>
  Boolean(err?.isNetworkError) ||
  /network request failed|network error|failed to fetch/i.test(String(err?.message || ""));

// One shared refresh for a burst of parallel 401s.
let refreshPromise = null;
export const refreshAccessToken = () => {
  if (!refreshPromise) {
    refreshPromise = supabase.auth
      .refreshSession()
      .then(({ data, error }) => (error ? null : data?.session?.access_token || null))
      .catch(() => null)
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
};

// Called after any request that got an HTTP response from the backend (the
// network works again): the background scan queue uses it to retry offline saves.
const networkSuccessListeners = new Set();
export const addNetworkSuccessListener = (fn) => {
  networkSuccessListeners.add(fn);
  return () => networkSuccessListeners.delete(fn);
};
export const notifyNetworkSuccess = () => {
  networkSuccessListeners.forEach((fn) => {
    try {
      fn();
    } catch (_e) {
      // a listener must never break a request
    }
  });
};

// Response interceptor - retry once on 401 with a refreshed token, then unwrap errors nicely
axiosClient.interceptors.response.use(
  (response) => {
    notifyNetworkSuccess();
    return response;
  },
  async (error) => {
    // Already an app error (a background request answered locally during a 429 cooldown).
    if (error?.isApiError) return Promise.reject(error);
    const original = error.config;
    // A background scan save (config.isCurrentUser, services/scanSync) is never
    // re-sent with a token refreshed for a different signed-in user.
    const sameUser = () => !original?.isCurrentUser || original.isCurrentUser();
    if (error.response?.status === 401 && original && !original._authRetried && sameUser()) {
      original._authRetried = true;
      // The access token most likely expired (e.g. app resumed from background
      // before the auto-refresh ran). If the refresh token is also invalid,
      // supabase-js clears the session and emits SIGNED_OUT, which sends the
      // user back to Login via AuthContext.
      const token = await refreshAccessToken();
      if (token && sameUser()) {
        axiosClient.defaults.headers.common["Authorization"] = `Bearer ${token}`;
        if (typeof original.headers?.set === "function") {
          original.headers.set("Authorization", `Bearer ${token}`);
        } else {
          original.headers = { ...original.headers, Authorization: `Bearer ${token}` };
        }
        return axiosClient(original);
      }
    }

    // 429: wait Retry-After. Nothing is retried here (the caller decides), but
    // background requests of the same kind are held back until then.
    const rateLimited = error.response?.status === 429;
    const retryAfterMs = rateLimited
      ? retryAfterMsFrom({ header: headerValue(error.response.headers, "retry-after"), body: error.response.data })
      : null;
    if (rateLimited) cooldowns.note(classOf(original), retryAfterMs);

    const wrapped = new Error(describeAxiosError(error, retryAfterMs));
    // Keep the HTTP status so callers can branch on it (e.g. 403 vs 500).
    // Network failures/timeouts have no status (callers rely on that, e.g. to
    // keep a donation's idempotency key), but are flagged instead.
    wrapped.status = error.response?.status;
    wrapped.data = error.response?.data;
    wrapped.code = error.code;
    wrapped.isNetworkError = !error.response && !axios.isCancel(error);
    wrapped.isTimeout = isTimeoutError(error);
    wrapped.canceled = axios.isCancel(error);
    wrapped.rateLimited = rateLimited;
    wrapped.retryAfterMs = retryAfterMs;
    // Background work never toasts a 429 (hooks/useStaleErrorToast).
    wrapped.background = Boolean(original?.background);
    wrapped.isApiError = true;
    return Promise.reject(wrapped);
  },
);

export default axiosClient;
