const crypto = require("crypto");
const supabase = require("../config/supabase");
const cache = require("../utils/cache");
const { TTL, keys } = require("../utils/cacheKeys");
const { isUuid } = require("../utils/validation");

// Roles a user may pick for themselves. "admin" is only ever granted by
// editing public.users directly — never from client-supplied data.
const SELF_ASSIGNABLE_ROLES = new Set(["user", "vet", "ngo"]);

const PROFILE_SELECT = "id, email, role, name";

/**
 * Read `sub` / `exp` from a JWT WITHOUT verifying it. Only used to start the
 * profile lookup early and to build the cache key — nothing is trusted until
 * Supabase Auth has validated the token and returned the same user id.
 */
const peekJwt = (token) => {
  try {
    const part = String(token).split(".")[1];
    if (!part) return null;
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    if (!payload || !isUuid(payload.sub)) return null;
    return { sub: payload.sub, exp: Number(payload.exp) || 0 };
  } catch {
    return null;
  }
};

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("base64url");

const loadProfile = (id) =>
  supabase.from("users").select(PROFILE_SELECT).eq("id", id).maybeSingle();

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

    // Short-lived cache of verified token → profile. Saves two Supabase round
    // trips per request; the key includes a hash of the whole token, so a
    // forged token can never hit another token's entry.
    const claims = token ? peekJwt(token) : null;
    const nowSec = Date.now() / 1000;
    const cacheKey = claims && claims.exp > nowSec ? keys.auth(claims.sub, hashToken(token)) : null;
    if (cacheKey) {
      const cached = cache.get(cacheKey);
      if (cached) {
        req.user = { ...cached };
        return next();
      }
    }

    // Validate the token against Supabase Auth; the profile read for the
    // (still unverified) user id runs at the same time and is only used once
    // the token is confirmed to belong to that user.
    const [authResult, early] = await Promise.all([
      supabase.auth.getUser(token),
      claims ? loadProfile(claims.sub) : null,
    ]);
    const {
      data: { user: authUser },
      error: authError,
    } = authResult;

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
    let { data: user, error: profileError } =
      early && claims.sub === authUser.id ? early : await loadProfile(authUser.id);

    // A failed lookup must not fall through to the auto-create path below,
    // which would otherwise risk overwriting the stored role.
    if (profileError) {
      return res
        .status(503)
        .json({ success: false, message: "Could not load user profile" });
    }

    let cacheable = Boolean(user);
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
        .select(PROFILE_SELECT)
        .single();

      if (createError) {
        // Most likely the signup trigger inserted the row in the meantime.
        const { data: existing } = await loadProfile(authUser.id);
        // If the profile still can't be read, continue with least privilege.
        cacheable = Boolean(existing);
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

    if (cacheKey && cacheable && claims.sub === user.id) {
      const ttl = Math.min(TTL.AUTH, Math.floor(claims.exp - Date.now() / 1000));
      if (ttl > 0) cache.set(cacheKey, { ...user }, ttl);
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
