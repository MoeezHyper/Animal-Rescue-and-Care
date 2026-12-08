const express = require("express");
const router = express.Router();
const {
  getMe,
  checkEmailAvailability,
  syncRole,
} = require("../controllers/authController");
const { verifyToken } = require("../middleware/auth");
const { emailCheckLimiter } = require("../middleware/rateLimits");

// Unauthenticated (signup screen) — throttled per IP against email enumeration.
router.get("/email-available", emailCheckLimiter, checkEmailAvailability);
router.get("/me", verifyToken, getMe);
router.post("/sync-role", verifyToken, syncRole);

module.exports = router;
