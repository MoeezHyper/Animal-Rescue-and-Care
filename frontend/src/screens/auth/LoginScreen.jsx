import React, { useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, Alert } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { FadeInDown, ZoomIn } from 'react-native-reanimated';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { Screen, BackButton, Card, Input, Button, Mascot, PawIcon } from '../../ui';
import { getErrorMessage } from '../../api/axiosClient';

// "──── or ────" separator between email sign-in and Google.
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

export default function LoginScreen({ navigation }) {
  const { theme, type } = useTheme();
  const { login, googleLogin, resendConfirmation } = useAuth();
  const [form, setForm] = useState({ email: '', password: '' });
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(false);
  // Blocks a second tap that lands before `loading` re-renders the buttons.
  const busyRef = useRef(false);
  const passwordRef = useRef(null);

  const validate = () => {
    const e = {};
    if (!form.email.trim()) e.email = 'Email is required';
    else if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) e.email = 'Invalid email';
    if (!form.password) e.password = 'Password is required';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const handleLogin = async () => {
    if (!validate() || busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    try {
      await login(form.email, form.password);
    } catch (err) {
      if (/email not confirmed/i.test(err?.message || '')) {
        Alert.alert(
          'Email Not Confirmed',
          'Please open the confirmation link we emailed you before signing in.',
          [
            { text: 'OK', style: 'cancel' },
            {
              text: 'Resend Email',
              onPress: () =>
                resendConfirmation(form.email)
                  .then(() => Alert.alert('Email Sent', 'Check your inbox for a new confirmation link.'))
                  .catch((e) => Alert.alert('Could Not Resend', getErrorMessage(e))),
            },
          ],
        );
      } else {
        Alert.alert('Login Failed', getErrorMessage(err, 'Could not sign in.'));
      }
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
      Alert.alert('Google Sign-In Failed', getErrorMessage(err));
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  };

  const canGoBack = navigation.canGoBack();

  return (
    <Screen edges={['top', 'bottom']} pattern>
      {canGoBack ? <BackButton onPress={() => navigation.goBack()} style={styles.back} /> : null}

      {/* Hero */}
      <View style={[styles.header, !canGoBack && styles.headerNoBack]}>
        <Animated.View
          entering={ZoomIn.springify().damping(14)}
          style={[styles.mascotHalo, { backgroundColor: theme.primaryLight, borderColor: theme.primarySoft }]}
        >
          <Mascot name="paw" size={92} />
        </Animated.View>
        <Animated.Text
          entering={FadeInDown.delay(120).springify().damping(18)}
          style={[type.h1, styles.center, { color: theme.text }]}
          accessibilityRole="header"
        >
          Welcome Back 👋
        </Animated.Text>
        <Animated.Text
          entering={FadeInDown.delay(180).springify().damping(18)}
          style={[type.body, styles.center, styles.subtitle, { color: theme.textSecondary }]}
        >
          Sign in to the Integrated Animal Welfare and Rescue System
        </Animated.Text>
      </View>

      {/* Form */}
      <Animated.View entering={FadeInDown.delay(240).springify().damping(18)}>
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
            onPress={() => navigation.navigate('ForgotPassword')}
            hitSlop={8}
            accessibilityRole="button"
            style={({ pressed }) => [styles.forgotBtn, { opacity: pressed ? 0.6 : 1 }]}
          >
            <Text style={[type.smallStrong, { color: theme.primary }]}>Forgot Password?{' '}</Text>
          </Pressable>

          <Button title="Sign In" icon="log-in-outline" onPress={handleLogin} loading={loading} size="lg" fullWidth />
        </Card>
      </Animated.View>

      <Animated.View entering={FadeInDown.delay(320).springify().damping(18)}>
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
        onPress={() => navigation.navigate('Register')}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Don't have an account? Register"
        style={({ pressed }) => [styles.footer, { opacity: pressed ? 0.6 : 1 }]}
      >
        <Text style={[type.body, { color: theme.textSecondary }]}>
          Don't have an account?{' '}
          <Text style={{ color: theme.primary, fontWeight: '700' }}>Register</Text>{' '}
        </Text>
      </Pressable>
    </Screen>
  );
}

const styles = StyleSheet.create({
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
  divider: { flexDirection: 'row', alignItems: 'center', marginVertical: 20, gap: 8 },
  line: { flex: 1, height: StyleSheet.hairlineWidth * 2 },
  spacer: { flexGrow: 1, minHeight: 20 },
  footer: { alignSelf: 'center', paddingVertical: 10 },
});
