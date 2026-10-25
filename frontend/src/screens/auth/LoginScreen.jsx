import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert, StatusBar } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { Input } from '../../components/Input';
import { Button } from '../../components/Button';

export default function LoginScreen({ navigation }) {
  const { theme } = useTheme();
  const { login, googleLogin, resendConfirmation } = useAuth();
  const [form, setForm] = useState({ email: '', password: '' });
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(false);

  const validate = () => {
    const e = {};
    if (!form.email.trim()) e.email = 'Email is required';
    else if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) e.email = 'Invalid email';
    if (!form.password) e.password = 'Password is required';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const handleLogin = async () => {
    if (!validate()) return;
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
                  .catch((e) => Alert.alert('Could Not Resend', e.message)),
            },
          ],
        );
      } else {
        Alert.alert('Login Failed', err.message);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.background }}
      contentContainerStyle={styles.container}
      keyboardShouldPersistTaps="handled"
    >
      <StatusBar barStyle={theme.background === '#f8fafc' ? 'dark-content' : 'light-content'} />
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.emoji}>🐾</Text>
        <Text style={[styles.title, { color: theme.text }]}>Welcome Back</Text>
        <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
          Sign in to your Animal Rescue account
        </Text>
      </View>

      {/* Form */}
      <View style={styles.form}>
        <Input
          label="Email"
          placeholder="you@example.com"
          value={form.email}
          onChangeText={(v) => setForm(f => ({ ...f, email: v }))}
          keyboardType="email-address"
          error={errors.email}
        />
        <Input
          label="Password"
          placeholder="Your password"
          value={form.password}
          onChangeText={(v) => setForm(f => ({ ...f, password: v }))}
          secureTextEntry
          error={errors.password}
        />

        <TouchableOpacity onPress={() => navigation.navigate('ForgotPassword')} style={styles.forgotBtn}>
          <Text style={[styles.forgotText, { color: theme.primary }]}>Forgot Password?</Text>
        </TouchableOpacity>

        <Button title="Sign In" onPress={handleLogin} loading={loading} size="lg" style={{ marginTop: 8 }} />

        {/* Divider */}
        <View style={styles.divider}>
          <View style={[styles.line, { backgroundColor: theme.border }]} />
          <Text style={[styles.orText, { color: theme.textSecondary }]}>or</Text>
          <View style={[styles.line, { backgroundColor: theme.border }]} />
        </View>

        {/* Google OAuth */}
        <Button 
          title="🔵  Continue with Google" 
          onPress={async () => {
            setLoading(true);
            try { 
              await googleLogin(); 
            } catch (err) { 
              Alert.alert('Google Sign-In Failed', err.message); 
            } finally { 
              setLoading(false); 
            }
          }} 
          variant="secondary" 
          size="lg" 
          disabled={loading}
        />
      </View>

      {/* Footer */}
      <TouchableOpacity onPress={() => navigation.navigate('Register')} style={styles.footer}>
        <Text style={[styles.footerText, { color: theme.textSecondary }]}>
          Don't have an account?{' '}
          <Text style={{ color: theme.primary, fontWeight: '700' }}>Register</Text>
        </Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flexGrow: 1, paddingHorizontal: 28, paddingTop: 80, paddingBottom: 40 },
  header: { alignItems: 'center', marginBottom: 36 },
  emoji: { fontSize: 52, marginBottom: 12 },
  title: { fontSize: 28, fontWeight: '800', marginBottom: 6 },
  subtitle: { fontSize: 14, textAlign: 'center' },
  form: { flex: 1 },
  forgotBtn: { alignSelf: 'flex-end', marginTop: -4, marginBottom: 16 },
  forgotText: { fontSize: 13, fontWeight: '600' },
  divider: { flexDirection: 'row', alignItems: 'center', marginVertical: 20, gap: 14, width: '100%' },
  line: { flex: 1, height: 1 },
  orText: { fontSize: 13, textAlign: 'center', fontWeight: '600', textTransform: 'uppercase' },
  footer: { alignItems: 'center', marginTop: 24 },
  footerText: { fontSize: 14 },
});
