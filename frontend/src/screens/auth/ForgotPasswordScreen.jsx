import React, { useRef, useState } from "react";
import { View, Text, StyleSheet, Alert } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, { FadeIn, FadeInDown, ZoomIn } from "react-native-reanimated";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { Screen, BackButton, Card, Input, Button, PawIcon } from "../../ui";
import { getErrorMessage } from "../../api/axiosClient";

// Centred icon bubble + title + subtitle used at the top of this screen.
function HeroIcon({ icon, tone, badge }) {
  const { theme, radius } = useTheme();
  const p = theme.pastel[tone];
  return (
    <Animated.View
      entering={ZoomIn.springify().damping(13)}
      style={[styles.heroBubble, { backgroundColor: p.bg, borderColor: p.border, borderRadius: radius.xxl }]}
    >
      <Ionicons name={icon} size={46} color={p.fg} />
      {badge ? (
        <Animated.View
          entering={ZoomIn.delay(260).springify().damping(10)}
          style={[styles.heroBadge, { backgroundColor: theme.surface, borderColor: p.border }]}
        >
          {badge}
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

export default function ForgotPasswordScreen({ navigation }) {
  const { theme, type } = useTheme();
  const { sendPasswordResetEmail } = useAuth();
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  // Blocks a second submit (keyboard "send" + button tap) that lands before `loading` re-renders.
  const busyRef = useRef(false);
  const [sent, setSent] = useState(false);

  const handleSubmit = async () => {
    if (!email.trim()) return Alert.alert("Error", "Please enter your email");
    if (!/\S+@\S+\.\S+/.test(email.trim()))
      return Alert.alert("Error", "Please enter a valid email");
    if (busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    try {
      await sendPasswordResetEmail(email.trim());
      setSent(true);
    } catch (err) {
      Alert.alert("Error", getErrorMessage(err, "Could not send the reset email."));
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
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
            entering={FadeInDown.delay(120).springify().damping(18)}
            style={[type.h1, styles.center, { color: theme.text }]}
            accessibilityRole="header"
          >
            Forgot Password
          </Animated.Text>
          <Animated.View entering={FadeInDown.delay(200).springify().damping(18)} style={styles.stretch}>
            <Card tint="sky" style={styles.sentCard}>
              <Text style={[type.title, styles.center, { color: theme.pastel.sky.fg }]}>
                Check your inbox 📬
              </Text>
              <Text style={[type.body, styles.center, styles.sentText, { color: theme.text }]}>
                Password reset email sent. Please check your inbox and open the link
                in this app.
              </Text>
            </Card>
            <Button
              title="Back to Login"
              icon="arrow-back"
              onPress={() => navigation.navigate("Login")}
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
            entering={FadeInDown.delay(120).springify().damping(18)}
            style={[type.h1, styles.center, { color: theme.text }]}
            accessibilityRole="header"
          >
            Forgot Password
          </Animated.Text>
          <Animated.Text
            entering={FadeInDown.delay(170).springify().damping(18)}
            style={[type.body, styles.center, styles.subtitle, { color: theme.textSecondary }]}
          >
            Enter your email and we'll send a reset link. It happens to the best of us!
          </Animated.Text>

          <Animated.View entering={FadeInDown.delay(230).springify().damping(18)} style={styles.stretch}>
            <Card padding={18} style={styles.formCard}>
              <Input
                label="Email"
                placeholder="you@example.com"
                leftIcon="mail-outline"
                value={email}
                onChangeText={setEmail}
                keyboardType="email-address"
                autoComplete="email"
                textContentType="emailAddress"
                returnKeyType="send"
                onSubmitEditing={handleSubmit}
              />
              <Button
                title="Send Reset Link"
                icon="paper-plane-outline"
                onPress={handleSubmit}
                loading={loading}
                size="lg"
                fullWidth
              />
            </Card>
            <Button
              title="Back to Login"
              onPress={() => navigation.navigate("Login")}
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
  sentText: { marginTop: 6 },
  gapTop: { marginTop: 12 },
});
