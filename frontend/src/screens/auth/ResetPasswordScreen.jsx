import React, { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Alert } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  FadeIn,
  FadeInDown,
  ZoomIn,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import {
  Screen,
  Card,
  Input,
  Button,
  EmptyState,
  FullScreenLoader,
  SuccessBurst,
  PawIcon,
} from "../../ui";
import { getErrorMessage } from "../../api/axiosClient";

// Same rules as reset() below; shown live so people know what's missing.
const PW_RULES = [
  { key: "len", label: "8+ characters", test: (p) => p.length >= 8 },
  { key: "upper", label: "Uppercase", test: (p) => /[A-Z]/.test(p) },
  { key: "lower", label: "Lowercase", test: (p) => /[a-z]/.test(p) },
  { key: "special", label: "Special character", test: (p) => /[!@#$%^&*(),.?":{}|<>\-_]/.test(p) },
];

function PasswordStrength({ password }) {
  const { theme, type, radius, motion } = useTheme();
  const passed = PW_RULES.filter((r) => r.test(password)).length;
  const ratio = passed / PW_RULES.length;
  const progress = useSharedValue(0);

  useEffect(() => {
    progress.value = withTiming(ratio, { duration: motion.duration.slow });
  }, [ratio, progress, motion.duration.slow]);

  const weak = theme.error;
  const okay = theme.warning;
  const strong = theme.success;
  const barStyle = useAnimatedStyle(() => ({
    width: `${progress.value * 100}%`,
    backgroundColor: interpolateColor(progress.value, [0.25, 0.5, 1], [weak, okay, strong]),
  }));

  const verdict =
    passed === PW_RULES.length
      ? { text: "Strong — paw-some! 🐾", color: theme.success }
      : passed >= 2
        ? { text: "Getting there", color: theme.warning }
        : { text: "Too weak", color: theme.error };

  return (
    <Animated.View entering={FadeIn.duration(200)} style={styles.strength}>
      <View style={styles.strengthHead}>
        <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]}>Password strength</Text>
        <Text style={[type.caption, { color: verdict.color }]}>{verdict.text}{' '}</Text>
      </View>
      <View style={[styles.track, { backgroundColor: theme.surfaceAlt, borderRadius: radius.pill }]}>
        <Animated.View style={[styles.bar, { borderRadius: radius.pill }, barStyle]} />
      </View>
      <View style={styles.rules}>
        {PW_RULES.map((r) => {
          const ok = r.test(password);
          return (
            <View key={r.key} style={styles.rule}>
              <Animated.View key={ok ? "ok" : "no"} entering={ZoomIn.springify().damping(12)}>
                <Ionicons
                  name={ok ? "checkmark-circle" : "ellipse-outline"}
                  size={15}
                  color={ok ? theme.success : theme.textMuted}
                />
              </Animated.View>
              <Text style={[type.caption, styles.flex, { color: ok ? theme.text : theme.textSecondary }]}>
                {r.label}
              </Text>
            </View>
          );
        })}
      </View>
    </Animated.View>
  );
}


// Success-coloured "Passwords match" row shown under the confirm field.
function MatchHint({ style }) {
  const { theme, type } = useTheme();
  return (
    <Animated.View entering={FadeIn.duration(180)} style={[styles.matchRow, style]}>
      <Ionicons name="checkmark-circle" size={14} color={theme.success} />
      <Text style={[type.caption, styles.flex, { color: theme.pastel.mint.fg }]}>Passwords match ✓</Text>
    </Animated.View>
  );
}

