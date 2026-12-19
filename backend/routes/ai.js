const express = require("express");
const router = express.Router();
const {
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
  attachPrediction,
} = require("../controllers/aiController");
const { verifyToken } = require("../middleware/auth");
const upload = require("../middleware/upload");
const { aiLimiter } = require("../middleware/rateLimits");

router.use(verifyToken);
router.get("/predictions", getAIPredictions);
// Add a quick check (no pet yet) to one of your pets. Not an inference call.
router.patch("/predictions/:id", attachPrediction);

// Every POST below runs model inference on the Flask service.
router.post("/*splat", aiLimiter);
router.post("/emotion", upload.single("audio"), detectEmotion);
router.post("/emotion/cat", upload.single("audio"), detectCatEmotion);
router.post("/emotion/dog", upload.single("audio"), detectDogEmotion);
router.post("/eye-disease/cat", upload.single("image"), detectCatEyeDisease);
router.post("/eye-disease/dog", upload.single("image"), detectDogEyeDisease);
router.post("/eye-disease", upload.single("image"), detectEyeDisease);
router.post("/breed/cat", upload.single("image"), detectCatBreed);
router.post("/breed/dog", upload.single("image"), detectDogBreed);
router.post("/breed", upload.single("image"), detectBreed);

module.exports = router;
