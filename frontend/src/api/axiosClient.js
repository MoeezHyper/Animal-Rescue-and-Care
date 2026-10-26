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

// One shared refresh for a burst of parallel 401s.
let refreshPromise = null;
const refreshAccessToken = () => {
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

    const message =
      error.response?.data?.message || error.message || "Something went wrong";
    const wrapped = new Error(message);
    // Keep the HTTP status so callers can branch on it (e.g. 403 vs 500).
    wrapped.status = error.response?.status;
    wrapped.data = error.response?.data;
    return Promise.reject(wrapped);
  },
);

export default axiosClient;
