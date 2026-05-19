import axiosClient, { API_BASE_URL } from "./axiosClient";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isTransientNetworkError = (err) => {
  const message = String(err?.message || "").toLowerCase();
  return (
    message.includes("network request failed") ||
    message.includes("network error") ||
    message.includes("timeout")
  );
};

const aiUpload = async (path, formData) => {
  const maxAttempts = 3;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const authHeader = axiosClient.defaults.headers.common?.Authorization;
      const headers = authHeader ? { Authorization: authHeader } : {};

      const response = await fetch(`${API_BASE_URL}${path}`, {
        method: "POST",
        headers,
        body: formData,
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (!response.ok) {
        const message =
          payload?.message || payload?.error || `HTTP ${response.status}`;
        throw new Error(message);
      }

      // Keep same shape as axios responses to avoid screen-level refactors.
      return { data: payload };
    } catch (err) {
      lastError = err;
      const canRetry = isTransientNetworkError(err) && attempt < maxAttempts;
      if (!canRetry) break;
      await sleep(700 * attempt);
    }
  }

  throw lastError;
};

export const authApi = {
  register: (data) => axiosClient.post("/auth/register", data),
  login: (data) => axiosClient.post("/auth/login", data),
  googleLogin: (data) => axiosClient.post("/auth/google", data),
  forgotPassword: (email) =>
    axiosClient.post("/auth/forgot-password", { email }),
  resetPassword: (data) => axiosClient.post("/auth/reset-password", data),
  getMe: () => axiosClient.get("/auth/me"),
};

export const petApi = {
  getAll: () => axiosClient.get("/pets"),
  getOne: (id) => axiosClient.get(`/pets/${id}`),
  create: (formData) =>
    axiosClient.post("/pets", formData, {
      headers: { "Content-Type": "multipart/form-data" },
    }),
  update: (id, formData) =>
    axiosClient.put(`/pets/${id}`, formData, {
      headers: { "Content-Type": "multipart/form-data" },
    }),
  delete: (id) => axiosClient.delete(`/pets/${id}`),
};

export const reportApi = {
  getAll: () => axiosClient.get("/reports"),
  getOne: (id) => axiosClient.get(`/reports/${id}`),
  create: (formData) =>
    axiosClient.post("/reports", formData, {
      headers: { "Content-Type": "multipart/form-data" },
    }),
  updateStatus: (id, data) => axiosClient.patch(`/reports/${id}/status`, data),
};

export const appointmentApi = {
  getAll: () => axiosClient.get("/appointments"),
  getVets: () => axiosClient.get("/appointments/vets"),
  create: (data) => axiosClient.post("/appointments", data),
  update: (id, data) => axiosClient.patch(`/appointments/${id}`, data),
};

export const vaccinationApi = {
  getForPet: (petId) => axiosClient.get(`/vaccinations/${petId}`),
  getUpcoming: () => axiosClient.get("/vaccinations/upcoming"),
  add: (data) => axiosClient.post("/vaccinations", data),
};

export const adoptionApi = {
  getListings: () => axiosClient.get("/adoptions"),
  getMyListings: () => axiosClient.get("/adoptions/mine"),
  createListing: (formData) =>
    axiosClient.post("/adoptions", formData, {
      headers: { "Content-Type": "multipart/form-data" },
    }),
  submitRequest: (data) => axiosClient.post("/adoptions/request", data),
  getRequests: (listingId) =>
    axiosClient.get(`/adoptions/${listingId}/requests`),
  updateRequest: (id, status) =>
    axiosClient.patch(`/adoptions/request/${id}`, { status }),
};

export const donationApi = {
  create: (data) => axiosClient.post("/donations", data),
  getMine: () => axiosClient.get("/donations/mine"),
  getAll: () => axiosClient.get("/donations"),
  getStats: () => axiosClient.get("/donations/stats"),
};

export const nutritionApi = {
  searchFood: (q) => axiosClient.get("/nutrition/foods", { params: { q } }),
  getLogs: (petId, params) =>
    axiosClient.get(`/nutrition/${petId}`, { params }),
  getSummary: (petId) => axiosClient.get(`/nutrition/${petId}/summary`),
  addLog: (data) => axiosClient.post("/nutrition", data),
};

export const ocrApi = {
  getRecords: (petId) => axiosClient.get(`/ocr/${petId}`),
  upload: (formData) =>
    axiosClient.post("/ocr/upload", formData, {
      headers: { "Content-Type": "multipart/form-data" },
    }),
};

export const aiApi = {
  detectEmotion: (formData) => aiUpload("/ai/emotion", formData),
  detectCatEmotion: (formData) => aiUpload("/ai/emotion/cat", formData),
  detectDogEmotion: (formData) => aiUpload("/ai/emotion/dog", formData),
  detectEyeDisease: (formData) => aiUpload("/ai/eye-disease", formData),
  detectCatEyeDisease: (formData) => aiUpload("/ai/eye-disease/cat", formData),
  detectDogEyeDisease: (formData) => aiUpload("/ai/eye-disease/dog", formData),
  detectBreed: (formData) => aiUpload("/ai/breed", formData),
  detectCatBreed: (formData) => aiUpload("/ai/breed/cat", formData),
  detectDogBreed: (formData) => aiUpload("/ai/breed/dog", formData),
  getHistory: (params) => axiosClient.get("/ai/predictions", { params }),
};

export const adminApi = {
  getHealthOverview: () => axiosClient.get("/admin/health-overview"),
};
