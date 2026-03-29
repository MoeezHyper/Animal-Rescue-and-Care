import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { Button } from '../../components/Button';

export default function ConfirmEmailScreen({ route, navigation }) {
  const { theme } = useTheme();
  const { email } = route.params || {};

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      <Text style={styles.emoji}>✉️</Text>
      <Text style={[styles.title, { color: theme.text }]}>Check your email</Text>
      <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
        We've sent a verification link to{'\n'}
        <Text style={[styles.email, { color: theme.text }]}>{email}</Text>
      </Text>
      
      <Text style={[styles.instructions, { color: theme.textSecondary }]}>
        Click the link in the email to confirm your account and automatically sign in.
      </Text>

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