export default function ResetPasswordScreen({ navigation }) {
  const { theme, type, radius } = useTheme();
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
  // Blocks a second tap that lands before `loading` re-renders the button.
  const busyRef = useRef(false);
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

    if (busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    try {
      await completePasswordReset(password);
      setDone(true);
    } catch (err) {
      Alert.alert("Error", getErrorMessage(err, "Password reset failed"));
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  };

  const goToLogin = async () => {
    setNavigatingToLogin(true);
    navigation.reset({ index: 0, routes: [{ name: "Login" }] });
    cancelRecoverySession().catch(() => {});
  };

  if (navigatingToLogin) {
    return <FullScreenLoader message="Heading back to sign in…" />;
  }

  if (done || passwordResetCompleted)
    return (
      <Screen edges={["top", "bottom"]} pattern contentContainerStyle={styles.centerScreen}>
        <Animated.View entering={FadeInDown.springify().damping(18)} style={styles.stretch}>
          <Card padding={24} style={styles.successCard}>
            <View style={styles.badgeWrap}>
              <Animated.View
                entering={ZoomIn.delay(120).springify().damping(11)}
                style={[styles.successBadge, { backgroundColor: theme.successSoft, borderColor: theme.primarySoft }]}
              >
                <Ionicons name="checkmark" size={40} color={theme.success} />
              </Animated.View>
              <SuccessBurst play size={150} />
            </View>
            <Text style={[type.overline, { color: theme.primary, marginBottom: 6 }]}>Success{' '}</Text>
            <Text style={[type.h2, styles.center, { color: theme.text }]} accessibilityRole="header">
              Password Updated{' '}
            </Text>
            <Text style={[type.body, styles.center, styles.successText, { color: theme.textSecondary }]}>
              Your password has been changed successfully. Use your new password
              to sign in.
            </Text>
          </Card>
          <Button
            title="Continue to Login"
            iconRight="arrow-forward"
            onPress={goToLogin}
            size="lg"
            fullWidth
            style={styles.gapTop}
          />
        </Animated.View>
      </Screen>
    );

  if (!canReset) {
    return (
      <Screen edges={["top", "bottom"]} contentContainerStyle={styles.centerScreen}>
        <EmptyState
          mascot="oops"
          title="Invalid Reset Link"
          message="Request a new reset email and open the latest link from your inbox."
        />
        <Button title="Back to Login" icon="arrow-back" onPress={goToLogin} size="lg" fullWidth />
      </Screen>
    );
  }

  return (
    <Screen edges={["top", "bottom"]} pattern>
      <View style={styles.hero}>
        <Animated.View
          entering={ZoomIn.springify().damping(13)}
          style={[
            styles.heroBubble,
            { backgroundColor: theme.pastel.sky.bg, borderColor: theme.pastel.sky.border, borderRadius: radius.xxl },
          ]}
        >
          <Ionicons name="lock-closed-outline" size={44} color={theme.pastel.sky.fg} />
          <Animated.View
            entering={ZoomIn.delay(260).springify().damping(10)}
            style={[styles.heroBadge, { backgroundColor: theme.surface, borderColor: theme.pastel.sky.border }]}
          >
            <PawIcon size={16} color={theme.primary} heart />
          </Animated.View>
        </Animated.View>
        <Animated.Text
          entering={FadeInDown.delay(120).springify().damping(18)}
          style={[type.h1, styles.center, { color: theme.text }]}
          accessibilityRole="header"
        >
          Reset Password
        </Animated.Text>
        <Animated.Text
          entering={FadeInDown.delay(170).springify().damping(18)}
          style={[type.body, styles.center, styles.subtitle, { color: theme.textSecondary }]}
        >
          Choose a strong new password to keep your account safe.
        </Animated.Text>
      </View>

      <Animated.View entering={FadeInDown.delay(230).springify().damping(18)}>
        <Card padding={18} style={styles.formCard}>
          <Input
            label="New Password"
            placeholder="8+ chars, upper, lower, special"
            leftIcon="lock-closed-outline"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoComplete="new-password"
            textContentType="newPassword"
          />
          {password ? <PasswordStrength password={password} /> : null}
          <Input
            label="Confirm Password"
            placeholder="Repeat password"
            leftIcon="shield-checkmark-outline"
            value={confirm}
            onChangeText={setConfirm}
            secureTextEntry
            autoComplete="new-password"
            textContentType="newPassword"
            style={confirm && password === confirm ? styles.inputBeforeHint : undefined}
          />
          {confirm && password === confirm ? <MatchHint style={styles.matchGap} /> : null}
          <Button
            title="Reset Password"
            icon="checkmark-circle-outline"
            onPress={reset}
            loading={loading}
            size="lg"
            fullWidth
          />
        </Card>
        <Button
          title="Back to Login"
          onPress={goToLogin}
          variant="ghost"
          fullWidth
          style={styles.gapTop}
        />
      </Animated.View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { textAlign: "center" },
  stretch: { alignSelf: "stretch" },
  centerScreen: { justifyContent: "center" },
  gapTop: { marginTop: 12 },
  hero: { alignItems: "center", paddingTop: 36, marginBottom: 24 },
  heroBubble: {
    width: 104,
    height: 104,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 18,
  },
  heroBadge: {
    position: "absolute",
    right: -6,
    bottom: -6,
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  subtitle: { marginTop: 6, paddingHorizontal: 12 },
  formCard: { marginVertical: 0 },
  successCard: { alignItems: "center", marginVertical: 0 },
  badgeWrap: { alignItems: "center", justifyContent: "center", marginBottom: 16 },
  successBadge: {
    width: 80,
    height: 80,
    borderRadius: 40,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  successText: { marginTop: 8 },
  strength: { marginTop: -4, marginBottom: 14 },
  strengthHead: { flexDirection: "row", alignItems: "center", marginBottom: 6 },
  track: { height: 6, overflow: "hidden" },
  bar: { height: "100%" },
  rules: { flexDirection: "row", flexWrap: "wrap", marginTop: 8, rowGap: 4 },
  rule: { width: "50%", flexDirection: "row", alignItems: "center", gap: 6 },
  inputBeforeHint: { marginBottom: 0 },
  matchRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 6, marginLeft: 2 },
  matchGap: { marginBottom: 14 },
});
