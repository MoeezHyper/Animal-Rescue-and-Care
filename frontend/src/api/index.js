import axiosClient, {
  getApiBaseUrl,
  NETWORK_ERROR_MESSAGE,
  TIMEOUT_ERROR_MESSAGE,
  notifyNetworkSuccess,
  refreshAccessToken,
  regionHeaders,
} from "./axiosClient";
import { loadOnDevice, shouldRunOnDevice } from "../hooks/useOnDeviceAi";
import { unreadReport } from "../services/scanQueue";
import {
  cooldowns,
  headerValue,
  rateLimitedError,
  rateLimitMessage,
  retryAfterMsFrom,
} from "../utils/rateLimit";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The region headers axiosClient adds to every request (fetch uploads add them here).
const regionHeadersSafe = () => {
  try {
    return typeof regionHeaders === "function" ? regionHeaders() : {};
  } catch {
    return {};
  }
};

// Saving a scan uploads its photo or sound, which can be slow on mobile data,
// but a request must never hang forever behind a spinner.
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

// A background save (services/scanSync) belongs to the user who made the scan:
// it must never be sent, or re-sent after a network retry / token refresh,
// once someone else is signed in.
const userChangedError = () => {
  const err = new Error("Signed in as a different user; the scan waits for its owner.");
  err.userChanged = true;
  return err;
};
const assertSameUser = (opts) => {
  if (opts?.isCurrentUser && !opts.isCurrentUser()) throw userChangedError();
};

/**
 * @param {string} path
 * @param {FormData} formData
 * @param {{ isCurrentUser?: () => boolean, background?: boolean }} [opts]   background
 *   saves: stop (err.userChanged) as soon as the scan's owner is no longer
 *   signed in, and get a local 429 (no request) while an earlier upload 429
 *   is still cooling down.
 */
