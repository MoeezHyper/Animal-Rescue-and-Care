import React, { useEffect, useRef } from "react";
import {
  NavigationContainer,
  createNavigationContainerRef,
} from "@react-navigation/native";
import { createStackNavigator } from "@react-navigation/stack";
import * as Linking from "expo-linking";
import { useAuth } from "../context/AuthContext";
import { ActivityIndicator, View } from "react-native";
import { useTheme } from "../context/ThemeContext";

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

const linking = {
  prefixes: [Linking.createURL("/"), "animalrescue://"],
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
    loading,
    isRecoverySession,
    passwordResetCompleted,
    hasSeenWelcome,
    needsRoleSelection,
  } = useAuth();
  // Keep the reset screen mounted until the user leaves its success message.
  const inRecoveryFlow = isRecoverySession || passwordResetCompleted;
  const { theme } = useTheme();
  const pendingResetUrlRef = useRef(null);

  useEffect(() => {
    const routeToResetPassword = (url) => {
      if (!isResetFlowUrl(url)) return;
      if (navigationRef.isReady()) {
        navigationRef.navigate("ResetPassword");
      } else {
        pendingResetUrlRef.current = url;
      }
    };

    Linking.getInitialURL().then((initialUrl) => {
      routeToResetPassword(initialUrl);
    });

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
    return (
      <View
        style={{
          flex: 1,
          justifyContent: "center",
          alignItems: "center",
          backgroundColor: theme.background,
        }}
      >
        <ActivityIndicator size="large" color={theme.primary} />
      </View>
    );
  }

  return (
    <NavigationContainer
      ref={navigationRef}
      linking={linking}
      onReady={() => {
        if (pendingResetUrlRef.current && navigationRef.isReady()) {
          navigationRef.navigate("ResetPassword");
          pendingResetUrlRef.current = null;
        }
      }}
    >
      <Stack.Navigator
        key={inRecoveryFlow ? "recovery-flow" : needsRoleSelection ? "role-flow" : "default-flow"}
        screenOptions={{ headerShown: false }}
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
        <Stack.Screen name="ResetPassword" component={ResetPasswordScreen} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}
