import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, Alert } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { Screen, BackButton, Card, Input, Button, Mascot, PawSpinner, SuccessCheck, enter, popCute } from '../../ui';
import { getErrorMessage } from '../../api/axiosClient';
import { useClearErrorsOnEdit } from '../../utils/screenHelpers';

// "──── or ────" separator between email sign-in and Google.
function OrDivider() {
  const { theme, type } = useTheme();
  return (
    <View style={styles.divider} accessible={false}>
      <View style={[styles.line, { backgroundColor: theme.textMuted }]} />
      <Text style={[type.caption, { color: theme.textMuted }]}>or{' '}</Text>
      <View style={[styles.line, { backgroundColor: theme.textMuted }]} />
    </View>
  );
}

// Shown over the form once the password is accepted, until the app has loaded
// the account (role, profile) and replaces this screen with Home. Without it
// the form looked idle for a few seconds and Home then appeared out of nowhere.
function SignedInOverlay() {
  const { theme, type } = useTheme();
  return (
    <Animated.View
      entering={FadeIn.duration(180)}
      style={[StyleSheet.absoluteFill, styles.overlay, { backgroundColor: theme.background }]}
      accessibilityLiveRegion="polite"
      accessibilityLabel="Signed in. Loading your dashboard."
    >
      <SuccessCheck size={92} burst={false} />
      <Text style={[type.h2, styles.center, { color: theme.text, marginTop: 18 }]}>Signed in!{' '}</Text>
      <View style={styles.overlayRow}>
        <PawSpinner size={16} color={theme.primary} />
        <Text style={[type.body, { color: theme.textSecondary }]}>Loading your dashboard...{' '}</Text>
      </View>
    </Animated.View>
  );
}

// If Home hasn't replaced the login screen by then (very slow network), give
// the form back so the user isn't stuck looking at the overlay.
const SIGNED_IN_FALLBACK_MS = 30000;

