const express = require("express");
const router = express.Router();
const {
  getMe,
  checkEmailAvailability,
  syncRole,
} = require("../controllers/authController");
const { verifyToken } = require("../middleware/auth");

router.get("/email-available", checkEmailAvailability);
router.get("/me", verifyToken, getMe);
router.post("/sync-role", verifyToken, syncRole);

module.exports = router;