const aiUpload = async (path, formData, opts) => {
  const maxAttempts = 3;
  let lastError;
  let authRetried = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    assertSameUser(opts);
    if (opts?.background) {
      const left = cooldowns.remaining("upload");
      if (left > 0) {
        const err = rateLimitedError(left);
        err.background = true;
        throw err;
      }
    }
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), AI_TIMEOUT_MS) : null;
    try {
      const authHeader = axiosClient.defaults.headers.common?.Authorization;
      const headers = { ...regionHeadersSafe(), ...(authHeader ? { Authorization: authHeader } : {}) };

      const response = await fetch(`${getApiBaseUrl()}${path}`, {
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
      if (response.status === 401 && !authRetried && !(opts?.isCurrentUser && !opts.isCurrentUser())) {
        authRetried = true;
        const token = await refreshAccessToken();
        if (token && !(opts?.isCurrentUser && !opts.isCurrentUser())) {
          axiosClient.defaults.headers.common["Authorization"] = `Bearer ${token}`;
          attempt -= 1; // don't count the auth retry
          continue;
        }
      }

      if (!response.ok) {
        // 429: never retried here; the caller (screen or scan queue) waits Retry-After.
        const rateLimited = response.status === 429;
        const retryAfterMs = rateLimited
          ? retryAfterMsFrom({ header: headerValue(response.headers, "retry-after"), body: payload })
          : null;
        if (rateLimited) cooldowns.note("upload", retryAfterMs);
        const message =
          payload?.message || payload?.error ||
          (rateLimited ? rateLimitMessage(retryAfterMs) : `HTTP ${response.status}`);
        const httpError = new Error(message);
        // Expose the structured payload (e.g. 422 {error: 'image_mismatch'})
        // in the same place axios would, so screens can branch on it.
        httpError.status = response.status;
        httpError.code = payload?.error || null;
        httpError.response = { status: response.status, data: payload };
        if (rateLimited) {
          httpError.rateLimited = true;
          httpError.retryAfterMs = retryAfterMs;
          httpError.background = Boolean(opts?.background);
        }
        throw httpError;
      }

      notifyNetworkSuccess();
      // Keep same shape as axios responses to avoid screen-level refactors.
      return { data: payload };
    } catch (err) {
      lastError = err;
      if (err?.userChanged) break;
      if (err?.name === "AbortError") {
        // Timed out - retrying would just multiply the wait.
        lastError = new Error(TIMEOUT_ERROR_MESSAGE);
        lastError.isNetworkError = true;
        lastError.isTimeout = true;
        break;
      }
      // Only retry when the request never got an HTTP response - re-sending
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
  getStats: (params) => axiosClient.get("/reports/stats", params ? { params } : undefined),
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

// `config` (optional, last argument): extra axios config, e.g. { background: true }
// for requests no user is waiting for (see utils/rateLimit.js).
export const appointmentApi = {
  // params: { scope: 'upcoming' | 'past', pet_id, status }
  getAll: (params, config) => axiosClient.get("/appointments", { ...config, params }),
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
  // extra: optional fields such as { time_zone } (the zone the hours are in).
  updateMyAvailability: (availability, extra = {}) =>
    axiosClient.put("/vets/me/availability", { availability, ...extra }),
};

export const vaccinationApi = {
  // Full history for a pet, newest first (with vet / added-by names)
  getForPet: (petId) => axiosClient.get(`/vaccinations/${petId}`),
  getSchedule: (petId) => axiosClient.get(`/vaccinations/${petId}/schedule`),
  suggest: (petId, params) =>
    axiosClient.get(`/vaccinations/${petId}/suggest`, { params }),
  // Overdue / due within 30 days / not started, across the user's own pets
  getUpcoming: (config) => axiosClient.get("/vaccinations/upcoming", config),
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
  // 409 { code: 'pending_applications', pending_count } while applications wait (utils/adoption pendingApplicationsError)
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
  // staff (admin/ngo) - params: { status, campaign_id ('general' | uuid), from, to, search, page, limit }
  getAll: (params) => axiosClient.get("/donations", { params }),
  getDonors: (params) => axiosClient.get("/donations/donors", { params }),
  getStats: () => axiosClient.get("/donations/stats"),
  // campaigns - params: { status: 'all'|'active'|'completed'|'closed' }
  getCampaigns: (params) => axiosClient.get("/donations/campaigns", { params }),
  getCampaign: (id) => axiosClient.get(`/donations/campaigns/${id}`),
  // data: FormData (optional "image") or plain object
  createCampaign: (data) => axiosClient.post("/donations/campaigns", data, uploadConfig(data)),
  updateCampaign: (id, data) => axiosClient.patch(`/donations/campaigns/${id}`, data, uploadConfig(data)),
};

// 'generic' is the client-only virtual tracker pet - it must never reach the backend.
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
  // Reports can be 20 MB PDFs, so the upload gets a long timeout.
  // opts.isCurrentUser: background saves (services/scanSync), see aiUpload.
  upload: (formData, opts) => {
    try {
      assertSameUser(opts);
    } catch (err) {
      return Promise.reject(err);
    }
    return axiosClient.post("/ocr/upload", formData, {
      headers: { "Content-Type": "multipart/form-data" },
      timeout: 180000,
      ...(opts?.isCurrentUser ? { isCurrentUser: opts.isCurrentUser } : {}),
      ...(opts?.background ? { background: true } : {}),
    });
  },
  list: (params) => axiosClient.get("/ocr", { params }),
  getRecord: (id) => axiosClient.get(`/ocr/record/${id}`),
  // data: any of { record_type, vet_name, visit_date, summary, structured_data, pet_id }.
  // pet_id moves the record to another pet (null unlinks it; uploader or admin only).
  updateRecord: (id, data) => axiosClient.patch(`/ocr/record/${id}`, data),
  // reading: the report as the phone read it again (services/rereadRecord).
  reprocess: (id, reading) =>
    axiosClient.post(`/ocr/record/${id}/reprocess`, { device_ocr: JSON.stringify(reading) }),
  deleteRecord: (id) => axiosClient.delete(`/ocr/record/${id}`),
};

export const aiApi = {
  detectCatEmotion: (formData, opts) => aiUpload("/ai/emotion/cat", formData, opts),
  detectDogEmotion: (formData, opts) => aiUpload("/ai/emotion/dog", formData, opts),
  detectCatEyeDisease: (formData, opts) => aiUpload("/ai/eye-disease/cat", formData, opts),
  detectDogEyeDisease: (formData, opts) => aiUpload("/ai/eye-disease/dog", formData, opts),
  detectCatBreed: (formData, opts) => aiUpload("/ai/breed/cat", formData, opts),
  detectDogBreed: (formData, opts) => aiUpload("/ai/breed/dog", formData, opts),
  getHistory: (params) => axiosClient.get("/ai/predictions", { params }),
  // Link a quick check (pet_id null) to one of your pets. Body { pet_id }.
  attachToPet: (predictionId, petId) =>
    axiosClient.patch(`/ai/predictions/${encodeURIComponent(predictionId)}`, { pet_id: petId }),
};

export const adminApi = {
  getHealthOverview: () => axiosClient.get("/admin/health-overview"),
};

export const notificationApi = {
  list: (params, config) => axiosClient.get("/notifications", { ...config, params }),
  // Inbox read state shared across the user's devices ({ supported: false } until the DB migration runs).
  getReadState: (config) => axiosClient.get("/notifications/read-state", config),
  putReadState: (body, config) => axiosClient.put("/notifications/read-state", body, config),
};

// ─── Scans on the phone ───────────────────────────────────────────────────────
// Every AI scan and vet-report reading runs on the phone (src/ondevice); there
// is no AI server. The file is uploaded together with the result
// (`device_result` / `device_ocr`) so the backend stores it in the history, in
// the background (services/scanSync) when the screen passes `background`, so
// the result shows as soon as the phone has it.

// Safety net only: src/ondevice already limits each run (45 s images, 60 s
// audio, 120 s documents). A stuck native call must still never leave the user
// behind a spinner.
// Stretched like the per-run limits in src/ondevice/index.js (iOS emulator test build only).
const DEVICE_TIMEOUT_MS = 150000 * Math.max(1, Number(process.env.EXPO_PUBLIC_ONDEVICE_TIME_SCALE) || 1);

// Keys a rejected photo, sound or document maps to, with an HTTP-like status.
const DEVICE_USER_ERROR_STATUS = {
  audio_mismatch: 422,
  image_mismatch: 422,
  species_mismatch: 422,
  no_detection: 422,
  low_confidence: 422,
  no_text: 422,
  invalid_input: 400,
  empty_file: 400,
};
// Native module codes (E_PDF_PASSWORD, …) that mean "this file is unusable".
const NATIVE_INVALID_INPUT = ["pdf_password", "pdf_empty", "pdf_corrupt", "image_decode", "audio_decode"];
// Files the phone can't open. The native texts are technical, so these replace them.
const DECODE_MESSAGES = {
  image_decode: "We couldn't open this photo. Try another one, or take a new photo.",
  audio_decode: "We couldn't open this recording. Record it again, or choose an M4A, MP3 or WAV file.",
};
// The phone itself couldn't do the job (not the user's file).
const DEVICE_PROBLEMS = {
  device_unavailable: "This version of the app can't run checks on your phone. Update the app and try again.",
  device_timeout: "This took too long on your phone. Close other apps and try again.",
  device_failed: "Your phone couldn't finish this. Please try again.",
};

// "E_PDF_PASSWORD" -> "pdf_password"
const codeKey = (code) => String(code || "").trim().toLowerCase().replace(/^e_/, "");

/**
 * Error key of a rejection. Prefers the body the on-device layer attaches
 * ({ error, message, code, ...extra }); otherwise maps the code (key, CODE or
 * native E_* code).
 */
const deviceErrorKey = (outcome) => {
  const bodyKey = outcome?.body?.error;
  if (typeof bodyKey === "string" && bodyKey) return bodyKey.toLowerCase();
  const key = codeKey(outcome?.code);
  return NATIVE_INVALID_INPUT.includes(key) ? "invalid_input" : key || "invalid_input";
};

/**
 * Error for a photo, sound or document the phone rejected (wrong animal,
 * nothing found, locked PDF). Shaped like an HTTP error, which is what the
 * screens' error handling (describeAiError) reads.
 */
const deviceUserError = (outcome) => {
  // eslint-disable-next-line no-unused-vars
  const { ok, code, message: _m, userError, fallback, status: _s, body: _b, timings, cause, ...extra } = outcome;
  const body = outcome.body && typeof outcome.body === "object" ? outcome.body : extra;
  const key = deviceErrorKey(outcome);
  const status = DEVICE_USER_ERROR_STATUS[key] || outcome.status || 422;
  const message = body.message || outcome.message || "The uploaded file could not be analysed.";
  const data = {
    success: false,
    ...body, // e.g. detected_species / expected_species
    error: key,
    code: body.code || key.toUpperCase(),
    message,
  };
  const err = new Error(data.message);
  err.status = status;
  err.code = key;
  err.engine = "device";
  err.response = { status, data };
  return err;
};

/** Error for a run the phone couldn't finish (err.code: a DEVICE_PROBLEMS key, or invalid_input). */
const deviceProblem = (outcome) => {
  const key = codeKey(outcome?.code);
  if (DECODE_MESSAGES[key]) {
    return deviceUserError({ ok: false, userError: true, code: "invalid_input", message: DECODE_MESSAGES[key] });
  }
  let code = "device_failed";
  if (key === "unavailable") code = "device_unavailable";
  else if (key === "timeout" || key === "device_timeout") code = "device_timeout";
  const err = new Error(DEVICE_PROBLEMS[code]);
  err.code = code;
  err.engine = "device";
  return err;
};

const withDeviceTimeout = (promise) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => resolve({ ok: false, code: "device_timeout", message: "On-device analysis took too long." }),
      DEVICE_TIMEOUT_MS,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });

