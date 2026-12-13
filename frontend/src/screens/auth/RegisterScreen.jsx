import React, { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Pressable, Alert } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  FadeIn,
  FadeInDown,
  ZoomIn,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import {
  Screen,
  ScreenHeader,
  Card,
  Input,
  Button,
  PawIcon,
  AnimatedPressable,
  usePressScale,
  enteringFor,
} from "../../ui";
import { getErrorMessage } from "../../api/axiosClient";

const ROLES = [
  { key: "user", label: "Pet Owner", icon: "paw", tone: "mint" },
  { key: "vet", label: "Veterinarian", icon: "medkit", tone: "sky" },
  { key: "ngo", label: "NGO Worker", icon: "business", tone: "peach" },
];

// Same rules as validate() below; shown live so people know what's missing.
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

// Selectable role tile: colour fill animates, icon pops and a check badge
// appears when chosen.
function RoleTile({ role, selected, onPress, index }) {
  const { theme, type, radius, motion } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.95);
  const on = useSharedValue(selected ? 1 : 0);
  const pop = useSharedValue(1);
  const p = theme.pastel[role.tone];

  useEffect(() => {
    on.value = withTiming(selected ? 1 : 0, { duration: motion.duration.base });
    if (selected) {
      pop.value = withSequence(withTiming(1.18, { duration: 120 }), withSpring(1, motion.springBouncy));
    }
  }, [selected, on, pop, motion.duration.base, motion.springBouncy]);

  const offBg = theme.surface;
  const onBg = theme.primaryLight;
  const offBorder = theme.border;
  const onBorder = theme.primary;
  const fillStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.value, [0, 1], [offBg, onBg]),
    borderColor: interpolateColor(on.value, [0, 1], [offBorder, onBorder]),
  }));
  const iconStyle = useAnimatedStyle(() => ({ transform: [{ scale: pop.value }] }));

  return (
    <Animated.View entering={enteringFor(index, { delay: 260 })} style={styles.roleCell}>
      <AnimatedPressable
        onPress={onPress}
        {...handlers}
        accessibilityRole="radio"
        accessibilityLabel={role.label}
        accessibilityState={{ selected, checked: selected }}
        style={[styles.roleTile, { borderRadius: radius.lg }, fillStyle, animatedStyle]}
      >
        <Animated.View style={[styles.roleIcon, { backgroundColor: p.bg, borderRadius: radius.md }, iconStyle]}>
          <Ionicons name={role.icon} size={22} color={p.fg} />
        </Animated.View>
        <Text
          style={[type.smallStrong, styles.center, { color: selected ? theme.primary : theme.text }]}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.8}
        >
          {role.label}{' '}
        </Text>
        {selected ? (
          <Animated.View
            entering={ZoomIn.springify().damping(12)}
            style={[styles.check, { backgroundColor: theme.primary, borderColor: theme.surface }]}
          >
            <Ionicons name="checkmark" size={12} color={theme.onPrimary} />
          </Animated.View>
        ) : null}
      </AnimatedPressable>
    </Animated.View>
  );
}

