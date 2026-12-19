const crypto = require("crypto");
const supabase = require("../config/supabase");
const cache = require("../utils/cache");
const { TTL, keys } = require("../utils/cacheKeys");
const { isUuid } = require("../utils/validation");
const { sanitizeRegion } = require("../utils/region");
const { createExpiringSet, envBool, envInt, ipKey: ipKeyOf } = require("../utils/rateLimit");
const { authFailLimiter, applyUserLimits } = require("./rateLimits");

// Roles a user may pick for themselves. "admin" is only ever granted by
// editing public.users directly - never from client-supplied data.
const SELF_ASSIGNABLE_ROLES = new Set(["user", "vet", "ngo"]);

const PROFILE_SELECT = "id, email, role, name";

/**
 * Read `sub` / `exp` from a JWT WITHOUT verifying it. Only used to start the
 * profile lookup early and to build the cache key - nothing is trusted until
 * Supabase Auth has validated the token and returned the same user id.
 */
const peekJwt = (token) => {
  try {
    const part = String(token).split(".")[1];
    if (!part) return null;
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    if (!payload || !isUuid(payload.sub)) return null;
    // A real access token's exp is a JSON number; anything else counts as "no expiry".
    const exp = typeof payload.exp === "number" && Number.isFinite(payload.exp) ? payload.exp : 0;
    return { sub: payload.sub, exp };
  } catch {
    return null;
  }
};

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("base64url");

// ─── Cheap local rejections (no Supabase call) ──────────────────────────────
// AUTH_JWT_PRECHECK=1 (default): a token must look like a Supabase access
// token (3 base64url segments, UUID `sub`, numeric `exp` not in the past)
// before it is sent to Supabase Auth. The unit-test harness turns it off.
const JWT_PRECHECK = envBool("AUTH_JWT_PRECHECK", true);
const EXP_SKEW_SEC = 5;
const JWT_SHAPE = /^[A-Za-z0-9_-]+={0,2}\.[A-Za-z0-9_-]+={0,2}\.[A-Za-z0-9_-]+={0,2}$/;

const passesPrecheck = (token, claims, nowSec) =>
  JWT_SHAPE.test(token) && Boolean(claims) && claims.exp > 0 && claims.exp > nowSec - EXP_SKEW_SEC;

// Tokens Supabase rejected (sha256 → expiry), answered 401 locally for
// AUTH_NEG_CACHE_SECONDS (0 = off) or until the token's own expiry.
const NEG_CACHE_SECONDS = envInt("AUTH_NEG_CACHE_SECONDS", 300, { allowZero: true });
const rejectedTokens = createExpiringSet({ max: 10000 });
// Tokens Supabase accepted (until their expiry). Used ONLY to exempt a token
// from the failed-auth gate below, never to skip verification.
const RECENT_FALLBACK_MS = 60 * 60 * 1000;
const verifiedTokens = createExpiringSet({ max: 20000 });

const invalidIdentity = (res) =>
  res.status(401).json({ success: false, message: "Invalid or expired identity" });

const loadProfile = (id) =>
  supabase.from("users").select(PROFILE_SELECT).eq("id", id).maybeSingle();

/**
 * Validate `token` with Supabase Auth and load (or create) the profile.
 * Never throws. Resolves to one of:
 *   { kind: "ok", user }
 *   { kind: "unavailable", message }          → 503
 *   { kind: "rejected", countable }           → 401 (countable: the token itself is bad)
 *   { kind: "error" }                         → 401 (unexpected exception, logged)
 */
