const supabase = require("../config/supabase");
const { uploadFile } = require("../utils/storageUpload");
const { canAccessPet } = require("../utils/access");
const cache = require("../utils/cache");
const { handleError } = require("../utils/http");
const { isUuid } = require("../utils/validation");
const flask = require("../services/flaskClient");
const device = require("../utils/deviceResults");
const clientScan = require("../utils/clientScan");

const AI_TTL = 60; // 1 minute
const INFERENCE_TIMEOUT_MS = 60000;
const HISTORY_LIMIT = 500;

const PREDICTION_TYPES = [
  "emotion", "emotion_cat", "emotion_dog",
  "eye_disease", "eye_disease_cat", "eye_disease_dog",
  "breed", "breed_cat", "breed_dog",
];

// Cache key helpers. Pet keys must keep the `ai_predictions_pet_${petId}_`
// prefix: petController and savePrediction invalidate by that pattern.
const aiAllKey    = (userId) => `ai_predictions_all_${userId}`;
const aiPetKey    = (userId, petId, type) => `ai_predictions_pet_${petId}_user_${userId}_type_${type || "all"}`;
const aiTypeKey   = (userId, type) => `ai_predictions_type_${type}_user_${userId}`;

// FormData sends missing values as the strings "null"/"undefined"; those (and
// anything that isn't a UUID) must never reach the uuid pet_id column.
const normalizePetId = (raw) => {
  if (raw === undefined || raw === null) return null;
  const value = String(raw).trim();
  if (!value || value === "null" || value === "undefined") return null;
  return isUuid(value) ? value : null;
};

/**
 * Resolve the pet a prediction should be attached to. Only pets the user may
 * access (owner, admin, or vet with an appointment) are linked; otherwise the
 * prediction is still produced but saved without a pet.
 */
const resolvePetId = async (rawPetId, user) => {
  const petId = normalizePetId(rawPetId);
  if (!petId) return { petId: null, warning: null };
  try {
    if (await canAccessPet(petId, user)) return { petId, warning: null };
  } catch (err) {
    console.error("Pet access check failed:", err.message);
  }
  return { petId: null, warning: "Selected pet was not found; result saved without a pet." };
};

// Flask returns confidence on a 0–1 scale. Convert to a 0–100 percentage for
// the DECIMAL(5,2) column, never producing NaN.
const toPercent = (value) => {
  const n = Number(value);
  if (value === null || value === undefined || !Number.isFinite(n)) return null;
  const pct = n <= 1 ? n * 100 : n; // tolerate an already-percentage value
  return Math.round(Math.min(Math.max(pct, 0), 100) * 100) / 100;
};

const savePrediction = async (payload) => {
  const { data, error } = await supabase
    .from("ai_predictions")
    .insert(payload)
    .select("*")
    .single();

  if (error) {
    console.error("Failed to save AI prediction:", error.message);
    return { data: null, error };
  }

  // Invalidate the AI prediction cache keys this new scan affects so the next
  // history fetch includes it.
  if (payload.user_id) {
    cache.invalidate(aiAllKey(payload.user_id));
    cache.invalidate(aiTypeKey(payload.user_id, payload.prediction_type));
    if (payload.pet_id) {
      // Any user viewing this pet's history (owner or vet) must see it.
      cache.invalidatePattern(`ai_predictions_pet_${payload.pet_id}_`);
    }
  }

  return { data, error: null };
};


// Generic function to call Flask AI (retries once on connection errors).
const callFlaskAI = (endpoint, fileBuffer, mimetype, originalname) =>
  flask.postFile(endpoint, fileBuffer, {
    mimetype,
    filename: originalname || "upload",
    timeout: INFERENCE_TIMEOUT_MS,
  });

// Errors caused by the user's input. Flask's structured payload
// ({ error, code, message, detected_species, ... }) is forwarded unchanged.
const USER_INPUT_ERROR_STATUS = {
  audio_mismatch: 422,
  image_mismatch: 422,
  species_mismatch: 422,
  no_detection: 422,
  low_confidence: 422,
  invalid_input: 400,
  empty_file: 400,
  no_file: 400,
  upload_too_large: 413,
};

