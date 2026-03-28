const supabase = require('../config/supabase');

// ─── Get Me ───────────────────────────────────────────────────────────────────
const getMe = async (req, res) => {
  try {
    // req.user is loaded in the auth middleware from public.users natively
    res.json({ success: true, user: req.user });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = { getMe };
