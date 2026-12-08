import axiosClient, {
  API_BASE_URL,
  NETWORK_ERROR_MESSAGE,
  TIMEOUT_ERROR_MESSAGE,
  refreshAccessToken,
} from "./axiosClient";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// AI inference can be slow (cold-starting model servers), but a request must
// never hang forever behind a spinner.
const AI_TIMEOUT_MS = 120000;

// Photo uploads (several camera images, each stored server-side one after
// another) can outlast the 30 s default on mobile data. If the client gives up
// first the server still finishes the write, and a retry would duplicate it.
const UPLOAD_TIMEOUT_MS = 120000;
const multipart = () => ({ headers: { "Content-Type": "multipart/form-data" }, timeout: UPLOAD_TIMEOUT_MS });
// Endpoints that take either FormData (with files) or a plain object.
const uploadConfig = (data) =>
  typeof FormData !== "undefined" && data instanceof FormData ? { timeout: UPLOAD_TIMEOUT_MS } : undefined;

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
  let authRetried = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), AI_TIMEOUT_MS) : null;
    try {
      const authHeader = axiosClient.defaults.headers.common?.Authorization;
      const headers = authHeader ? { Authorization: authHeader } : {};

      const response = await fetch(`${API_BASE_URL}${path}`, {
        method: "POST",
        headers,
        body: formData,
        signal: controller?.signal,
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      // Expired access token: refresh once and resend (same as axiosClient).
      if (response.status === 401 && !authRetried) {
        authRetried = true;
        const token = await refreshAccessToken();
        if (token) {
          axiosClient.defaults.headers.common["Authorization"] = `Bearer ${token}`;
          attempt -= 1; // don't count the auth retry
          continue;
        }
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
      if (err?.name === "AbortError") {
        // Timed out — retrying would just multiply the wait.
        lastError = new Error(TIMEOUT_ERROR_MESSAGE);
        lastError.isNetworkError = true;
        lastError.isTimeout = true;
        break;
      }
      // Only retry when the request never got an HTTP response — re-sending
      // after a server 504 "timeout" would just triple the wait.
      const canRetry =
        !err?.response && isTransientNetworkError(err) && attempt < maxAttempts;
      if (!canRetry) break;
      await sleep(700 * attempt);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  if (lastError && !lastError.response && isTransientNetworkError(lastError)) {
    const networkError = new Error(NETWORK_ERROR_MESSAGE);
    networkError.isNetworkError = true;
    throw networkError;
  }
  throw lastError;
};

// Sign-up, login, OAuth and password reset go through Supabase directly, and
// /auth/me + /auth/sync-role are called from AuthContext.

export const petApi = {
  getAll: () => axiosClient.get("/pets"),
  getOne: (id) => axiosClient.get(`/pets/${id}`),
  create: (formData) => axiosClient.post("/pets", formData, multipart()),
  update: (id, formData) => axiosClient.put(`/pets/${id}`, formData, multipart()),
  delete: (id) => axiosClient.delete(`/pets/${id}`),
};

export const reportApi = {
  // params: { status, urgency, mine, assigned, lat, lng, sort, limit, offset }
  getAll: (params) => axiosClient.get("/reports", { params }),
  getStats: () => axiosClient.get("/reports/stats"),
  getOne: (id) => axiosClient.get(`/reports/${id}`),
  track: (reportNumber) =>
    axiosClient.get(`/reports/track/${encodeURIComponent(String(reportNumber).trim().toUpperCase())}`),
  create: (formData) => axiosClient.post("/reports", formData, multipart()),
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
  // data: { pet_id, vet_id, appointment_date (slot.start), reason }
  create: (data) => axiosClient.post("/appointments", data),
  update: (id, data) => axiosClient.patch(`/appointments/${id}`, data),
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
  // Full history for a pet, newest first (with vet / added-by names)
  getForPet: (petId) => axiosClient.get(`/vaccinations/${petId}`),
  getSchedule: (petId) => axiosClient.get(`/vaccinations/${petId}/schedule`),
  suggest: (petId, params) =>
    axiosClient.get(`/vaccinations/${petId}/suggest`, { params }),
  // Overdue / due within 30 days / not started, across the user's own pets
  getUpcoming: () => axiosClient.get("/vaccinations/upcoming"),
  getRecord: (id) => axiosClient.get(`/vaccinations/record/${id}`),
  // `data` may be a plain object or FormData (with an optional `certificate` image)
  add: (data) => axiosClient.post("/vaccinations", data, uploadConfig(data)),
  update: (id, data) => axiosClient.patch(`/vaccinations/record/${id}`, data, uploadConfig(data)),
  remove: (id) => axiosClient.delete(`/vaccinations/record/${id}`),
};

export const adoptionApi = {
  // params: { species, size, gender, q, sort: 'newest'|'oldest', limit, offset }
  getListings: (params) => axiosClient.get("/adoptions", { params }),
  getListing: (id) => axiosClient.get(`/adoptions/${id}`),
  getMyListings: () => axiosClient.get("/adoptions/mine"),
  // FormData: fields + `images` (up to 5) + optional pet_id to prefill from a pet
  createListing: (formData) => axiosClient.post("/adoptions", formData, multipart()),
  // FormData (new `images`, `remove_images` JSON array) or plain object (e.g. { status: 'pending' })
  updateListing: (id, data) =>
    axiosClient.patch(`/adoptions/${id}`, data, uploadConfig(data) ? multipart() : undefined),
  deleteListing: (id) => axiosClient.delete(`/adoptions/${id}`),
  // data: { message, phone, address, home_type, has_other_pets, has_children, experience }
  apply: (listingId, data) => axiosClient.post(`/adoptions/${listingId}/apply`, data),
  getMyRequests: () => axiosClient.get("/adoptions/requests/mine"),
  withdrawRequest: (id) => axiosClient.post(`/adoptions/request/${id}/withdraw`),
  getRequests: (listingId, params) =>
    axiosClient.get(`/adoptions/${listingId}/requests`, { params }),
  // status: 'approved' | 'rejected'
  updateRequest: (id, status, decision_note) =>
    axiosClient.patch(`/adoptions/request/${id}`, { status, decision_note }),
};

export const donationApi = {
  // data: { amount, campaign_id?, message?, is_anonymous?, payment_method: 'card'|'jazzcash'|'easypaisa',
  //         payment_details: { card_number, expiry, cvv, card_name } | { mobile }, idempotency_key }
  create: (data) => axiosClient.post("/donations", data, { timeout: 60000 }),
  getMine: () => axiosClient.get("/donations/mine"),
  getReceipt: (id) => axiosClient.get(`/donations/${id}/receipt`),
  // staff (admin/ngo) — params: { status, campaign_id ('general' | uuid), from, to, search, page, limit }
  getAll: (params) => axiosClient.get("/donations", { params }),
  getDonors: (params) => axiosClient.get("/donations/donors", { params }),
  getStats: () => axiosClient.get("/donations/stats"),
  // campaigns — params: { status: 'all'|'active'|'completed'|'closed' }
  getCampaigns: (params) => axiosClient.get("/donations/campaigns", { params }),
  getCampaign: (id) => axiosClient.get(`/donations/campaigns/${id}`),
  // data: FormData (optional "image") or plain object
  createCampaign: (data) => axiosClient.post("/donations/campaigns", data, uploadConfig(data)),
  updateCampaign: (id, data) => axiosClient.patch(`/donations/campaigns/${id}`, data, uploadConfig(data)),
  // data: FormData { amount, description, spent_on?, receipt? } or plain object
  addUtilization: (id, data) =>
    axiosClient.post(`/donations/campaigns/${id}/utilizations`, data, uploadConfig(data)),
};

// 'generic' is the client-only virtual tracker pet — it must never reach the backend.
const isRealPetId = (petId) => !!petId && petId !== "generic";
const noPetError = () =>
  Promise.reject(new Error("Select a registered pet to use nutrition history."));

export const nutritionApi = {
  getLogs: (petId, params) =>
    isRealPetId(petId)
      ? axiosClient.get(`/nutrition/${petId}`, { params })
      : noPetError(),
  addLog: (data) =>
    isRealPetId(data?.pet_id)
      ? axiosClient.post("/nutrition", data)
      : noPetError(),
  deleteLog: (logId) => axiosClient.delete(`/nutrition/log/${logId}`),
};

export const ocrApi = {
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
  detectCatEmotion: (formData) => aiUpload("/ai/emotion/cat", formData),
  detectDogEmotion: (formData) => aiUpload("/ai/emotion/dog", formData),
  detectCatEyeDisease: (formData) => aiUpload("/ai/eye-disease/cat", formData),
  detectDogEyeDisease: (formData) => aiUpload("/ai/eye-disease/dog", formData),
  detectCatBreed: (formData) => aiUpload("/ai/breed/cat", formData),
  detectDogBreed: (formData) => aiUpload("/ai/breed/dog", formData),
  getHistory: (params) => axiosClient.get("/ai/predictions", { params }),
};

export const adminApi = {
  getHealthOverview: () => axiosClient.get("/admin/health-overview"),
};