const verifyWithSupabase = async (token, claims, cacheKey) => {
  try {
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

    // Network/5xx trouble reaching Supabase Auth is not the client's fault -
    // answer 503 so the app doesn't treat it as an expired session.
    if (authError && (authError.name === "AuthRetryableFetchError" || authError.status >= 500)) {
      return { kind: "unavailable", message: "Authentication service unavailable" };
    }

    if (authError || !authUser) {
      // A Supabase 429 (Supabase rate limiting us) says nothing about the token.
      return { kind: "rejected", countable: authError?.status !== 429 };
    }

    // public.users.role is the source of truth. user_metadata is editable by
    // the user themselves, so it is never used to grant or change a role.
    let { data: user, error: profileError } =
      early && claims.sub === authUser.id ? early : await loadProfile(authUser.id);

    // A failed lookup must not fall through to the auto-create path below,
    // which would otherwise risk overwriting the stored role.
    if (profileError) {
      return { kind: "unavailable", message: "Could not load user profile", authUser };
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

    // The user's Region setting (country, currency, time zone) saved by the app
    // in user_metadata. Display and rules data only, never used for access.
    user = { ...user, region: sanitizeRegion(authUser.user_metadata?.region) };

    if (cacheKey && cacheable && claims.sub === user.id) {
      const ttl = Math.min(TTL.AUTH, Math.floor(claims.exp - Date.now() / 1000));
      if (ttl > 0) cache.set(cacheKey, { ...user }, ttl);
    }

    return { kind: "ok", user, authUser };
  } catch (err) {
    console.error("verifyToken:", err?.message || err);
    return { kind: "error" };
  }
};

// Verifications in progress (token hash → promise). Parallel requests with the
// same token (an app's cold start fires ~8) share one Supabase round trip.
const pendingVerifications = new Map();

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
    if (!token) return invalidIdentity(res);

    const claims = peekJwt(token);
    const nowMs = Date.now();
    const nowSec = nowMs / 1000;

    // Missing / malformed / expired tokens: 401 here, no Supabase call. The
    // app refreshes its session on a 401 and resends, as before.
    if (JWT_PRECHECK && !passesPrecheck(token, claims, nowSec)) return invalidIdentity(res);

    const tokenHash = hashToken(token);
    if (rejectedTokens.has(tokenHash)) return invalidIdentity(res);

    // Short-lived cache of verified token → profile. Saves two Supabase round
    // trips per request; the key includes a hash of the whole token, so a
    // forged token can never hit another token's entry.
    const cacheKey = claims && claims.exp > nowSec ? keys.auth(claims.sub, tokenHash) : null;
    if (cacheKey) {
      const cached = cache.get(cacheKey);
      if (cached) {
        req.user = { ...cached };
        return applyUserLimits(req, res, next);
      }
    }

    let flight = pendingVerifications.get(tokenHash);
    if (!flight) {
      // Failed-auth gate: each Supabase verification from an IP reserves one
      // unit of that IP's failure budget up front (so a parallel burst of
      // forged tokens cannot all slip through), refunded unless Supabase
      // rejects the token. Tokens already verified on this server are exempt,
      // so signed-in users behind the same carrier IP keep working.
      const ipKey = ipKeyOf(req);
      let reserved = false;
      if (!verifiedTokens.has(tokenHash)) {
        // A limiter bug must not lock everyone out: fail open (and log).
        let gate = null;
        try {
          gate = authFailLimiter.consume(ipKey);
        } catch (err) {
          authFailLimiter._failOpen(err);
        }
        if (gate && !gate.allowed) return authFailLimiter.block(req, res, ipKey, gate);
        reserved = Boolean(gate);
      }
      const recordOutcome = (outcome) => {
        const failed = outcome.kind === "rejected" && outcome.countable;
        if (reserved && !failed) authFailLimiter.refund(ipKey);
        // A token Supabase now rejects (e.g. a revoked session) loses its
        // exemption from the gate.
        if (failed) verifiedTokens.delete(tokenHash);
        if (failed && NEG_CACHE_SECONDS > 0) {
          rejectedTokens.add(tokenHash, Math.min(
            Date.now() + NEG_CACHE_SECONDS * 1000,
            claims?.exp > 0 ? claims.exp * 1000 : Infinity,
          ));
        }
        if (outcome.authUser) {
          verifiedTokens.add(
            tokenHash,
            claims?.exp > 0 && claims.sub === outcome.authUser.id ? claims.exp * 1000 : Date.now() + RECENT_FALLBACK_MS,
          );
        }
      };
      flight = verifyWithSupabase(token, claims, cacheKey).then((outcome) => {
        try {
          recordOutcome(outcome);
        } catch (err) {
          authFailLimiter._failOpen(err); // bookkeeping only; the outcome stands
        }
        return outcome;
      });
      pendingVerifications.set(tokenHash, flight);
      flight
        .finally(() => {
          if (pendingVerifications.get(tokenHash) === flight) pendingVerifications.delete(tokenHash);
        })
        .catch(() => {}); // the awaiting request handles a failure

    }

    const outcome = await flight;
    if (outcome.kind === "unavailable") {
      return res.status(503).json({ success: false, message: outcome.message });
    }
    if (outcome.kind === "rejected") return invalidIdentity(res);
    if (outcome.kind !== "ok") {
      return res
        .status(401)
        .json({ success: false, message: "Invalid or expired token" });
    }

    req.user = { ...outcome.user };
    return applyUserLimits(req, res, next);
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

module.exports = {
  verifyToken,
  authorizeRoles,
  SELF_ASSIGNABLE_ROLES,
  // tests
  _authCaches: { rejectedTokens, verifiedTokens, pendingVerifications },
};