/**
 * Map an axios error from Flask to { status, body } for the client.
 * Each Flask error code is forwarded as-is (previously every 422 was labelled
 * audio_mismatch, which broke the image endpoints).
 */
const extractFlaskError = (err) => {
  const data = err?.response?.data;
  if (data && typeof data === "object") {
    const errCode = data.error;
    const { http_status: _ignored, ...rest } = data;

    if (errCode && USER_INPUT_ERROR_STATUS[errCode]) {
      return {
        status: USER_INPUT_ERROR_STATUS[errCode],
        body: {
          success: false,
          ...rest,
          error: errCode,
          code: data.code || errCode.toUpperCase(),
          message: data.message || "The uploaded file could not be analysed.",
        },
      };
    }

    const upstream = err.response.status;
    if (upstream >= 500) console.error("AI service error:", upstream, errCode || "", data.message || "");
    return {
      status: upstream === 504 ? 504 : upstream >= 500 ? 502 : upstream || 502,
      body: {
        success: false,
        error: errCode || "ai_service_error",
        code: data.code || "AI_SERVICE_ERROR",
        message:
          upstream === 504
            ? "AI analysis timed out. Please try again with a shorter or clearer file."
            : data.message || "AI service error",
      },
    };
  }

  if (flask.isTimeout(err)) {
    return {
      status: 504,
      body: {
        success: false,
        error: "inference_timeout",
        code: "INFERENCE_TIMEOUT",
        message: "AI service timed out while processing the file. Please try again.",
      },
    };
  }

  // Not reachable (service down / wrong FLASK_AI_URL) → 503; anything else
  // (malformed response, unexpected failure) → 502. Details stay in the log.
  console.error("AI service call failed:", err?.code || err?.response?.status || "", err?.message);
  return {
    status: flask.isUnreachable(err) ? 503 : 502,
    body: {
      success: false,
      error: "ai_service_unavailable",
      code: "AI_SERVICE_UNAVAILABLE",
      message: "AI service unavailable. Please try again later.",
    },
  };
};

/**
 * A result the app already computed on the phone: optional multipart text
 * field `device_result` (JSON). Returns undefined when absent, otherwise the
 * validated result marked engine:'device'. Throws DeviceResultError if invalid.
 */
const readDeviceResult = (req, validateDevice) => {
  const raw = device.parseDeviceField(req.body?.device_result, "device_result");
  return raw === undefined ? undefined : device.markDevice(validateDevice(raw));
};

/**
 * Shared flow: validate → run inference → store the input file → save history.
 * The file is only uploaded to storage after a successful prediction, so
 * rejected uploads (wrong species, no detection, corrupt file) aren't stored.
 * With a valid `device_result` the Flask call is skipped and that result is
 * stored instead; storage, history and afterSave behave exactly the same.
 * An optional `client_scan_id` (UUID) makes the upload idempotent per user:
 * re-sending it returns the row saved the first time (utils/clientScan.js).
 */
const runPrediction = async (req, res, opts) => {
  try {
    if (!req.file)
      return res
        .status(400)
        .json({ success: false, message: `${opts.fileLabel} required` });

    let result;
    try {
      result = readDeviceResult(req, opts.validateDevice);
    } catch (err) {
      if (err instanceof device.DeviceResultError) {
        return res.status(400).json(device.invalidDeviceBody("device_result", err));
      }
      throw err;
    }

    let clientScanId;
    try {
      clientScanId = clientScan.parseClientScanId(req.body?.client_scan_id);
    } catch (err) {
      if (err instanceof clientScan.ClientScanIdError) {
        return res.status(400).json(clientScan.invalidClientScanBody(err));
      }
      throw err;
    }

    if (!clientScanId) return await predictAndSave(req, res, opts, result, null);

    // A retry of an upload that already went through: answer with the saved
    // row (no second inference, file upload, history row or breed update).
    return await clientScan.withScanLock(`ai:${req.user.id}:${clientScanId}`, async () => {
      const existing = await findPredictionByClientScanId(req.user.id, clientScanId);
      if (existing) return res.json({ success: true, prediction: existing, duplicate: true });
      return predictAndSave(req, res, opts, result, clientScanId);
    });
  } catch (err) {
    handleError(res, err, `runPrediction(${opts.predictionType})`);
  }
};

