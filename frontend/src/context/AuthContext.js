import React, { createContext, useContext, useState, useEffect } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState } from "react-native";
import { supabase } from "../config/supabase";
import { axiosClient } from "../api/axiosClient";
import * as WebBrowser from "expo-web-browser";
import * as Linking from "expo-linking";

WebBrowser.maybeCompleteAuthSession();

const AuthContext = createContext(null);
const RECOVERY_FLAG_KEY = "auth:recovery-session";
const APP_SCHEME = "animalrescue";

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

  useEffect(() => {
    let lastHandledUrl = null;

    const syncSessionSnapshot = async () => {
      const {
        data: { session: currentSession },
      } = await supabase.auth.getSession();
      handleSession(currentSession);
      return currentSession;
    };

    const setRecoveryMode = async (value) => {
      setIsRecoverySession(value);
      if (value) {
        await AsyncStorage.setItem(RECOVERY_FLAG_KEY, "1");
      } else {
        await AsyncStorage.removeItem(RECOVERY_FLAG_KEY);
      }
    };

    const handleDeepLink = async (url) => {
      if (!url) return;
      if (url === lastHandledUrl) return;
      lastHandledUrl = url;
      setPasswordResetCompleted(false);

      const normalizedUrl = url.includes("#") ? url.replace("#", "?") : url;
      const parsed = Linking.parse(normalizedUrl);
      const accessToken = parsed?.queryParams?.access_token;
      const refreshToken = parsed?.queryParams?.refresh_token;
      const code = parsed?.queryParams?.code;
      const tokenHash = parsed?.queryParams?.token_hash;
      const flowType = parsed?.queryParams?.type;
      const path = parsed?.path;
      const hostname = parsed?.hostname;
      const isRecoveryIntent =
        flowType === "recovery" ||
        path === "reset-password" ||
        hostname === "reset-password" ||
        normalizedUrl.includes("reset-password");
      const hasRecoveryCredentials =
        Boolean(accessToken && refreshToken) ||
        Boolean(code) ||
        Boolean(tokenHash);

      // Some providers strip query fragments. Keep reset screen available
      // whenever the deep link path targets reset flow.
      if (
        isRecoveryIntent ||
        (flowType === "recovery" && hasRecoveryCredentials)
      ) {
        await setRecoveryMode(true);
      }

      if (accessToken && refreshToken) {
        const { error } = await supabase.auth.setSession({
          access_token: accessToken,
          refresh_token: refreshToken,
        });
        if (!error) {
          if (isRecoveryIntent) {
            await setRecoveryMode(true);
          }
          await syncSessionSnapshot();
          return;
        }
        return;
      }

      if (code) {
        // PKCE links return an auth code that must be exchanged for a session.
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        if (!error) {
          if (isRecoveryIntent) {
            await setRecoveryMode(true);
          }
          await syncSessionSnapshot();
          return;
        }
      }

      if (tokenHash) {
        // Some templates send token_hash links for recovery.
        const { error } = await supabase.auth.verifyOtp({
          type: "recovery",
          token_hash: tokenHash,
        });
        if (!error) {
          if (isRecoveryIntent) {
            await setRecoveryMode(true);
          }
          await syncSessionSnapshot();
          return;
        }
      }
    };

    // Get initial session
    AsyncStorage.getItem(RECOVERY_FLAG_KEY).then((flag) => {
      if (flag === "1") {
        setIsRecoverySession(true);
      }
    });

    AsyncStorage.getItem("hasSeenWelcome").then((flag) => {
      if (flag === "1") {
        setHasSeenWelcome(true);
      }
    });

    supabase.auth.getSession().then(({ data: { session } }) => {
      handleSession(session);
    });

    Linking.getInitialURL().then((initialUrl) => {
      handleDeepLink(initialUrl);
    });

    const appStateSub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        Linking.getInitialURL().then((incomingUrl) => {
          handleDeepLink(incomingUrl);
        });
      }
    });

    // Listen for auth changes
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (event === "PASSWORD_RECOVERY") {
        await setRecoveryMode(true);
      }
      if (event === "SIGNED_OUT") {
        await setRecoveryMode(false);
      }
      handleSession(session);
    });

    const linkingSub = Linking.addEventListener("url", ({ url }) => {
      handleDeepLink(url);
    });

    return () => {
      subscription.unsubscribe();
      linkingSub.remove();
      appStateSub.remove();
    };
  }, []);

  const handleSession = (session) => {
    setSession(session);
    
    const userObj = session?.user || null;
    if (userObj) {
      const existingRole = userObj.user_metadata?.role;
      if (!existingRole || existingRole === "") {
        setNeedsRoleSelection(true);
      } else {
        setNeedsRoleSelection(false);
      }
    } else {
      setNeedsRoleSelection(false);
    }
    
    setUser(userObj);
    if (session?.access_token) {
      axiosClient.defaults.headers.common["Authorization"] =
        `Bearer ${session.access_token}`;
    } else {
      delete axiosClient.defaults.headers.common["Authorization"];
    }
    setLoading(false);
  };

  const login = async (email, password) => {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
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
        data: { name, role }, // passed to user_metadata for the SQL trigger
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

  const sendPasswordResetEmail = async (email) => {
    const redirectUrl = createAppRedirectUrl("/reset-password");
    const { data, error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: redirectUrl,
    });
    if (error) throw error;
    return data;
  };

  const completePasswordReset = async (newPassword) => {
    const { data, error } = await supabase.auth.updateUser({
      password: newPassword,
    });

    if (error) throw error;

    // Do not block UI on signOut network timing; screen handles navigation.
    supabase.auth.signOut().catch(() => {});
    await AsyncStorage.removeItem(RECOVERY_FLAG_KEY);
    setIsRecoverySession(false);
    setPasswordResetCompleted(true);
    return data;
  };

  const cancelRecoverySession = async () => {
    await AsyncStorage.removeItem(RECOVERY_FLAG_KEY);
    setIsRecoverySession(false);
    setPasswordResetCompleted(false);
    await supabase.auth.signOut();
  };

  const completeWelcome = async () => {
    await AsyncStorage.setItem("hasSeenWelcome", "1");
    setHasSeenWelcome(true);
  };

  const googleLogin = async () => {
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

      // 4. Parse the returning Session from the redirect URL
      if (result.type === "success" && result.url) {
        const urlObj = new URL(result.url.replace("#", "?"));
        const access_token = urlObj.searchParams.get("access_token");
        const refresh_token = urlObj.searchParams.get("refresh_token");

        if (access_token && refresh_token) {
          await supabase.auth.setSession({ access_token, refresh_token });

          // Ensure axiosClient has the auth header immediately.
          axiosClient.defaults.headers.common["Authorization"] =
            `Bearer ${access_token}`;

          // 5. Check if this Google user already has a role assigned.
          //    If not, flag that they need to pick one before entering the app.
          const {
            data: { user: freshUser },
          } = await supabase.auth.getUser();

          const existingRole = freshUser?.user_metadata?.role;
          if (!existingRole || existingRole === "") {
            // New Google user — show role selection screen
            setNeedsRoleSelection(true);
          } else {
            // Existing Google user who already has a role
            setNeedsRoleSelection(false);
          }
        }
      }
    }
    return data;
  };

  // Called from RoleSelectionScreen after the user picks a role
  const confirmGoogleRole = async (role) => {
    const validRoles = ["user", "vet", "ngo", "admin"];
    const safeRole = validRoles.includes(role) ? role : "user";

    // 1. Persist role to Supabase user_metadata
    await supabase.auth.updateUser({
      data: { role: safeRole },
    });

    // 2. Sync role to public.users table
    try {
      await axiosClient.post("/auth/sync-role", { role: safeRole });
    } catch (_syncErr) {
      // Non-critical: backend middleware will auto-sync on next request.
    }

    // 3. Refresh session so the user object in state has the updated metadata
    const {
      data: { session: refreshedSession },
    } = await supabase.auth.getSession();
    handleSession(refreshedSession);

    // 4. Clear the flag so the navigator proceeds to the main app
    setNeedsRoleSelection(false);
  };

  const logout = async () => {
    await AsyncStorage.removeItem(RECOVERY_FLAG_KEY);
    setIsRecoverySession(false);
    setPasswordResetCompleted(false);
    setNeedsRoleSelection(false);
    await supabase.auth.signOut();
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        loading,
        isRecoverySession,
        passwordResetCompleted,
        hasSeenWelcome,
        needsRoleSelection,
        login,
        register,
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
