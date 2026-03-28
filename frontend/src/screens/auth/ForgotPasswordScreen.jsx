import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Alert } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { authApi } from '../../api/index';
import { Input } from '../../components/Input';
import { Button } from '../../components/Button';

export default function ForgotPasswordScreen({ navigation }) {
  const { theme } = useTheme();
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  const handleSubmit = async () => {
    if (!email) return Alert.alert('Error', 'Please enter your email');
    setLoading(true);
    try {
      await authApi.forgotPassword(email);
      setSent(true);
    } catch (err) {
      Alert.alert('Error', err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container}>
      <Text style={styles.emoji}>🔑</Text>
      <Text style={[styles.title, { color: theme.text }]}>Forgot Password</Text>
      {sent ? (
        <View style={styles.successBox}>
          <Text style={styles.successEmoji}>📧</Text>
          <Text style={[styles.successText, { color: theme.text }]}>
            If this email is registered, you'll receive a password reset link shortly.
          </Text>
          <Button title="Back to Login" onPress={() => navigation.navigate('Login')} style={{ marginTop: 20 }} />
        </View>
      ) : (
        <>
          <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
            Enter your email and we'll send a reset link.
          </Text>
          <Input label="Email" placeholder="you@example.com" value={email} onChangeText={setEmail} keyboardType="email-address" />
          <Button title="Send Reset Link" onPress={handleSubmit} loading={loading} size="lg" style={{ marginTop: 8 }} />
          <Button title="Back to Login" onPress={() => navigation.navigate('Login')} variant="ghost" style={{ marginTop: 12 }} />
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flexGrow: 1, paddingHorizontal: 28, paddingTop: 100, paddingBottom: 40 },
  emoji: { fontSize: 56, textAlign: 'center', marginBottom: 16 },
  title: { fontSize: 26, fontWeight: '800', textAlign: 'center', marginBottom: 8 },
  subtitle: { fontSize: 14, textAlign: 'center', marginBottom: 32, lineHeight: 20 },
  successBox: { alignItems: 'center', paddingTop: 20 },
  successEmoji: { fontSize: 56, marginBottom: 16 },
  successText: { fontSize: 15, textAlign: 'center', lineHeight: 22 },
});