/** The user's prediction saved earlier with this client_scan_id, or null. */
const findPredictionByClientScanId = async (userId, clientScanId) => {
  const { data, error } = await supabase
    .from("ai_predictions")
    .select("*")
    .eq("user_id", userId)
    .eq("result->>client_scan_id", clientScanId)
    .order("created_at", { ascending: true })
    .limit(1);
  if (error) throw error;
  return data?.[0] || null;
};

/** Inference (unless the phone already did it) → store the file → save history. */
const predictAndSave = async (req, res, { endpoint, folder, predictionType, afterSave }, deviceResult, clientScanId) => {
  let result = deviceResult;
  const { petId, warning: petWarning } = await resolvePetId(req.body?.pet_id, req.user);

  if (result === undefined) {
    try {
      result = await callFlaskAI(
        endpoint,
        req.file.buffer,
        req.file.mimetype,
        req.file.originalname,
      );
    } catch (flaskErr) {
      const { status, body } = extractFlaskError(flaskErr);
      return res.status(status).json(body);
    }
  }

  let input_url = null;
  let uploadWarning = null;
  try {
    const uploadResult = await uploadFile(req.file.buffer, folder, req.file.mimetype);
    input_url = uploadResult.secure_url;
  } catch (uploadErr) {
    console.error("AI input upload failed:", uploadErr.message);
    uploadWarning = "The uploaded file could not be stored.";
  }

  const confidence = toPercent(result?.confidence);
  // Kept with the result so a retried upload finds this row (see clientScan).
  if (clientScanId && result && typeof result === "object") result = { ...result, client_scan_id: clientScanId };

  const saveResult = await savePrediction({
    pet_id: petId,
    user_id: req.user.id,
    prediction_type: predictionType,
    input_url,
    result,
    confidence,
  });

  if (afterSave) await afterSave({ result, petId });

  const warnings = [petWarning, uploadWarning].filter(Boolean);

  if (!saveResult.data) {
    return res.json({
      success: true,
      prediction: { result, confidence, input_url, pet_id: petId },
      warning: [
        "Prediction generated, but history save is pending profile sync",
        ...warnings,
      ].join(" "),
    });
  }

  const response = { success: true, prediction: saveResult.data };
  if (warnings.length) response.warning = warnings.join(" ");
  return res.json(response);
};

// ─── Emotion Detection ────────────────────────────────────────────────────────
const detectEmotionByType = (req, res, petType) =>
  runPrediction(req, res, {
    endpoint: `/predict/emotion/${petType}`,
    folder: "audio",
    predictionType: petType === "dog" ? "emotion_dog" : "emotion_cat",
    fileLabel: "Audio file",
    validateDevice: (r) => device.validateEmotion(r, petType),
  });

const detectEmotion = async (req, res) => {
  const requestedType = req.body?.pet_type;
  const petType = requestedType === "dog" ? "dog" : "cat";
  return detectEmotionByType(req, res, petType);
};

const detectCatEmotion = async (req, res) => {
  return detectEmotionByType(req, res, "cat");
};

const detectDogEmotion = async (req, res) => {
  return detectEmotionByType(req, res, "dog");
};

// ─── Eye Disease Detection ────────────────────────────────────────────────────
const detectEyeDiseaseByType = (req, res, petType) =>
  runPrediction(req, res, {
    endpoint: `/predict/eye-disease/${petType}`,
    folder: "eye-scans",
    predictionType: `eye_disease_${petType}`,
    fileLabel: "Image",
    validateDevice: (r) => device.validateEyeDisease(r, petType),
  });

