const supabase = require("../config/supabase");
const { SELF_ASSIGNABLE_ROLES } = require("../middleware/auth");
const { handleError } = require("../utils/http");
const { invalidateRoleLists } = require("../utils/cacheKeys");

const normalizeEmail = (email) =>
  String(email || "")
    .trim()
    .toLowerCase();

// ─── Get Me ───────────────────────────────────────────────────────────────────
const getMe = (req, res) => {
  // req.user is loaded from public.users by the auth middleware.
  res.json({ success: true, user: req.user });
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
    // Exact-match lookup on a well-formed address only; the response is a
    // single boolean, so this can't be used to list or search accounts.
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: "Invalid email" });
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
    console.error("checkEmailAvailability:", err?.message || err);
    return res.status(500).json({ success: false, message: "Email check failed" });
  }
};

// ─── Sync Role (after Google OAuth) ──────────────────────────────────────────
const syncRole = async (req, res) => {
  try {
    const role = req.body?.role;

    if (!role || !SELF_ASSIGNABLE_ROLES.has(role)) {
      return res.status(400).json({
        success: false,
        message: `Invalid role. Must be one of: ${[...SELF_ASSIGNABLE_ROLES].join(", ")}`,
      });
    }

    // req.user is populated by verifyToken middleware
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ success: false, message: "Not authenticated" });
    }

    // A role can only be picked once, while the account is still a plain "user"
    // (the Google sign-up flow). Vets/NGOs/admins cannot change their role here.
    if (req.user.role === role) {
      return res.json({ success: true, role });
    }
    if (req.user.role !== "user") {
      return res.status(403).json({ success: false, message: "Role has already been set" });
    }

    const { data: updated, error } = await supabase
      .from("users")
      .update({ role })
      .eq("id", userId)
      .eq("role", "user")
      .select("role");

    if (error) throw error;
    // The new role must apply to the very next request, and the vet directory /
    // rescuer list must include (or drop) this user.
    invalidateRoleLists(userId);

    // Nothing updated: the role was changed concurrently; report the real one.
    if (!updated?.length) {
      const { data: current, error: readErr } = await supabase
        .from("users").select("role").eq("id", userId).maybeSingle();
      if (readErr) throw readErr;
      if (current?.role !== role) {
        return res.status(403).json({ success: false, message: "Role has already been set" });
      }
    }

    return res.json({ success: true, role });
  } catch (err) {
    return handleError(res, err, "syncRole");
  }
};

module.exports = { getMe, checkEmailAvailability, syncRole };
