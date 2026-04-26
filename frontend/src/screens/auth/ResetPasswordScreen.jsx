import React, { useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Alert,
  ActivityIndicator,
} from "react-native";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { Input } from "../../components/Input";
import { Button } from "../../components/Button";

export default function ResetPasswordScreen({ navigation }) {
  const { theme } = useTheme();
  const {
    isRecoverySession,
    session,
    passwordResetCompleted,
    completePasswordReset,
    cancelRecoverySession,
  } = useAuth();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [navigatingToLogin, setNavigatingToLogin] = useState(false);
  const canReset =
    isRecoverySession ||
    Boolean(session?.access_token) ||
    passwordResetCompleted;

  const reset = async () => {
    if (!canReset) return Alert.alert("Error", "Invalid or expired reset link");
    if (!password) return Alert.alert("Error", "Please enter a password");
    if (password !== confirm)
      return Alert.alert("Error", "Passwords do not match");

    const hasUpper = /[A-Z]/.test(password);
    const hasLower = /[a-z]/.test(password);
    const hasSpecial = /[!@#$%^&*(),.?":{}|<>\-_]/.test(password);

    if (password.length < 8 || !hasUpper || !hasLower || !hasSpecial) {
      return Alert.alert(
        "Error",
        "Min 8 chars, 1 special, mix of upper & lowercase"
      );
    }

    setLoading(true);
    try {
      await completePasswordReset(password);
      setDone(true);
    } catch (err) {
      Alert.alert("Error", err?.message || "Password reset failed");
    } finally {
      setLoading(false);
    }
  };

  const goToLogin = async () => {
    setNavigatingToLogin(true);
    navigation.reset({ index: 0, routes: [{ name: "Login" }] });
    cancelRecoverySession().catch(() => {});
  };

  if (navigatingToLogin) {
    return (
      <View
        style={[styles.successScreen, { backgroundColor: theme.background }]}
      >
        <ActivityIndicator size="large" color={theme.primary} />
      </View>
    );
  }

  if (done || passwordResetCompleted)
    return (
      <View
        style={[styles.successScreen, { backgroundColor: theme.background }]}
      >
        <View
          style={[
            styles.successCard,
            { backgroundColor: theme.surface, borderColor: theme.border },
          ]}
        >
          <View
            style={[
              styles.successBadge,
              {
                backgroundColor: `${theme.primary}22`,
                borderColor: `${theme.primary}55`,
              },
            ]}
          >
            <Text style={styles.successBadgeIcon}>✓</Text>
          </View>
          <Text style={[styles.successKicker, { color: theme.primary }]}>
            Success
          </Text>
          <Text style={[styles.successTitle, { color: theme.text }]}>
            Password Updated
          </Text>
          <Text style={[styles.successText, { color: theme.textSecondary }]}>
            Your password has been changed successfully. Use your new password
            to sign in.
          </Text>
        </View>
        <Button
          title="Continue to Login"
          onPress={goToLogin}
          style={{ marginTop: 24, width: "100%" }}
        />
      </View>
    );

  if (!canReset) {
    return (
      <View
        style={[styles.successScreen, { backgroundColor: theme.background }]}
      >
        <Text style={styles.emoji}>⚠️</Text>
        <Text style={[styles.successTitle, { color: theme.text }]}>
          Invalid Reset Link
        </Text>
        <Text style={[styles.successText, { color: theme.textSecondary }]}>
          Request a new reset email and open the latest link from your inbox.
        </Text>
        <Button
          title="Back to Login"
          onPress={goToLogin}
          style={{ marginTop: 24, width: "100%" }}
        />
      </View>
    );
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
    >
      <Text style={styles.emoji}>🔐</Text>
      <Text style={[styles.title, { color: theme.text }]}>Reset Password</Text>
      <Input
        label="New Password"
        placeholder="8+ chars, upper, lower, special"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
      />
      <Input
        label="Confirm Password"
        placeholder="Repeat password"
        value={confirm}
        onChangeText={setConfirm}
        secureTextEntry
      />
      <Button
        title="Reset Password"
        onPress={reset}
        loading={loading}
        size="lg"
        style={{ marginTop: 8 }}
      />
      <Button
        title="Back to Login"
        onPress={goToLogin}
        variant="ghost"
        style={{ marginTop: 8 }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    paddingHorizontal: 28,
    paddingTop: 80,
    paddingBottom: 40,
  },
  successScreen: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 32,
  },
  successCard: {
    width: "100%",
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 22,
    paddingVertical: 28,
    alignItems: "center",
  },
  successBadge: {
    width: 74,
    height: 74,
    borderRadius: 37,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  successBadgeIcon: {
    fontSize: 34,
    fontWeight: "900",
  },
  successKicker: {
    fontSize: 13,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 1,
    marginBottom: 6,
  },
  emoji: { fontSize: 56, textAlign: "center", marginBottom: 16 },
  title: {
    fontSize: 26,
    fontWeight: "800",
    textAlign: "center",
    marginBottom: 24,
  },
  successTitle: {
    fontSize: 30,
    fontWeight: "800",
    marginBottom: 10,
    textAlign: "center",
  },
  successText: { fontSize: 15, textAlign: "center", lineHeight: 22 },
});