function OrDivider() {
  const { theme, type } = useTheme();
  return (
    <View style={styles.divider} accessible={false}>
      <View style={[styles.line, { backgroundColor: theme.border }]} />
      <PawIcon size={12} color={theme.textMuted} />
      <Text style={[type.caption, { color: theme.textMuted }]}>or{' '}</Text>
      <PawIcon size={12} color={theme.textMuted} />
      <View style={[styles.line, { backgroundColor: theme.border }]} />
    </View>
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

export default function RegisterScreen({ navigation }) {
  const { theme, type } = useTheme();
  const { register, googleLogin } = useAuth();
  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
    confirmPassword: "",
    role: "user",
  });
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(false);
  // Blocks a second tap that lands before `loading` re-renders the buttons.
  const busyRef = useRef(false);

  const validate = () => {
    const e = {};
    if (!form.name.trim()) e.name = "Name is required";
    if (!form.email.trim()) e.email = "Email is required";
    else if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) e.email = "Invalid email";

    const hasUpper = /[A-Z]/.test(form.password);
    const hasLower = /[a-z]/.test(form.password);
    const hasSpecial = /[!@#$%^&*(),.?":{}|<>\-_]/.test(form.password);

    if (!form.password) {
      e.password = "Password is required";
    } else if (form.password.length < 8 || !hasUpper || !hasLower || !hasSpecial) {
      e.password = "Min 8 chars, 1 special, mix of upper & lowercase";
    }

    if (form.password !== form.confirmPassword)
      e.confirmPassword = "Passwords do not match";
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const handleRegister = async () => {
    if (!validate() || busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    try {
      const data = await register(
        form.name,
        form.email,
        form.password,
        form.role,
      );
      if (data?.user && !data?.session) {
        navigation.navigate("ConfirmEmail", {
          email: form.email.trim().toLowerCase(),
        });
      }
    } catch (err) {
      Alert.alert("Registration Failed", getErrorMessage(err, "Could not create your account."));
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  };

  const handleGoogle = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    try {
      await googleLogin();
    } catch (err) {
      Alert.alert("Google Sign-In Failed", getErrorMessage(err));
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  };

  const passwordsMatch =
    form.confirmPassword.length > 0 && form.password === form.confirmPassword;
  // Input shows its error instead of a hint, so the match row hides while an error is up.
  const showMatch = passwordsMatch && !errors.confirmPassword;

  return (
    <Screen edges={["top", "bottom"]} pattern>
      <ScreenHeader
        title="Create Account"
        subtitle="Join our animal rescue community"
        mascot="heart"
      />

      <Animated.View entering={FadeInDown.delay(100).springify().damping(18)}>
        <Card padding={18} style={styles.card}>
          <Input
            label="Full Name"
            placeholder="Enter your Name"
            leftIcon="person-outline"
            value={form.name}
            onChangeText={(v) => setForm((f) => ({ ...f, name: v }))}
            autoCapitalize="words"
            autoComplete="name"
            textContentType="name"
            error={errors.name}
          />
          <Input
            label="Email"
            placeholder="you@example.com"
            leftIcon="mail-outline"
            value={form.email}
            onChangeText={(v) => setForm((f) => ({ ...f, email: v }))}
            keyboardType="email-address"
            autoComplete="email"
            textContentType="emailAddress"
            error={errors.email}
          />
          <Input
            label="Password"
            placeholder="8+ chars, upper, lower, special"
            leftIcon="lock-closed-outline"
            value={form.password}
            onChangeText={(v) => setForm((f) => ({ ...f, password: v }))}
            secureTextEntry
            autoComplete="new-password"
            textContentType="newPassword"
            error={errors.password}
          />
          {form.password ? <PasswordStrength password={form.password} /> : null}
          <Input
            label="Confirm Password"
            placeholder="Repeat password"
            leftIcon="shield-checkmark-outline"
            value={form.confirmPassword}
            onChangeText={(v) => setForm((f) => ({ ...f, confirmPassword: v }))}
            secureTextEntry
            autoComplete="new-password"
            textContentType="newPassword"
            error={errors.confirmPassword}
            style={showMatch ? styles.inputBeforeHint : styles.lastInput}
          />
          {showMatch ? <MatchHint style={styles.lastInput} /> : null}
        </Card>
      </Animated.View>

      <Animated.View entering={FadeInDown.delay(180).springify().damping(18)} style={styles.roleHead}>
        <PawIcon size={14} color={theme.primary} />
        <Text style={[type.smallStrong, styles.flex, { color: theme.textSecondary }]}>I am a...</Text>
      </Animated.View>
      <View style={styles.roleRow} accessibilityRole="radiogroup">
        {ROLES.map((r, i) => (
          <RoleTile
            key={r.key}
            role={r}
            index={i}
            selected={form.role === r.key}
            onPress={() => setForm((f) => ({ ...f, role: r.key }))}
          />
        ))}
      </View>

      <Button
        title="Create Account"
        icon="paw"
        onPress={handleRegister}
        loading={loading}
        size="lg"
        fullWidth
        style={styles.submit}
      />

      <OrDivider />

      {/* Google OAuth */}
      <Button
        title="Continue with Google"
        icon={<Ionicons name="logo-google" size={19} color={theme.text} />}
        onPress={handleGoogle}
        variant="secondary"
        size="lg"
        fullWidth
        disabled={loading}
      />

      <Pressable
        onPress={() => navigation.navigate("Login")}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Already have an account? Sign In"
        style={({ pressed }) => [styles.footer, { opacity: pressed ? 0.6 : 1 }]}
      >
        <Text style={[type.body, { color: theme.textSecondary }]}>
          Already have an account?{" "}
          <Text style={{ color: theme.primary, fontWeight: "700" }}>Sign In</Text>{' '}
        </Text>
      </Pressable>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { textAlign: "center" },
  card: { marginVertical: 0 },
  lastInput: { marginBottom: 2 },
  inputBeforeHint: { marginBottom: 0 },
  matchRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 6, marginLeft: 2 },
  strength: { marginTop: -4, marginBottom: 14 },
  strengthHead: { flexDirection: "row", alignItems: "center", marginBottom: 6 },
  track: { height: 6, overflow: "hidden" },
  bar: { height: "100%" },
  rules: { flexDirection: "row", flexWrap: "wrap", marginTop: 8, rowGap: 4 },
  rule: { width: "50%", flexDirection: "row", alignItems: "center", gap: 6 },
  roleHead: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 22, marginBottom: 10 },
  roleRow: { flexDirection: "row", gap: 10 },
  roleCell: { flex: 1 },
  roleTile: {
    alignItems: "center",
    gap: 8,
    paddingVertical: 14,
    paddingHorizontal: 6,
    borderWidth: 1.5,
  },
  roleIcon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  check: {
    position: "absolute",
    top: 6,
    right: 6,
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  submit: { marginTop: 24 },
  divider: { flexDirection: "row", alignItems: "center", marginVertical: 20, gap: 8 },
  line: { flex: 1, height: StyleSheet.hairlineWidth * 2 },
  footer: { alignSelf: "center", paddingVertical: 10, marginTop: 16 },
});
