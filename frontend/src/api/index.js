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
        const httpError = new Error(message);
        // Expose the structured payload (e.g. 422 {error: 'image_mismatch'})
        // in the same place axios would, so screens can branch on it.
        httpError.status = response.status;
        httpError.code = payload?.error || null;
        httpError.response = { status: response.status, data: payload };
        throw httpError;
      }

      // Keep same shape as axios responses to avoid screen-level refactors.
      return { data: payload };
    } catch (err) {
      lastError = err;
      // Only retry when the request never got an HTTP response — re-sending
      // after a server 504 "timeout" would just triple the wait.
      const canRetry =
        !err?.response && isTransientNetworkError(err) && attempt < maxAttempts;
      if (!canRetry) break;
      await sleep(700 * attempt);
    }
  }

  throw lastError;
};

// Sign-up, login, OAuth and password reset go through Supabase directly (see AuthContext).
export const authApi = {
  getMe: () => axiosClient.get("/auth/me"),
  syncRole: (role) => axiosClient.post("/auth/sync-role", { role }),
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
  // params: { status, urgency, mine, assigned, lat, lng, sort, limit, offset }
  getAll: (params) => axiosClient.get("/reports", { params }),
  getStats: () => axiosClient.get("/reports/stats"),
  getOne: (id) => axiosClient.get(`/reports/${id}`),
  track: (reportNumber) =>
    axiosClient.get(`/reports/track/${encodeURIComponent(String(reportNumber).trim().toUpperCase())}`),
  create: (formData) =>
    axiosClient.post("/reports", formData, {
      headers: { "Content-Type": "multipart/form-data" },
    }),
  // data: { status, note }
  updateStatus: (id, data) => axiosClient.patch(`/reports/${id}/status`, data),
  // data: {} for NGO self-assign, { user_id } for admin
  assign: (id, data = {}) => axiosClient.post(`/reports/${id}/assign`, data),
  addNote: (id, note) => axiosClient.post(`/reports/${id}/notes`, { note }),
  // admin only: NGO users a case can be assigned to
  getRescuers: () => axiosClient.get("/reports/rescuers"),
};

export const appointmentApi = {
  // params: { scope: 'upcoming' | 'past', pet_id, status }
  getAll: (params) => axiosClient.get("/appointments", { params }),
  getOne: (id) => axiosClient.get(`/appointments/${id}`),
  getVets: () => axiosClient.get("/appointments/vets"),
  // data: { pet_id, vet_id, appointment_date (slot.start), reason }
  create: (data) => axiosClient.post("/appointments", data),
  update: (id, data) => axiosClient.patch(`/appointments/${id}`, data),
  cancel: (id) => axiosClient.patch(`/appointments/${id}`, { status: "cancelled" }),
  reschedule: (id, appointment_date) => axiosClient.patch(`/appointments/${id}`, { appointment_date }),
  getHistory: (petId) => axiosClient.get("/appointments/history", { params: petId ? { pet_id: petId } : {} }),
};

export const vetApi = {
  list: (q) => axiosClient.get("/vets", { params: q ? { q } : {} }),
  getOne: (id) => axiosClient.get(`/vets/${id}`),
  // getSlots(id, { date: 'YYYY-MM-DD' }) or getSlots(id, { days: 14 })
  getSlots: (id, params) => axiosClient.get(`/vets/${id}/slots`, { params }),
  getMyProfile: () => axiosClient.get("/vets/me/profile"),
  updateMyProfile: (data) => axiosClient.put("/vets/me/profile", data),
  getMyAvailability: () => axiosClient.get("/vets/me/availability"),
  // availability: [{ day_of_week, start_time 'HH:MM', end_time, slot_minutes }]
  updateMyAvailability: (availability) => axiosClient.put("/vets/me/availability", { availability }),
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

// 'generic' is the client-only virtual tracker pet — it must never reach the backend.
const isRealPetId = (petId) => !!petId && petId !== "generic";
const noPetError = () =>
  Promise.reject(new Error("Select a registered pet to use nutrition history."));

export const nutritionApi = {
  searchFood: (q, species) =>
    axiosClient.get("/nutrition/foods", { params: { q, species } }),
  getLogs: (petId, params) =>
    isRealPetId(petId)
      ? axiosClient.get(`/nutrition/${petId}`, { params })
      : noPetError(),
  // params: { to: 'YYYY-MM-DD' (local today), days: 1..90 }
  getSummary: (petId, params) =>
    isRealPetId(petId)
      ? axiosClient.get(`/nutrition/${petId}/summary`, { params })
      : noPetError(),
  addLog: (data) =>
    isRealPetId(data?.pet_id)
      ? axiosClient.post("/nutrition", data)
      : noPetError(),
  deleteLog: (logId) => axiosClient.delete(`/nutrition/log/${logId}`),
};

export const ocrApi = {
  getRecords: (petId) => axiosClient.get(`/ocr/${petId}`),
  // OCR of multi-page PDFs can take a while, so uploads/reprocess get a long timeout.
  upload: (formData) =>
    axiosClient.post("/ocr/upload", formData, {
      headers: { "Content-Type": "multipart/form-data" },
      timeout: 180000,
    }),
  list: (params) => axiosClient.get("/ocr", { params }),
  getRecord: (id) => axiosClient.get(`/ocr/record/${id}`),
  updateRecord: (id, data) => axiosClient.patch(`/ocr/record/${id}`, data),
  reprocess: (id) =>
    axiosClient.post(`/ocr/record/${id}/reprocess`, null, { timeout: 180000 }),
  deleteRecord: (id) => axiosClient.delete(`/ocr/record/${id}`),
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
