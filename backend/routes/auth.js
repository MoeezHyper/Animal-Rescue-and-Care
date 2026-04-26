const express = require("express");
const router = express.Router();
const {
  getMe,
  checkEmailAvailability,
} = require("../controllers/authController");
const { verifyToken } = require("../middleware/auth");

router.get("/email-available", checkEmailAvailability);
router.get("/me", verifyToken, getMe);

module.exports = router;
