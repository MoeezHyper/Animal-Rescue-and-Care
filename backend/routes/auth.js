const express = require("express");
const router = express.Router();
const {
  getMe,
  checkEmailAvailability,
  syncRole,
} = require("../controllers/authController");
const { verifyToken } = require("../middleware/auth");

// Unauthenticated (used by the signup screen), so throttle it per IP to make
// bulk email enumeration impractical. In-memory: fine for a single instance.
const EMAIL_CHECK_WINDOW_MS = 60 * 1000;
const EMAIL_CHECK_MAX = 10;
const emailCheckHits = new Map();
const throttleEmailCheck = (req, res, next) => {
  const now = Date.now();
  const key = req.ip || "unknown";
  const entry = emailCheckHits.get(key);
  if (!entry || now - entry.start > EMAIL_CHECK_WINDOW_MS) {
    emailCheckHits.set(key, { start: now, count: 1 });
    if (emailCheckHits.size > 10000) {
      for (const [k, v] of emailCheckHits) {
        if (now - v.start > EMAIL_CHECK_WINDOW_MS) emailCheckHits.delete(k);
      }
    }
    return next();
  }
  entry.count += 1;
  if (entry.count > EMAIL_CHECK_MAX) {
    return res
      .status(429)
      .json({ success: false, message: "Too many requests. Please try again shortly." });
  }
  return next();
};

router.get("/email-available", throttleEmailCheck, checkEmailAvailability);
router.get("/me", verifyToken, getMe);
router.post("/sync-role", verifyToken, syncRole);

module.exports = router;