/**
 * Run a task with the on-device models. Never throws. Returns one of
 *   { ok: true, result }
 *   { ok: false, userError: true, code, message, body? }   the file was rejected
 *   { ok: false, userError: false, code, message? }        the phone couldn't do it
 */
const runOnPhone = async (task) => {
  if (!(await shouldRunOnDevice())) return { ok: false, userError: false, code: "E_UNAVAILABLE" };
  let outcome;
  try {
    outcome = await withDeviceTimeout(Promise.resolve().then(() => task(loadOnDevice())));
  } catch (err) {
    outcome = { ok: false, code: err?.code || "device_error", message: err?.message };
  }
  if (outcome?.ok && outcome.result && typeof outcome.result === "object") return outcome;
  if (outcome?.userError) return outcome;
  if (__DEV__) console.log(`[ondevice] failed (${outcome?.code || "unknown"}): ${outcome?.message || ""}`);
  return { ok: false, userError: false, code: outcome?.code || "device_error", message: outcome?.message };
};

/**
 * Read a vet report on the phone (no upload).
 * @param {(ondevice) => Promise<object>} task  e.g. (od) => od.extractDocument(uri, mimeType, opts)
 * @returns {Promise<object>} the reading
 * @throws the errors runDeviceScan throws; code "no_text" when there was nothing to read
 */
