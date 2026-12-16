import React, { useEffect, useMemo, useRef } from "react";
import {
  NavigationContainer,
  createNavigationContainerRef,
} from "@react-navigation/native";
import { createStackNavigator } from "@react-navigation/stack";
import * as Linking from "expo-linking";
import { useAuth } from "../context/AuthContext";
import { useTheme } from "../context/ThemeContext";
import { FullScreenLoader } from "../ui/PawLoader";
import { buildNavigationTheme, useTransitionOptions } from "../ui/navigation";
import { notificationRouter } from "../utils/notificationRouter";

// Auth screens
import WelcomeScreen from "../screens/auth/WelcomeScreen";
import LoginScreen from "../screens/auth/LoginScreen";
import RegisterScreen from "../screens/auth/RegisterScreen";
import ForgotPasswordScreen from "../screens/auth/ForgotPasswordScreen";
import ResetPasswordScreen from "../screens/auth/ResetPasswordScreen";
import ConfirmEmailScreen from "../screens/auth/ConfirmEmailScreen";
import RoleSelectionScreen from "../screens/auth/RoleSelectionScreen";

// Main apps
import MainNavigator from "./MainNavigator";

const Stack = createStackNavigator();
const navigationRef = createNavigationContainerRef();

// Notification taps navigate only once the signed-in app ("Main") is the
// focused root route (not while Login / role selection / reset is showing).
const isMainReady = () => {
  if (!navigationRef.isReady()) return false;
  const root = navigationRef.getRootState();
  return root?.routes?.[root.index]?.name === "Main";
};
const navigateFromNotification = (name, params) => navigationRef.navigate(name, params);
const currentRouteForNotification = () => navigationRef.getCurrentRoute();

const isResetFlowUrl = (url) => {
  if (!url) return false;
  const normalized = url.includes("#") ? url.replace("#", "?") : url;
  // Expired/invalid links carry error=...; AuthContext shows the error instead.
  if (/[?&]error(_description)?=/.test(normalized)) return false;
  return (
    normalized.includes("reset-password") ||
    normalized.includes("type=recovery")
  );
};

// Linking.getInitialURL() keeps returning the launch URL for the whole process.
// AppNavigator remounts when the ErrorBoundary's "Try again" is used, so the
// launch URL (e.g. a password-recovery link) must only be acted on once —
// otherwise a signed-in user would be sent to Reset Password again.
let launchUrlRouted = false;
let launchUrlLinked = false;

const linking = {
  prefixes: [Linking.createURL("/"), "animalrescue://"],
  // Same as React Navigation's default (with its 150 ms cap), but only for the
  // first NavigationContainer mount.
  getInitialURL: () => {
    if (launchUrlLinked) return null;
    launchUrlLinked = true;
    return Promise.race([
      Linking.getInitialURL(),
      new Promise((resolve) => setTimeout(() => resolve(null), 150)),
    ]);
  },
  // OAuth / email-confirmation redirects are consumed by AuthContext; they are
  // not screens, so keep React Navigation from trying to route them.
  filter: (url) => !url.includes("auth/callback"),
  config: {
    screens: {
      ResetPassword: "reset-password",
    },
  },
};

export default function AppNavigator() {
  const {
    user,
    role,
    loading,
    isRecoverySession,
    passwordResetCompleted,
    hasSeenWelcome,
    needsRoleSelection,
  } = useAuth();
  // Keep the reset screen mounted until the user leaves its success message.
  const inRecoveryFlow = isRecoverySession || passwordResetCompleted;
  const { theme, isDark } = useTheme();
  const navTheme = useMemo(() => buildNavigationTheme(theme, isDark), [theme, isDark]);
  // Slide / fade presets; collapse to a cross-fade with OS Reduce Motion.
  const transitions = useTransitionOptions(theme);
  const pendingResetUrlRef = useRef(null);

  // Tap-to-open for local notifications (warm taps + the tap that cold-started
  // the app; each tap is handled once). A tap made while signed out waits
  // until sign-in (up to 10 min); one for another account is dropped.
  useEffect(() => {
    notificationRouter.start();
    return () => notificationRouter.stop();
  }, []);

  const signedInUserId =
    !loading && user && !needsRoleSelection && !inRecoveryFlow ? user.id : null;
  useEffect(() => {
    notificationRouter.setContext({
      userId: signedInUserId,
      role,
      isReady: isMainReady,
      navigate: navigateFromNotification,
      getCurrentRoute: currentRouteForNotification,
    });
    // The root stack is re-keyed on sign-in; if its new state isn't committed
    // yet, onStateChange / this retry delivers the tap.
    if (!signedInUserId || !notificationRouter.hasPending()) return undefined;
    const t = setTimeout(() => notificationRouter.flush(), 400);
    return () => clearTimeout(t);
  }, [signedInUserId, role]);

  useEffect(() => {
    const routeToResetPassword = (url) => {
      if (!isResetFlowUrl(url)) return;
      if (navigationRef.isReady()) {
        navigationRef.navigate("ResetPassword");
      } else {
        pendingResetUrlRef.current = url;
      }
    };

    if (!launchUrlRouted) {
      launchUrlRouted = true;
      Linking.getInitialURL()
        .then((initialUrl) => {
          routeToResetPassword(initialUrl);
        })
        .catch(() => {});
    }

    const sub = Linking.addEventListener("url", ({ url }) => {
      routeToResetPassword(url);
    });

    return () => {
      sub.remove();
    };
  }, []);

  // Determine which screen to show first
  const getInitialRouteName = () => {
    if (inRecoveryFlow) return "ResetPassword";
    if (user && needsRoleSelection) return "RoleSelection";
    if (user) return "Main";
    if (hasSeenWelcome) return "Login";
    return "Welcome";
  };

  const initialRouteName = getInitialRouteName();

  if (loading) {
    return <FullScreenLoader />;
  }

  return (
    <NavigationContainer
      ref={navigationRef}
      theme={navTheme}
      linking={linking}
      onReady={() => {
        if (pendingResetUrlRef.current && navigationRef.isReady()) {
          navigationRef.navigate("ResetPassword");
          pendingResetUrlRef.current = null;
        }
        notificationRouter.flush();
      }}
      onStateChange={() => {
        if (notificationRouter.hasPending()) notificationRouter.flush();
      }}
    >
      <Stack.Navigator
        key={inRecoveryFlow ? "recovery-flow" : needsRoleSelection ? "role-flow" : "default-flow"}
        screenOptions={transitions.stack}
        initialRouteName={initialRouteName}
      >
        {user && needsRoleSelection && !inRecoveryFlow ? (
          <Stack.Screen name="RoleSelection" component={RoleSelectionScreen} />
        ) : user && !inRecoveryFlow ? (
          <Stack.Screen name="Main" component={MainNavigator} />
        ) : (
          <>
            <Stack.Screen name="Welcome" component={WelcomeScreen} />
            <Stack.Screen name="Login" component={LoginScreen} />
            <Stack.Screen name="Register" component={RegisterScreen} />
            <Stack.Screen name="ConfirmEmail" component={ConfirmEmailScreen} />
            <Stack.Screen
              name="ForgotPassword"
              component={ForgotPasswordScreen}
            />
          </>
        )}
        <Stack.Screen
          name="ResetPassword"
          component={ResetPasswordScreen}
          options={transitions.fade}
        />
      </Stack.Navigator>
    </NavigationContainer>
  );
}
