import React, { createContext, useContext, useState, useEffect, useRef } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Alert, AppState } from "react-native";
import { supabase } from "../config/supabase";
import { axiosClient } from "../api/axiosClient";
import * as WebBrowser from "expo-web-browser";
import * as Linking from "expo-linking";
import { clearAppointmentReminders, dismissDeliveredNotifications } from "../utils/appointmentReminders";
import { clearVaccineReminders } from "../utils/vaccineReminders";
import { clearQueryCache, setQueryCacheScope } from "../utils/queryCache";
import { scanSync } from "../services/scanSync";
import { subscribeServerAddress } from "../services/serverAddress";
import { syncRegionWithAccount } from "../services/region";
import { clearRateLimitCooldowns, getRetryAfterMs } from "../utils/rateLimit";

WebBrowser.maybeCompleteAuthSession();

const AuthContext = createContext(null);
const RECOVERY_FLAG_KEY = "auth:recovery-session";
const APP_SCHEME = "animalrescue";
// Last role /auth/me returned, per user id. Only a UI fallback for when the
// backend is briefly unreachable - every request is still checked server-side.
const ROLE_CACHE_PREFIX = "auth:role:";
const KNOWN_ROLES = ["user", "vet", "ngo", "admin"];
// Retry delays after a transient /auth/me failure (503, 5xx, 429, timeout,
// offline). After a 429 the delay is at least the server's Retry-After.
const ROLE_RETRY_DELAYS_MS = [3000, 8000, 20000, 45000];

