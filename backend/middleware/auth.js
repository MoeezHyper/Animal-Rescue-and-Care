const supabase = require("../config/supabase");

// Roles a user may pick for themselves. "admin" is only ever granted by
// editing public.users directly — never from client-supplied data.
const SELF_ASSIGNABLE_ROLES = new Set(["user", "vet", "ngo"]);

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

    // Network/5xx trouble reaching Supabase Auth is not the client's fault —
    // answer 503 so the app doesn't treat it as an expired session.
    if (authError && (authError.name === "AuthRetryableFetchError" || authError.status >= 500)) {
      return res
        .status(503)
        .json({ success: false, message: "Authentication service unavailable" });
    }

    if (authError || !authUser) {
      return res
        .status(401)
        .json({ success: false, message: "Invalid or expired identity" });
    }

    // public.users.role is the source of truth. user_metadata is editable by
    // the user themselves, so it is never used to grant or change a role.
    let { data: user, error: profileError } = await supabase
      .from("users")
      .select("id, email, role, name")
      .eq("id", authUser.id)
      .maybeSingle();

    // A failed lookup must not fall through to the auto-create path below,
    // which would otherwise risk overwriting the stored role.
    if (profileError) {
      return res
        .status(503)
        .json({ success: false, message: "Could not load user profile" });
    }

    if (!user) {
      // Auto-create profile when trigger sync is delayed or missing.
      const metadata = authUser.user_metadata || {};
      const profile = {
        id: authUser.id,
        // Stored lower-case (matches the signup trigger and the unique index on lower(email)).
        email: authUser.email ? String(authUser.email).trim().toLowerCase() : authUser.email,
        name: metadata.name || metadata.full_name || "User",
        role: SELF_ASSIGNABLE_ROLES.has(metadata.role) ? metadata.role : "user",
        avatar_url: metadata.avatar_url || null,
      };

      const { data: created, error: createError } = await supabase
        .from("users")
        // ignoreDuplicates: never overwrite an existing row (and its role).
        .upsert(profile, { onConflict: "id", ignoreDuplicates: true })
        .select("id, email, role, name")
        .single();

      if (createError) {
        // Most likely the signup trigger inserted the row in the meantime.
        const { data: existing } = await supabase
          .from("users")
          .select("id, email, role, name")
          .eq("id", authUser.id)
          .maybeSingle();
        // If the profile still can't be read, continue with least privilege.
        user = existing || {
          id: profile.id,
          email: profile.email,
          name: profile.name,
          role: "user",
        };
      } else {
        user = created;
      }
    }

    req.user = user;
    next();
  } catch (err) {
    console.error("verifyToken:", err?.message || err);
    return res
      .status(401)
      .json({ success: false, message: "Invalid or expired token" });
  }
};

// Role authorization middleware factory
const authorizeRoles = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `Access denied. Required role: ${roles.join(" or ")}`,
      });
    }
    next();
  };
};

module.exports = { verifyToken, authorizeRoles, SELF_ASSIGNABLE_ROLES };
