import React, { useRef, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, { FadeIn } from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { Screen, BackButton, Card, Input, Button, PawIcon, enter, popCute } from "../../ui";
import { getErrorMessage } from "../../api/axiosClient";

// Centred icon bubble + title + subtitle used at the top of this screen.
function HeroIcon({ icon, tone, badge }) {
  const { theme, radius } = useTheme();
  const p = theme.pastel[tone];
  return (
    <Animated.View
      entering={popCute()}
      style={[styles.heroBubble, { backgroundColor: p.bg, borderColor: p.border, borderRadius: radius.xxl }]}
    >
      <Ionicons name={icon} size={46} color={p.fg} />
      {badge ? (
        <Animated.View
          entering={popCute(140)}
          style={[styles.heroBadge, { backgroundColor: theme.surface, borderColor: p.border }]}
        >
          {badge}
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

export default function ForgotPasswordScreen({ navigation, route }) {
  const { theme, type } = useTheme();
  const { sendPasswordResetEmail } = useAuth();
  // Starts with the email typed on the sign-in screen.
  const [email, setEmail] = useState(route?.params?.email || "");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // Blocks a second submit (keyboard "send" + button tap) that lands before `loading` re-renders.
  const busyRef = useRef(false);
  const [sent, setSent] = useState(false);

  const handleSubmit = async () => {
    if (!email.trim()) return setError("Enter your email");
    if (!/\S+@\S+\.\S+/.test(email.trim())) return setError("Enter a valid email");
    if (busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    setError("");
    try {
      await sendPasswordResetEmail(email.trim());
      setSent(true);
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't send the link. Please try again."));
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  };

  // Back to the sign-in screen already in the stack, with this email.
  const backToSignIn = () => {
    const typed = email.trim().toLowerCase();
    navigation.popTo("Login", typed ? { email: typed } : undefined);
  };

  return (
    <Screen edges={["top", "bottom"]} pattern>
      {navigation.canGoBack() ? (
        <BackButton onPress={() => navigation.goBack()} style={styles.back} />
      ) : null}

      {sent ? (
        <View key="sent" style={styles.centerBlock}>
          <HeroIcon
            icon="mail-unread-outline"
            tone="sky"
            badge={<Ionicons name="checkmark" size={16} color={theme.success} />}
          />
          <Animated.Text
            entering={enter(40)}
            style={[type.h1, styles.center, { color: theme.text }]}
            accessibilityRole="header"
          >
            Check your email
          </Animated.Text>
          <Animated.View entering={enter(80)} style={styles.stretch}>
            <Card tint="sky" style={styles.sentCard}>
              <Text style={[type.body, styles.center, { color: theme.text }]}>
                We sent a reset link to{" "}
                <Text style={{ fontWeight: "700" }}>{email.trim()}</Text>. Open it on this phone.{" "}
              </Text>
            </Card>
            <Button
              title="Back to sign in"
              icon="arrow-back"
              onPress={backToSignIn}
              size="lg"
              fullWidth
              style={styles.gapTop}
            />
          </Animated.View>
        </View>
      ) : (
        <Animated.View key="form" entering={FadeIn.duration(200)} style={styles.centerBlock}>
          <HeroIcon
            icon="key-outline"
            tone="butter"
            badge={<PawIcon size={16} color={theme.primary} />}
          />
          <Animated.Text
            entering={enter(40)}
            style={[type.h1, styles.center, { color: theme.text }]}
            accessibilityRole="header"
          >
            Forgot password
          </Animated.Text>
          <Animated.Text
            entering={enter(80)}
            style={[type.body, styles.center, styles.subtitle, { color: theme.textSecondary }]}
          >
            Enter your email and we'll send you a reset link.
          </Animated.Text>

          <Animated.View entering={enter(120)} style={styles.stretch}>
            <Card padding={18} style={styles.formCard}>
              <Input
                label="Email"
                placeholder="you@example.com"
                leftIcon="mail-outline"
                value={email}
                onChangeText={(v) => {
                  setEmail(v);
                  if (error) setError("");
                }}
                keyboardType="email-address"
                autoComplete="email"
                textContentType="emailAddress"
                returnKeyType="send"
                onSubmitEditing={handleSubmit}
                error={error}
              />
              <Button
                title="Send reset link"
                icon="paper-plane-outline"
                onPress={handleSubmit}
                loading={loading}
                size="lg"
                fullWidth
              />
            </Card>
            <Button
              title="Back to sign in"
              onPress={backToSignIn}
              variant="ghost"
              fullWidth
              style={styles.gapTop}
            />
          </Animated.View>
        </Animated.View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  back: { marginTop: 4 },
  centerBlock: { alignItems: "center", paddingTop: 28 },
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
  center: { textAlign: "center" },
  subtitle: { marginTop: 6, marginBottom: 24, paddingHorizontal: 12 },
  stretch: { alignSelf: "stretch" },
  formCard: { marginVertical: 0 },
  sentCard: { marginTop: 20, paddingVertical: 20 },
  gapTop: { marginTop: 12 },
});