const createAppRedirectUrl = (path) =>
  Linking.createURL(path, { scheme: APP_SCHEME });

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [isRecoverySession, setIsRecoverySession] = useState(false);
  const [passwordResetCompleted, setPasswordResetCompleted] = useState(false);
  const [hasSeenWelcome, setHasSeenWelcome] = useState(false);
  const [needsRoleSelection, setNeedsRoleSelection] = useState(false);
  // Role tapped on Create account before "Continue with Google": the role
  // screen starts with it selected. Memory only; cleared on logout and once
  // the role is saved.
  const [pendingRole, setPendingRole] = useState(null);
  // Role from public.users (via GET /auth/me). This is what the backend enforces;
  // user_metadata is user-editable and must not decide what the UI shows.
  const [role, setRole] = useState("user");
  const profileRequestId = useRef(0);
  // User whose role is being resolved, and whether the last /auth/me attempt
  // failed transiently (so it gets retried instead of sticking on "user").
  const roleUserIdRef = useRef(null);
  const roleFetchFailedRef = useRef(false);
  const roleRetryTimer = useRef(null);
  const roleRetryAttempt = useRef(0);
  // Last signed-in user id (a different account clears the 429 cooldowns).
  const lastUserIdRef = useRef(null);
  // Bumped on every handleSession call so a slow, older call (e.g. still
  // waiting on /auth/me) can't overwrite a newer state such as a sign-out.
  const sessionSeq = useRef(0);
  // Resolves once persisted UI flags are read, so the first render already
  // knows about a pending recovery session (no flash of the main app).
  const bootstrapRef = useRef(Promise.resolve());
  // Auth URLs already consumed (the Linking event and openAuthSessionAsync can
  // both deliver the same OAuth redirect on Android).
  const handledUrlsRef = useRef(new Set());

  const setRecoveryMode = async (value) => {
    setIsRecoverySession(value);
    try {
      if (value) {
        await AsyncStorage.setItem(RECOVERY_FLAG_KEY, "1");
      } else {
        await AsyncStorage.removeItem(RECOVERY_FLAG_KEY);
      }
    } catch (_err) {
      // Storage failure only affects restoring the flag after a restart.
    }
  };

  // Turns an auth redirect (email confirmation, OAuth, password recovery) into
  // a session. Handles implicit (#access_token), PKCE (?code=) and token_hash
  // links. Resolves to { error } when the link carried or produced an error.
  const consumeAuthUrl = async (url) => {
    if (!url || handledUrlsRef.current.has(url)) return {};

    const hashIndex = url.indexOf("#");
    const base = hashIndex === -1 ? url : url.slice(0, hashIndex);
    const normalizedUrl =
      hashIndex === -1
        ? url
        : `${base}${base.includes("?") ? "&" : "?"}${url.slice(hashIndex + 1)}`;
    const parsed = Linking.parse(normalizedUrl);
    const params = parsed?.queryParams || {};
    const accessToken = params.access_token;
    const refreshToken = params.refresh_token;
    const code = params.code;
    const tokenHash = params.token_hash;
    const flowType = params.type;
    const linkError = params.error_description || params.error;
    const isRecoveryIntent =
      flowType === "recovery" ||
      parsed?.path === "reset-password" ||
      parsed?.hostname === "reset-password" ||
      normalizedUrl.includes("reset-password");

    // Not an auth link - nothing to do.
    if (!(accessToken && refreshToken) && !code && !tokenHash && !linkError) {
      return {};
    }
    handledUrlsRef.current.add(url);
    setPasswordResetCompleted(false);

    if (linkError) {
      // e.g. "Email link is invalid or has expired"
      return { error: new Error(String(linkError).replace(/\+/g, " ")) };
    }

    // Flag recovery before the session lands so the navigator never shows the
    // main app for a recovery session.
    if (isRecoveryIntent) await setRecoveryMode(true);

    let result;
    if (accessToken && refreshToken) {
      result = await supabase.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      });
    } else if (code) {
      // PKCE links return an auth code that must be exchanged for a session.
      result = await supabase.auth.exchangeCodeForSession(code);
    } else {
      result = await supabase.auth.verifyOtp({
        type: flowType || (isRecoveryIntent ? "recovery" : "email"),
        token_hash: tokenHash,
      });
    }

    if (result?.error) {
      if (isRecoveryIntent) await setRecoveryMode(false);
      return { error: result.error };
    }
    return {};
  };

  useEffect(() => {
    // Plain words instead of Supabase's raw message; the way forward is the
    // sign-in screen (Forgot password or Resend email).
    const showLinkError = (err) => {
      const expired = /expired|invalid/i.test(String(err?.message || ""));
      Alert.alert(
        expired ? "Link expired" : "Link problem",
        expired
          ? "This link has expired. Ask for a new one from the sign-in screen."
          : "This link didn't work. Ask for a new one from the sign-in screen.",
      );
    };
    const handleDeepLink = (url) => {
      consumeAuthUrl(url)
        .then(({ error }) => {
          if (error) showLinkError(error);
        })
        .catch(showLinkError);
    };

    bootstrapRef.current = Promise.all([
      AsyncStorage.getItem(RECOVERY_FLAG_KEY).then((flag) => {
        if (flag === "1") setIsRecoverySession(true);
      }),
      AsyncStorage.getItem("hasSeenWelcome").then((flag) => {
        if (flag === "1") setHasSeenWelcome(true);
      }),
    ]).catch(() => {});

    // Initial (persisted) session. INITIAL_SESSION is skipped below so the
    // startup profile fetch only happens once.
    supabase.auth
      .getSession()
      .then(({ data }) => handleSession(data?.session ?? null))
      .catch(() => handleSession(null));

    Linking.getInitialURL()
      .then(handleDeepLink)
      .catch(() => {});

    // Listen for auth changes
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "INITIAL_SESSION") return;
      // supabase-js awaits this callback while holding its auth lock; defer the
      // work so /auth/me (and a possible 401 -> refreshSession) can't deadlock.
      setTimeout(async () => {
        if (event === "PASSWORD_RECOVERY") await setRecoveryMode(true);
        if (event === "SIGNED_OUT") await setRecoveryMode(false);
        handleSession(session, event);
      }, 0);
    });

    const linkingSub = Linking.addEventListener("url", ({ url }) => {
      handleDeepLink(url);
    });

    // Back in the foreground: retry a role lookup that failed earlier.
    const appStateSub = AppState.addEventListener("change", (state) => {
      if (state === "active" && roleFetchFailedRef.current && roleUserIdRef.current) {
        retryProfileRole();
      }
    });

    // A new Profile → Server address: retry a role lookup that failed against the old one.
    const unsubscribeServer = subscribeServerAddress(() => {
      if (roleFetchFailedRef.current && roleUserIdRef.current) retryProfileRole();
    });

    return () => {
      subscription.unsubscribe();
      linkingSub.remove();
      appStateSub.remove();
      unsubscribeServer();
      clearRoleRetry();
    };
  }, []);

  // A role has been chosen if signup stored one, or the Google role screen was completed.
  const hasChosenRole = (userObj) =>
    Boolean(userObj?.user_metadata?.role || userObj?.user_metadata?.role_selected);

  const clearRoleRetry = () => {
    if (roleRetryTimer.current) clearTimeout(roleRetryTimer.current);
    roleRetryTimer.current = null;
  };

  const retryProfileRole = () => {
    clearRoleRetry();
    const userId = roleUserIdRef.current;
    if (userId) loadProfileRole(userId, { isRetry: true });
  };

  const loadProfileRole = async (userId, { isRetry = false } = {}) => {
    const requestId = ++profileRequestId.current;
    clearRoleRetry();
    if (!isRetry) roleRetryAttempt.current = 0;
    roleUserIdRef.current = userId || null;
    const cacheKey = userId ? `${ROLE_CACHE_PREFIX}${userId}` : null;
    try {
      // Short timeout so a slow/offline backend doesn't stall sign-in.
      // Retries are background work: held back locally while a 429 cools down.
      const { data } = await axiosClient.get("/auth/me", {
        timeout: 8000,
        ...(isRetry ? { background: true } : {}),
      });
      if (requestId !== profileRequestId.current) return;
      const nextRole = KNOWN_ROLES.includes(data?.user?.role) ? data.user.role : "user";
      roleFetchFailedRef.current = false;
      roleRetryAttempt.current = 0;
      setRole(nextRole);
      if (cacheKey) AsyncStorage.setItem(cacheKey, nextRole).catch(() => {});
    } catch (err) {
      if (requestId !== profileRequestId.current) return;
      if (err?.status === 401 || err?.status === 403) {
        // A real auth answer: least privilege.
        roleFetchFailedRef.current = false;
        setRole("user");
        return;
      }
      // Transient (503 "Authentication service unavailable", 5xx, 429 "slow
      // down", timeout, offline): keep the last known role for this account and
      // try again, instead of showing a vet/NGO/admin the pet-owner UI all session.
      roleFetchFailedRef.current = true;
      let cached = null;
      if (cacheKey) {
        try {
          cached = await AsyncStorage.getItem(cacheKey);
        } catch (_storageErr) {
          cached = null;
        }
      }
      if (requestId !== profileRequestId.current) return;
      setRole(KNOWN_ROLES.includes(cached) ? cached : "user");
      const delay = ROLE_RETRY_DELAYS_MS[roleRetryAttempt.current];
      if (delay !== undefined) {
        // A 429 answered locally (cooldown, nothing was sent) doesn't use up a retry.
        if (!err?.synthetic) roleRetryAttempt.current += 1;
        roleRetryTimer.current = setTimeout(retryProfileRole, Math.max(delay, getRetryAfterMs(err) || 0));
      }
    }
  };

  const handleSession = async (session, event) => {
    const seq = ++sessionSeq.current;
    setSession(session);

    const userObj = session?.user || null;
    setNeedsRoleSelection(Boolean(userObj) && !hasChosenRole(userObj));
    // Cached screen data is per user: namespace it before any screen of this
    // user can read it, and wipe it whenever nobody is signed in (logout,
    // expired refresh token, account switch).
    if (userObj?.id) {
      // The server's request limits are per user: another account starts clean.
      if (lastUserIdRef.current && lastUserIdRef.current !== String(userObj.id)) clearRateLimitCooldowns();
      lastUserIdRef.current = String(userObj.id);
      setQueryCacheScope(userObj.id);
    } else {
      setQueryCacheScope(null);
      clearQueryCache();
    }

    if (session?.access_token) {
      axiosClient.defaults.headers.common["Authorization"] =
        `Bearer ${session.access_token}`;
      // Scans saved in the background upload only for the user who made them,
      // with that user's token (set just above). Also retries any that waited
      // for a sign-in / token refresh.
      scanSync.setUser(userObj?.id || null);
      // A token refresh doesn't change who the user is - only the header -
      // unless the last role lookup failed and is still worth retrying.
      if (event !== "TOKEN_REFRESHED") {
        // Settings > Region: line this phone up with the account's copy. Not for
        // USER_UPDATED, which the sync's own write fires (no loop).
        if (event !== "USER_UPDATED" && userObj?.id) syncRegionWithAccount(userObj).catch(() => {});
        // This account's role from its last sign-in on this phone: open Home
        // with it straight away and confirm it with the server in the
        // background (loadProfileRole switches the UI if it changed). Only a
        // first sign-in on this phone waits for /auth/me, so it never shows
        // the wrong role's screens.
        let cachedRole = null;
        if (userObj?.id) {
          try {
            cachedRole = await AsyncStorage.getItem(`${ROLE_CACHE_PREFIX}${userObj.id}`);
          } catch (_storageErr) {
            cachedRole = null;
          }
        }
        if (KNOWN_ROLES.includes(cachedRole)) {
          setRole(cachedRole);
          loadProfileRole(userObj?.id);
        } else {
          await loadProfileRole(userObj?.id);
        }
      } else if (roleFetchFailedRef.current) {
        retryProfileRole();
      }
    } else {
      // Queued scans stay on the device and sync when this user signs in again.
      scanSync.setUser(null);
      delete axiosClient.defaults.headers.common["Authorization"];
      profileRequestId.current += 1;
      roleUserIdRef.current = null;
      roleFetchFailedRef.current = false;
      clearRoleRetry();
      setRole("user");
    }

    await bootstrapRef.current;
    if (seq !== sessionSeq.current) return; // superseded by a newer session

    setUser(userObj);
    setLoading(false);
  };

  // Global sign-out needs the network; fall back to clearing the local
  // session so logging out always works, even offline.
  const signOutSafely = async () => {
    try {
      const { error } = await supabase.auth.signOut();
      if (!error) return;
    } catch (_err) {
      // fall through to local sign-out
    }
    await supabase.auth.signOut({ scope: "local" });
  };

  const login = async (email, password) => {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: String(email || "").trim().toLowerCase(),
      password,
    });
    if (error) throw error;
    return data;
  };

  const register = async (name, email, password, role = "user") => {
    const normalizedEmail = String(email || "")
      .trim()
      .toLowerCase();

    try {
      const { data: emailCheck } = await axiosClient.get(
        "/auth/email-available",
        {
          params: { email: normalizedEmail },
          // Only a pre-check: don't make sign-up wait 30 s if the backend is down.
          timeout: 8000,
        },
      );

      if (emailCheck?.available === false) {
        throw new Error(
          "An account with this email already exists. Please sign in.",
        );
      }
    } catch (checkError) {
      // If pre-check service is unavailable, continue and rely on Supabase result.
      const isDuplicateMessage = /already exists/i.test(
        String(checkError?.message || ""),
      );
      if (isDuplicateMessage) {
        throw checkError;
      }
    }

    const redirectUrl = createAppRedirectUrl("/auth/callback");
    const { data, error } = await supabase.auth.signUp({
      email: normalizedEmail,
      password,
      options: {
        data: { name: String(name || "").trim(), role }, // passed to user_metadata for the SQL trigger
        emailRedirectTo: redirectUrl,
      },
    });
    if (error) throw error;

    // Supabase may return an obfuscated user for existing emails.
    if (
      Array.isArray(data?.user?.identities) &&
      data.user.identities.length === 0
    ) {
      throw new Error(
        "An account with this email already exists. Please sign in.",
      );
    }

    return data;
  };

  const resendConfirmation = async (email) => {
    const { error } = await supabase.auth.resend({
      type: "signup",
      email: String(email || "").trim().toLowerCase(),
      options: { emailRedirectTo: createAppRedirectUrl("/auth/callback") },
    });
    if (error) throw error;
  };

  const sendPasswordResetEmail = async (email) => {
    const redirectUrl = createAppRedirectUrl("/reset-password");
    const { data, error } = await supabase.auth.resetPasswordForEmail(
      String(email || "").trim().toLowerCase(),
      { redirectTo: redirectUrl },
    );
    if (error) throw error;
    return data;
  };

  const completePasswordReset = async (newPassword) => {
    const { data, error } = await supabase.auth.updateUser({
      password: newPassword,
    });

    if (error) throw error;

    // Set before signing out so the navigator keeps the reset screen (and its
    // success message) mounted instead of jumping to Main/Login mid-way.
    setPasswordResetCompleted(true);
    await signOutSafely();
    await setRecoveryMode(false);
    return data;
  };

  const cancelRecoverySession = async () => {
    await setRecoveryMode(false);
    setPasswordResetCompleted(false);
    await signOutSafely();
  };

  const completeWelcome = async () => {
    setHasSeenWelcome(true);
    try {
      await AsyncStorage.setItem("hasSeenWelcome", "1");
    } catch (_err) {
      // Only means the welcome screen shows again next launch.
    }
  };

  const googleLogin = async ({ role: tappedRole } = {}) => {
    // A new Google account asks for its role next; start it on the one the
    // user already tapped (sign-up), never on a guess.
    setPendingRole(["user", "vet", "ngo"].includes(tappedRole) ? tappedRole : null);

    // 1. Create a native redirect URL for your Expo App
    const redirectUrl = createAppRedirectUrl("/auth/callback");

    // 2. Initial OAuth handshake with Supabase
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: redirectUrl,
        skipBrowserRedirect: true,
      },
    });

    if (error) throw error;

    // 3. Open the secure web browser for User Consent
    if (data?.url) {
      const result = await WebBrowser.openAuthSessionAsync(
        data.url,
        redirectUrl,
      );

      // 4. Turn the redirect (#access_token=... or ?code=...) into a session.
      //    onAuthStateChange then updates user / role / needsRoleSelection.
      if (result.type === "success" && result.url) {
        const { error: linkError } = await consumeAuthUrl(result.url);
        if (linkError) throw linkError;
      }
      // "cancel" / "dismiss": the user closed the browser - not an error.
    }
    return data;
  };

  // Called from RoleSelectionScreen after the user picks a role
  const confirmGoogleRole = async (selectedRole) => {
    // Admin can never be self-assigned; the backend rejects it too.
    const validRoles = ["user", "vet", "ngo"];
    const safeRole = validRoles.includes(selectedRole) ? selectedRole : "user";

    // 1. Save the role in public.users - the only place the backend reads it from.
    //    Errors propagate so RoleSelectionScreen can show them. A 403 means a
    //    role was already saved on an earlier attempt (e.g. step 2 failed last
    //    time) - finish the flow instead of trapping the user on this screen.
    try {
      await axiosClient.post("/auth/sync-role", { role: safeRole });
    } catch (err) {
      if (err?.status !== 403) throw err;
    }

    // 2. Remember that the choice was made so we don't ask again.
    const { error } = await supabase.auth.updateUser({
      data: { role_selected: true },
    });
    if (error) throw error;

    // 3. Refresh session + profile role
    const {
      data: { session: refreshedSession },
    } = await supabase.auth.getSession();
    await handleSession(refreshedSession);

    // 4. Clear the flag so the navigator proceeds to the main app
    setNeedsRoleSelection(false);
    setPendingRole(null);
  };

  const logout = async () => {
    await setRecoveryMode(false);
    setPasswordResetCompleted(false);
    setNeedsRoleSelection(false);
    setPendingRole(null);
    // Don't leave this account's appointment reminders on a shared device.
    try {
      await clearAppointmentReminders();
    } catch (_err) {
      // Reminders are best-effort; never block logout.
    }
    try {
      await clearVaccineReminders();
    } catch (_err) {
      // Same: best-effort.
    }
    // ...and the ones already delivered (still in the notification shade).
    try {
      await dismissDeliveredNotifications();
    } catch (_err) {
      // Same: best-effort.
    }
    // Drop this account's cached lists (memory + storage) before signing out,
    // so requests still in flight can't write them back.
    await clearQueryCache();
    await signOutSafely();
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        role,
        session,
        loading,
        isRecoverySession,
        passwordResetCompleted,
        hasSeenWelcome,
        needsRoleSelection,
        pendingRole,
        login,
        register,
        resendConfirmation,
        googleLogin,
        confirmGoogleRole,
        sendPasswordResetEmail,
        completePasswordReset,
        cancelRecoverySession,
        completeWelcome,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
};