export default function LoginScreen({ navigation, route }) {
  const { theme, type } = useTheme();
  const { login, googleLogin } = useAuth();
  // Email typed on Create account / Forgot password comes along.
  const paramEmail = route?.params?.email || '';
  const [form, setForm] = useState({ email: paramEmail, password: '' });
  useEffect(() => {
    if (paramEmail) setForm((f) => (f.email.trim() ? f : { ...f, email: paramEmail }));
  }, [paramEmail]);
  const [errors, setErrors] = useState({});
  useClearErrorsOnEdit(setErrors, form);
  const [loading, setLoading] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  // The paw waves hello once the screen has settled (instead of a hand emoji).
  const [hello, setHello] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setHello(1), 650);
    return () => clearTimeout(t);
  }, []);
  // Blocks a second tap that lands before `loading` re-renders the buttons.
  const busyRef = useRef(false);
  const passwordRef = useRef(null);

  const validate = () => {
    const e = {};
    if (!form.email.trim()) e.email = 'Enter your email';
    else if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) e.email = 'Enter a valid email';
    if (!form.password) e.password = 'Enter your password';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  useEffect(() => {
    if (!signedIn) return undefined;
    const t = setTimeout(() => {
      setSignedIn(false);
      busyRef.current = false;
      setLoading(false);
    }, SIGNED_IN_FALLBACK_MS);
    return () => clearTimeout(t);
  }, [signedIn]);

  const handleLogin = async () => {
    if (!validate() || busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    try {
      await login(form.email, form.password);
      // Password accepted: keep the form busy and show the overlay; the
      // navigator swaps this screen for Home once the account has loaded.
      setSignedIn(true);
      return;
    } catch (err) {
      const message = err?.message || '';
      const email = form.email.trim().toLowerCase();
      if (/email not confirmed/i.test(message)) {
        Alert.alert('Confirm your email first', 'Open the link we emailed you, then sign in.', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Check email', onPress: () => navigation.navigate('ConfirmEmail', { email }) },
        ]);
      } else if (/invalid login credentials|invalid credentials/i.test(message)) {
        Alert.alert("Couldn't sign you in", "That email and password don't match.", [
          { text: 'Try again', style: 'cancel' },
          { text: 'Reset password', onPress: () => navigation.navigate('ForgotPassword', { email }) },
        ]);
      } else {
        Alert.alert("Couldn't sign you in", getErrorMessage(err, 'Please try again.'));
      }
    }
    busyRef.current = false;
    setLoading(false);
  };

  const handleGoogle = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    try {
      await googleLogin();
    } catch (err) {
      Alert.alert("Couldn't sign in with Google", getErrorMessage(err));
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  };

  const canGoBack = navigation.canGoBack();

  return (
    <View style={styles.root}>
      <Screen edges={['top', 'bottom']} pattern>
        {canGoBack ? <BackButton onPress={() => navigation.goBack()} style={styles.back} /> : null}

        {/* Hero */}
        <View style={[styles.header, !canGoBack && styles.headerNoBack]}>
          <Animated.View
            entering={popCute()}
            style={[styles.mascotHalo, { backgroundColor: theme.primaryLight, borderColor: theme.primarySoft }]}
          >
            <Mascot name="paw" size={92} wiggle={hello} />
          </Animated.View>
          <Animated.Text
            entering={enter(40)}
            style={[type.h1, styles.center, { color: theme.text }]}
            accessibilityRole="header"
          >
            Welcome back
          </Animated.Text>
          <Animated.Text
            entering={enter(80)}
            style={[type.body, styles.center, styles.subtitle, { color: theme.textSecondary }]}
          >
            Sign in to the Integrated Animal Welfare and Rescue System
          </Animated.Text>
        </View>

        {/* Form */}
        <Animated.View entering={enter(120)}>
          <Card padding={18} style={styles.formCard}>
            <Input
              label="Email"
              placeholder="you@example.com"
              leftIcon="mail-outline"
              value={form.email}
              onChangeText={(v) => setForm((f) => ({ ...f, email: v }))}
              keyboardType="email-address"
              autoComplete="email"
              textContentType="emailAddress"
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => passwordRef.current?.focus()}
              error={errors.email}
            />
            <Input
              ref={passwordRef}
              label="Password"
              placeholder="Your password"
              leftIcon="lock-closed-outline"
              value={form.password}
              onChangeText={(v) => setForm((f) => ({ ...f, password: v }))}
              secureTextEntry
              autoComplete="password"
              textContentType="password"
              returnKeyType="go"
              onSubmitEditing={handleLogin}
              error={errors.password}
            />

            <Pressable
              onPress={() => navigation.navigate('ForgotPassword', { email: form.email.trim().toLowerCase() })}
              hitSlop={8}
              accessibilityRole="button"
              style={({ pressed }) => [styles.forgotBtn, { opacity: pressed ? 0.6 : 1 }]}
            >
              <Text style={[type.smallStrong, { color: theme.primary }]}>Forgot password?{' '}</Text>
            </Pressable>

            <Button title="Sign in" icon="log-in-outline" onPress={handleLogin} loading={loading} size="lg" fullWidth />
          </Card>
        </Animated.View>

        <Animated.View entering={enter(160)}>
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
        </Animated.View>

        {/* Footer */}
        <View style={styles.spacer} />
        <Pressable
          onPress={() => navigation.popTo('Register')}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Don't have an account? Create account"
          style={({ pressed }) => [styles.footer, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Text style={[type.body, { color: theme.textSecondary }]}>
            Don't have an account?{' '}
            <Text style={{ color: theme.primary, fontWeight: '700' }}>Create account</Text>{' '}
          </Text>
        </Pressable>
      </Screen>
      {signedIn ? <SignedInOverlay /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  overlay: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  overlayRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
  back: { marginTop: 4 },
  header: { alignItems: 'center', marginTop: 8, marginBottom: 22 },
  headerNoBack: { marginTop: 28 },
  mascotHalo: {
    width: 116,
    height: 116,
    borderRadius: 58,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  center: { textAlign: 'center' },
  subtitle: { marginTop: 6, paddingHorizontal: 16 },
  formCard: { marginVertical: 0 },
  forgotBtn: { alignSelf: 'flex-end', marginTop: -4, marginBottom: 16, paddingVertical: 2 },
  divider: { flexDirection: 'row', alignItems: 'center', marginVertical: 20, gap: 12 },
  // A clear 1 px rule at low opacity: theme.border was too close to the background.
  line: { flex: 1, height: 1, opacity: 0.35 },
  spacer: { flexGrow: 1, minHeight: 20 },
  footer: { alignSelf: 'center', paddingVertical: 10 },
});