// Flask has no generic eye-disease route, so pick the model from pet_type.
const detectEyeDisease = async (req, res) => {
  const petType = req.body?.pet_type === "dog" ? "dog" : "cat";
  return detectEyeDiseaseByType(req, res, petType);
};

const detectCatEyeDisease = async (req, res) => {
  return detectEyeDiseaseByType(req, res, "cat");
};

const detectDogEyeDisease = async (req, res) => {
  return detectEyeDiseaseByType(req, res, "dog");
};

// ─── Breed Detection ──────────────────────────────────────────────────────────
const updatePetBreed = (req) => async ({ result, petId }) => {
  if (!petId || !result?.breed) return;
  // Mixed breeds are stored with their label (e.g. "Beagle / Pug mix").
  const breed = result.is_mixed && result.mixed_label ? result.mixed_label : result.breed;
  try {
    // Only the owner's pet record is changed, even if a vet ran the scan.
    const { error } = await supabase
      .from("pets")
      .update({ breed })
      .eq("id", petId)
      .eq("owner_id", req.user.id);
    if (error) throw error;
    // Invalidate the server-side pets cache so the next pet list fetch includes the new breed
    cache.invalidate(`pets_${req.user.id}`);
  } catch (dbErr) {
    console.error("Failed to automatically update pet breed column:", dbErr.message || dbErr);
  }
};

const detectBreedByType = (req, res, species) =>
  runPrediction(req, res, {
    endpoint: species ? `/predict/breed/${species}` : "/predict/breed",
    folder: "breed-detection",
    predictionType: species ? `breed_${species}` : "breed",
    fileLabel: "Image",
    afterSave: updatePetBreed(req),
    validateDevice: (r) => device.validateBreed(r, species || null),
  });

const detectBreed = async (req, res) => {
  return detectBreedByType(req, res, null);
};

const detectCatBreed = async (req, res) => {
  return detectBreedByType(req, res, "cat");
};

const detectDogBreed = async (req, res) => {
  return detectBreedByType(req, res, "dog");
};

// ─── Get AI History ───────────────────────────────────────────────────────────
const getAIPredictions = async (req, res) => {
  try {
    const pet_id = normalizePetId(req.query.pet_id);
    const type = req.query.type ? String(req.query.type) : null;
    if (type && !PREDICTION_TYPES.includes(type)) {
      return res.status(400).json({ success: false, message: `type must be one of: ${PREDICTION_TYPES.join(", ")}` });
    }

    // Deterministic cache key covering every filter in the query.
    let cacheKey;
    if (pet_id) {
      cacheKey = aiPetKey(req.user.id, pet_id, type);
    } else if (type) {
      cacheKey = aiTypeKey(req.user.id, type);
    } else {
      cacheKey = aiAllKey(req.user.id);
    }

    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json({ success: true, predictions: cached, cached: true });
    }

    let query = supabase
      .from("ai_predictions")
      .select("*")
      .eq("user_id", req.user.id)
      .order("created_at", { ascending: false });
    if (pet_id) query = query.eq("pet_id", pet_id);
    if (type) query = query.eq("prediction_type", type);
    const { data, error } = await query.limit(HISTORY_LIMIT);
    if (error) throw error;

    cache.set(cacheKey, data, AI_TTL);
    res.json({ success: true, predictions: data });
  } catch (err) {
    handleError(res, err, "getAIPredictions");
  }
};


module.exports = {
  detectEmotion,
  detectCatEmotion,
  detectDogEmotion,
  detectCatEyeDisease,
  detectDogEyeDisease,
  detectEyeDisease,
  detectBreed,
  detectCatBreed,
  detectDogBreed,
  getAIPredictions,
  // exported for tests
  _internal: { normalizePetId, toPercent, extractFlaskError },
};