export const readReportOnPhone = async (task) => {
  const outcome = await runOnPhone(task);
  if (outcome.ok) return outcome.result;
  throw outcome.userError ? deviceUserError(outcome) : deviceProblem(outcome);
};

// The backend could not be reached, failed (offline, timeout, 5xx) or asked
// to slow down (429): the phone's finished result is kept, never thrown away.
const isSaveUnavailable = (err) =>
  !err?.response || err.response.status >= 500 || err.response.status === 429;

/** The backend refused the phone's result itself (400 INVALID_DEVICE_RESULT), not the file. */
export const isResultRefused = (err) =>
  (err?.response?.status ?? err?.status) === 400
  && (err?.response?.data ?? err?.data)?.code === "INVALID_DEVICE_RESULT";

/**
 * Run an AI task on the phone, then upload the file + result.
 *
 * @param {object} opts
 * @param {(ondevice) => Promise<object>} opts.runOnDevice  e.g. (od) => od.detectBreed("dog", uri)
 * @param {() => FormData} opts.buildForm   a fresh form with the file and fields
 * @param {(FormData) => Promise<{data}>} opts.upload   the existing API call
 * @param {string} [opts.field]   "device_result" (AI) or "device_ocr" (vet reports)
 * @param {boolean} [opts.saveUnread]   vet reports: a report the phone can't
 *   read is still saved (as a failed reading), so it can be read again or
 *   filled in by hand. A locked or empty PDF is still refused.
 * @param {boolean} [opts.keepUnsaved]   AI: if the backend can't be reached or
 *   refuses the result, still return the phone's result (not saved to history)
 * @param {{ enqueue: (payload) => { id, status, promise } } | null} [opts.background]
 *   save in the background instead of waiting for the upload
 *   (services/scanSync backgroundSaver): the save is queued and the result
 *   returned at once.
 * @param {(stage: "device"|"save") => void} [opts.onStage]
 * @returns {Promise<{ response, deviceResult, deviceError?, saveError?, save? }>}
 *   response is null when keepUnsaved kicked in (see saveError) or the save was
 *   queued (`save`: { id, status: "pending", promise }). deviceResult is null
 *   and deviceError set when an unread report was saved (saveUnread).
 * @throws the same errors as `upload`, a rejection of the file shaped like one
 *   (deviceUserError), or a deviceProblem when the phone couldn't finish.
 */
