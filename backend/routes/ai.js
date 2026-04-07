const express = require("express");
const router = express.Router();
const {
  detectEmotion,
  detectCatEmotion,
  detectDogEmotion,
  detectEyeDisease,
  detectBreed,
  getAIPredictions,
} = require("../controllers/aiController");
const { verifyToken } = require("../middleware/auth");
const upload = require("../middleware/upload");

router.use(verifyToken);
router.get("/predictions", getAIPredictions);
router.post("/emotion", upload.single("audio"), detectEmotion);
router.post("/emotion/cat", upload.single("audio"), detectCatEmotion);
router.post("/emotion/dog", upload.single("audio"), detectDogEmotion);
router.post("/eye-disease", upload.single("image"), detectEyeDisease);
router.post("/breed", upload.single("image"), detectBreed);

module.exports = router;
