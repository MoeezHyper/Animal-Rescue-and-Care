const supabase = require("../config/supabase");

const normalizeEmail = (email) =>
  String(email || "")
    .trim()
    .toLowerCase();

// ─── Get Me ───────────────────────────────────────────────────────────────────
const getMe = async (req, res) => {
  try {
    // req.user is loaded in the auth middleware from public.users natively
    res.json({ success: true, user: req.user });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── Check Email Availability ────────────────────────────────────────────────
const checkEmailAvailability = async (req, res) => {
  try {
    const email = normalizeEmail(req.query?.email || req.body?.email);

    if (!email) {
      return res.status(400).json({
        success: false,
        message: "Email is required",
      });
    }

    const { data, error } = await supabase
      .from("users")
      .select("id")
      .eq("email", email)
      .limit(1);

    if (error) {
      // Keep signup flow resilient even if this pre-check cannot be completed.
      return res.json({
        success: true,
        available: true,
        checked: false,
      });
    }

    const available = !data || data.length === 0;
    return res.json({ success: true, available, checked: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = { getMe, checkEmailAvailability };
