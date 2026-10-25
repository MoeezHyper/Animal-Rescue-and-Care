const axios = require("axios");
const FormData = require("form-data");
const supabase = require("../config/supabase");
const { uploadFile } = require("../utils/storageUpload");
const { canAccessPet } = require("../utils/access");
const cache = require("../utils/cache");

const AI_TTL = 60; // 1 minute

// Cache key helpers
const aiAllKey    = (userId) => `ai_predictions_all_${userId}`;
const aiPetKey    = (userId, petId) => `ai_predictions_pet_${petId}_user_${userId}`;
const aiTypeKey   = (userId, type) => `ai_predictions_type_${type}_user_${userId}`;


const FLASK_URL = process.env.FLASK_AI_URL || "http://localhost:5001";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// FormData sends missing values as the strings "null"/"undefined"; those (and
// anything that isn't a UUID) must never reach the uuid pet_id column.
const normalizePetId = (raw) => {
  if (raw === undefined || raw === null) return null;
  const value = String(raw).trim();
  if (!value || value === "null" || value === "undefined") return null;
  return UUID_RE.test(value) ? value : null;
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


// Generic function to call Flask AI
const callFlaskAI = async (endpoint, fileBuffer, mimetype, originalname) => {
  const maxAttempts = 2;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const form = new FormData();
      form.append("file", fileBuffer, {
        filename: originalname || "upload",
        contentType: mimetype,
      });
      const response = await axios.post(`${FLASK_URL}${endpoint}`, form, {
        headers: form.getHeaders(),
        timeout: 60000,
        maxContentLength: Infinity,
        maxBodyLength: Infinity,
      });
      return response.data;
    } catch (err) {
      lastError = err;
      const shouldRetry =
        !err.response &&
        ["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE"].includes(
          err.code,
        ) &&
        attempt < maxAttempts;

      if (!shouldRetry) break;
      await sleep(800);
    }
  }

  throw lastError;
};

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
        details: data.details,
      },
    };
  }

  if (err?.code === "ECONNABORTED") {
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

  return {
    status: 502,
    body: {
      success: false,
      error: "ai_service_unavailable",
      code: "AI_SERVICE_UNAVAILABLE",
      message: "AI service unavailable. Please try again later.",
      details: err?.message,
    },
  };
};

/**
 * Shared flow: validate → run inference → store the input file → save history.
 * The file is only uploaded to storage after a successful prediction, so
 * rejected uploads (wrong species, no detection, corrupt file) aren't stored.
 */
const runPrediction = async (req, res, { endpoint, folder, predictionType, fileLabel, afterSave }) => {
  try {
    if (!req.file)
      return res
        .status(400)
        .json({ success: false, message: `${fileLabel} required` });

    const { petId, warning: petWarning } = await resolvePetId(req.body?.pet_id, req.user);

    let result;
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
    res.json(response);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── Emotion Detection ────────────────────────────────────────────────────────
const detectEmotionByType = (req, res, petType) =>
  runPrediction(req, res, {
    endpoint: `/predict/emotion/${petType}`,
    folder: "audio",
    predictionType: petType === "dog" ? "emotion_dog" : "emotion_cat",
    fileLabel: "Audio file",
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
    const { type } = req.query;

    // Build a deterministic cache key based on the query parameters
    let cacheKey;
    if (pet_id) {
      cacheKey = aiPetKey(req.user.id, pet_id);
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
    const { data, error } = await query;
    if (error) throw error;

    cache.set(cacheKey, data, AI_TTL);
    res.json({ success: true, predictions: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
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
