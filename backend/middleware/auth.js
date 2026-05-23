const jwt = require("jsonwebtoken");
const supabase = require("../config/supabase");

const ALLOWED_ROLES = new Set(["user", "vet", "ngo", "admin"]);

// Verify Supabase Token
const verifyToken = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res
        .status(401)
        .json({ success: false, message: "No token provided" });
    }

    const token = authHeader.split(" ")[1];

    // Validate the token against Supabase Auth
    const {
      data: { user: authUser },
      error: authError,
    } = await supabase.auth.getUser(token);

    if (authError || !authUser) {
      return res
        .status(401)
        .json({ success: false, message: "Invalid or expired identity" });
    }

    // Fetch fresh user from public.users
    let { data: user, error } = await supabase
      .from("users")
      .select("id, email, role, name")
      .eq("id", authUser.id)
      .single();

    const metadata = authUser.user_metadata || {};
    const expectedRole = ALLOWED_ROLES.has(metadata.role) ? metadata.role : "user";

    if (error || !user) {
      // Auto-create profile when trigger sync is delayed or missing.
      const { error: createError } = await supabase.from("users").upsert(
        {
          id: authUser.id,
          email: authUser.email,
          name: metadata.name || metadata.full_name || "User",
          role: expectedRole,
          avatar_url: metadata.avatar_url || null,
        },
        { onConflict: "id" },
      );

      if (createError) {
        req.user = {
          id: authUser.id,
          email: authUser.email,
          role: expectedRole,
          name: metadata.name || metadata.full_name || "User",
        };
        return next();
      }

      const retry = await supabase
        .from("users")
        .select("id, email, role, name")
        .eq("id", authUser.id)
        .single();

      user = retry.data;
      error = retry.error;
    } else if (user.role !== expectedRole) {
      // Auto-sync role when there is a mismatch between auth.users metadata and public.users
      const { error: updateError } = await supabase
        .from("users")
        .update({ role: expectedRole })
        .eq("id", authUser.id);
      
      if (!updateError) {
        user.role = expectedRole;
      }
    }

    if (error || !user) {
      req.user = {
        id: authUser.id,
        email: authUser.email,
        role: expectedRole,
        name: metadata.name || metadata.full_name || "User",
      };
      return next();
    }

    req.user = user;
    next();
  } catch (err) {
    return res
      .status(401)
      .json({ success: false, message: "Invalid or expired token" });
  }
};

// Role authorization middleware factory
const authorizeRoles = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `Access denied. Required role: ${roles.join(" or ")}`,
      });
    }
    next();
  };
};

module.exports = { verifyToken, authorizeRoles };
