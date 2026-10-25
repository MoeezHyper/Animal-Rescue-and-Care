import React, { useState } from 'react';
import { View, Text, StyleSheet, Alert } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { Button } from '../../components/Button';

export default function ConfirmEmailScreen({ route, navigation }) {
  const { theme } = useTheme();
  const { email } = route.params || {};
  const { resendConfirmation } = useAuth();
  const [resending, setResending] = useState(false);

  const handleResend = async () => {
    if (!email) return;
    setResending(true);
    try {
      await resendConfirmation(email);
      Alert.alert('Email Sent', 'A new confirmation link is on its way.');
    } catch (err) {
      // Supabase rate-limits resends (about one per minute).
      Alert.alert('Could Not Resend', err.message);
    } finally {
      setResending(false);
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      <Text style={styles.emoji}>✉️</Text>
      <Text style={[styles.title, { color: theme.text }]}>Check your email</Text>
      <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
        We've sent a verification link to{'\n'}
        <Text style={[styles.email, { color: theme.text }]}>{email}</Text>
      </Text>
      
      <Text style={[styles.instructions, { color: theme.textSecondary }]}>
        Open the link on this device to confirm your account and sign in automatically.
        If you confirm on another device, come back and sign in with your password.
      </Text>

      {email ? (
        <Button
          title="Resend Email"
          onPress={handleResend}
          loading={resending}
          style={[styles.button, { marginBottom: 12 }]}
        />
      ) : null}

      <Button 
        title="Back to Sign In" 
        onPress={() => navigation.navigate('Login')} 
        variant="secondary"
        style={styles.button}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 28,
    justifyContent: 'center',
    alignItems: 'center',
  },
  emoji: {
    fontSize: 64,
    marginBottom: 24,
  },
  title: {
    fontSize: 28,
    fontWeight: '800',
    marginBottom: 12,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 16,
    textAlign: 'center',
    lineHeight: 24,
    marginBottom: 32,
  },
  email: {
    fontWeight: '700',
  },
  instructions: {
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: 40,
  },
  button: {
    width: '100%',
  }
});