export const runDeviceScan = async ({
  runOnDevice,
  buildForm,
  upload,
  field = "device_result",
  saveUnread = false,
  keepUnsaved = false,
  background = null,
  onStage,
}) => {
  onStage?.("device");
  const outcome = await runOnPhone(runOnDevice);

  let payload;
  if (outcome.ok) {
    payload = outcome.result;
    if (__DEV__) console.log(`[ondevice] ${field} ok`, JSON.stringify(outcome.timings || {}));
  } else if (saveUnread && !(outcome.userError && deviceErrorKey(outcome) === "invalid_input")) {
    payload = unreadReport(outcome.userError ? outcome.body?.message || outcome.message : null);
  } else {
    throw outcome.userError ? deviceUserError(outcome) : deviceProblem(outcome);
  }
  const done = { deviceResult: outcome.ok ? payload : null, deviceError: outcome.ok ? null : payload };

  if (background) {
    let save = null;
    try {
      save = background.enqueue(payload);
    } catch (err) {
      // Couldn't queue (e.g. signed out meanwhile): save synchronously below.
      if (__DEV__) console.warn("[ondevice] could not queue the save:", err?.message || err);
    }
    if (save) return { response: null, ...done, save };
  }

  onStage?.("save");
  const send = (result) => {
    const form = buildForm();
    form.append(field, JSON.stringify(result));
    return upload(form);
  };
  try {
    return { response: await send(payload), ...done };
  } catch (err) {
    const refused = isResultRefused(err);
    if (__DEV__ && refused) console.warn("[ondevice] backend refused the device result:", err.message);
    if (outcome.ok && saveUnread && refused) {
      // Keep the report itself: it can be filled in by hand.
      const unread = unreadReport();
      return { response: await send(unread), deviceResult: null, deviceError: unread };
    }
    if (keepUnsaved && outcome.ok && (refused || isSaveUnavailable(err))) {
      return { response: null, ...done, saveError: err };
    }
    throw err;
  }
};
