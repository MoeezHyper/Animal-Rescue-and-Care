import axios from "axios";
import { Platform } from "react-native";

const LOCAL_API_URL =
  Platform.OS === "android"
    ? "http://10.0.2.2:5000/api"
    : "http://localhost:5000/api";
const API_URL = process.env.EXPO_PUBLIC_API_URL || LOCAL_API_URL;
export const API_BASE_URL = API_URL;

export const axiosClient = axios.create({
  baseURL: API_URL,
  timeout: 30000,
});

axiosClient.interceptors.request.use((config) => {
  // For FormData, avoid forcing content-type so RN sets correct multipart boundary.
  if (config?.data instanceof FormData) {
    if (config.headers && typeof config.headers.setContentType === "function") {
      config.headers.setContentType(undefined);
    } else if (config?.headers) {
      delete config.headers["Content-Type"];
      delete config.headers["content-type"];
    }
  }
  return config;
});

// Response interceptor — unwrap errors nicely
axiosClient.interceptors.response.use(
  (response) => response,
  (error) => {
    const message =
      error.response?.data?.message || error.message || "Something went wrong";
    return Promise.reject(new Error(message));
  },
);

export default axiosClient;
