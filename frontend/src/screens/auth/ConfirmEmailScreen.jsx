import React, { useRef, useState } from 'react';
import { View, Text, StyleSheet, Alert } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { FadeInDown, ZoomIn } from 'react-native-reanimated';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { Screen, BackButton, Card, Button, PawIcon, enteringFor } from '../../ui';
import { getErrorMessage } from '../../api/axiosClient';

const STEPS = [
  { key: 'same', icon: 'phone-portrait-outline', text: 'Open the link on this device to confirm your account and sign in automatically.' },
  { key: 'other', icon: 'laptop-outline', text: 'If you confirm on another device, come back and sign in with your password.' },
];

export default function ConfirmEmailScreen({ route, navigation }) {
  const { theme, type, radius } = useTheme();
  const { email } = route.params || {};
  const { resendConfirmation } = useAuth();
  const [resending, setResending] = useState(false);
  // Blocks a second tap that lands before `resending` re-renders the button.
  const busyRef = useRef(false);

  const handleResend = async () => {
    if (!email || busyRef.current) return;
    busyRef.current = true;
    setResending(true);
    try {
      await resendConfirmation(email);
      Alert.alert('Email Sent', 'A new confirmation link is on its way.');
    } catch (err) {
      // Supabase rate-limits resends (about one per minute).
      Alert.alert('Could Not Resend', getErrorMessage(err));
    } finally {
      busyRef.current = false;
      setResending(false);
    }
  };

  const sky = theme.pastel.sky;

  return (
    <Screen edges={['top', 'bottom']} pattern contentContainerStyle={styles.content}>
      {navigation.canGoBack() ? (
        <BackButton onPress={() => navigation.goBack()} style={styles.back} />
      ) : null}

      <View style={styles.main}>
        {/* Envelope with a paw "stamp" */}
        <Animated.View
          entering={ZoomIn.springify().damping(13)}
          style={[styles.envelope, { backgroundColor: sky.bg, borderColor: sky.border, borderRadius: radius.xxl }]}
        >
          <Ionicons name="mail-outline" size={52} color={sky.fg} />
          <Animated.View
            entering={ZoomIn.delay(300).springify().damping(9)}
            style={[styles.stamp, { backgroundColor: theme.surface, borderColor: sky.border }]}
          >
            <PawIcon size={18} color={theme.primary} heart />
          </Animated.View>
        </Animated.View>

        <Animated.Text
          entering={FadeInDown.delay(120).springify().damping(18)}
          style={[type.h1, styles.center, { color: theme.text }]}
          accessibilityRole="header"
        >
          Check your email
        </Animated.Text>
        <Animated.Text
          entering={FadeInDown.delay(170).springify().damping(18)}
          style={[type.body, styles.center, styles.subtitle, { color: theme.textSecondary }]}
        >
          We've sent a verification link to
        </Animated.Text>

        {email ? (
          <Animated.View
            entering={FadeInDown.delay(220).springify().damping(18)}
            style={[styles.emailPill, { backgroundColor: theme.surface, borderColor: theme.border, borderRadius: radius.pill }]}
          >
            <Ionicons name="at" size={15} color={theme.primary} />
            <Text
              style={[type.bodyStrong, styles.emailText, { color: theme.text }]}
              numberOfLines={1}
              ellipsizeMode="middle"
            >
              {email}
            </Text>
            <View style={styles.emailSpacer} />
          </Animated.View>
        ) : null}

        <Card padding={16} style={styles.steps}>
          {STEPS.map((s, i) => (
            <Animated.View key={s.key} entering={enteringFor(i, { delay: 280 })} style={[styles.step, i > 0 && styles.stepGap]}>
              <View style={[styles.stepIcon, { backgroundColor: theme.primaryLight, borderRadius: radius.sm }]}>
                <Ionicons name={s.icon} size={17} color={theme.primary} />
              </View>
              <Text style={[type.small, styles.flex, { color: theme.textSecondary }]}>{s.text}</Text>
            </Animated.View>
          ))}
        </Card>

        <Animated.Text
          entering={FadeInDown.delay(380).springify().damping(18)}
          style={[type.caption, styles.center, styles.tip, { color: theme.textSecondary }]}
        >
          Can't find it? Peek in your spam folder 🐾
        </Animated.Text>
      </View>

      <Animated.View entering={FadeInDown.delay(420).springify().damping(18)} style={styles.actions}>
        {email ? (
          <Button
            title="Resend Email"
            icon="refresh"
            onPress={handleResend}
            loading={resending}
            size="lg"
            fullWidth
          />
        ) : null}

        <Button
          title="Back to Sign In"
          onPress={() => navigation.navigate('Login')}
          variant="secondary"
          size="lg"
          fullWidth
        />
      </Animated.View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { justifyContent: 'space-between' },
  back: { marginTop: 4 },
  main: { alignItems: 'center', paddingTop: 24 },
  envelope: {
    width: 112,
    height: 112,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 20,
  },
  stamp: {
    position: 'absolute',
    top: -8,
    right: -8,
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  center: { textAlign: 'center' },
  flex: { flex: 1 },
  subtitle: { marginTop: 8 },
  // Stretched (not content-sized): Android measures row text too narrow otherwise.
  emailPill: {
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderWidth: 1,
    marginTop: 10,
  },
  emailText: { flex: 1, textAlign: 'center' },
  emailSpacer: { width: 15 },
  steps: { alignSelf: 'stretch', marginTop: 24, marginVertical: 0 },
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  stepGap: { marginTop: 12 },
  stepIcon: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  tip: { marginTop: 14 },
  actions: { alignSelf: 'stretch', gap: 12, marginTop: 28 },
});
