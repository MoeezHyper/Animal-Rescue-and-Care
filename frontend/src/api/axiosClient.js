import axios from "axios";
import { Platform } from "react-native";
import { supabase } from "../config/supabase";

const LOCAL_API_URL =
  Platform.OS === "android"
    ? "http://10.0.2.2:5000/api"
    : "http://localhost:5000/api";
const API_URL = process.env.EXPO_PUBLIC_API_URL || LOCAL_API_URL;
if (!process.env.EXPO_PUBLIC_API_URL) {
  // localhost only works on a simulator/emulator; a real device needs your PC's LAN IP.
  console.warn(`EXPO_PUBLIC_API_URL is not set — falling back to ${LOCAL_API_URL}`);
}
export const API_BASE_URL = API_URL;

export const axiosClient = axios.create({
  baseURL: API_URL,
  timeout: 30000,
});

axiosClient.interceptors.request.use((config) => {
  // For FormData, React Native needs Content-Type "multipart/form-data" (it adds
  // the boundary itself). Without it axios falls back to x-www-form-urlencoded and
  // Android rejects the upload ("multipart != application/x-www-form-urlencoded").
  if (config?.data instanceof FormData) {
    if (config.headers && typeof config.headers.setContentType === "function") {
      config.headers.setContentType("multipart/form-data");
    } else if (config?.headers) {
      config.headers["Content-Type"] = "multipart/form-data";
    }
  }
  return config;
});

export const NETWORK_ERROR_MESSAGE =
  "Can't reach the server — check your connection and try again.";
export const TIMEOUT_ERROR_MESSAGE =
  "The server is taking too long to respond — check your connection and try again.";

const isTimeoutError = (error) =>
  error?.code === "ECONNABORTED" ||
  error?.code === "ETIMEDOUT" ||
  /timeout/i.test(String(error?.message || ""));

// One user-facing message per failure: server message if there is one,
// otherwise a clear network / timeout / server-error text (never "Network Error").
const describeAxiosError = (error) => {
  if (axios.isCancel(error)) return "Request cancelled";
  const data = error?.response?.data;
  const serverMessage = data && typeof data === "object" ? data.message : null;
  if (serverMessage) return String(serverMessage);
  if (!error?.response) {
    return isTimeoutError(error) ? TIMEOUT_ERROR_MESSAGE : NETWORK_ERROR_MESSAGE;
  }
  const status = error.response.status;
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

// Response interceptor — retry once on 401 with a refreshed token, then unwrap errors nicely
axiosClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config;
    if (error.response?.status === 401 && original && !original._authRetried) {
      original._authRetried = true;
      // The access token most likely expired (e.g. app resumed from background
      // before the auto-refresh ran). If the refresh token is also invalid,
      // supabase-js clears the session and emits SIGNED_OUT, which sends the
      // user back to Login via AuthContext.
      const token = await refreshAccessToken();
      if (token) {
        axiosClient.defaults.headers.common["Authorization"] = `Bearer ${token}`;
        if (typeof original.headers?.set === "function") {
          original.headers.set("Authorization", `Bearer ${token}`);
        } else {
          original.headers = { ...original.headers, Authorization: `Bearer ${token}` };
        }
        return axiosClient(original);
      }
    }

    const wrapped = new Error(describeAxiosError(error));
    // Keep the HTTP status so callers can branch on it (e.g. 403 vs 500).
    // Network failures/timeouts have no status (callers rely on that, e.g. to
    // keep a donation's idempotency key), but are flagged instead.
    wrapped.status = error.response?.status;
    wrapped.data = error.response?.data;
    wrapped.code = error.code;
    wrapped.isNetworkError = !error.response && !axios.isCancel(error);
    wrapped.isTimeout = isTimeoutError(error);
    wrapped.canceled = axios.isCancel(error);
    return Promise.reject(wrapped);
  },
);

export default axiosClient;
