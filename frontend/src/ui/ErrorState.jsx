// Inline "couldn't load" block with a Retry button. API unchanged:
//   <ErrorState message={error} onRetry={load} retrying={loading} />
//   <ErrorState compact message="Couldn't refresh." onRetry={load} />
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { Mascot } from './Mascot';
import { PawSpinner } from './PawLoader';

export const ErrorState = ({
  message = "Couldn't load this right now.",
  onRetry,
  retrying = false,
  compact = false,
  style,
}) => {
  const { theme, type, radius } = useTheme();

  const retryButton = onRetry ? (
    <Pressable
      onPress={onRetry}
      disabled={retrying}
      accessibilityRole="button"
      accessibilityState={{ disabled: retrying, busy: retrying }}
      style={({ pressed }) => [
        styles.button,
        compact && styles.compactButton,
        { borderColor: theme.primary, backgroundColor: theme.surface, opacity: retrying ? 0.6 : pressed ? 0.75 : 1 },
      ]}
    >
      {retrying ? <PawSpinner size={14} color={theme.primary} /> : <Ionicons name="refresh" size={15} color={theme.primary} />}
      <Text style={[type.smallStrong, { color: theme.primary }]}>{retrying ? 'Retrying…' : 'Retry'}</Text>
    </Pressable>
  ) : null;

  if (compact) {
    return (
      <Animated.View
        entering={FadeIn.duration(220)}
        style={[styles.compactBox, { backgroundColor: theme.errorSoft, borderRadius: radius.md }, style]}
      >
        <Ionicons name="cloud-offline-outline" size={18} color={theme.error} />
        <Text style={[type.small, styles.compactMsg, { color: theme.text }]}>{message}</Text>
        {retryButton}
      </Animated.View>
    );
  }

  return (
    <Animated.View
      entering={FadeIn.duration(260)}
      style={[styles.box, { backgroundColor: theme.surface, borderColor: theme.border, borderRadius: radius.lg }, style]}
    >
      <View style={[styles.mascotBlob, { backgroundColor: theme.errorSoft }]}>
        <Mascot name="oops" size={76} />
      </View>
      <Text style={[type.title, { color: theme.text, textAlign: 'center' }]}>Oops! Ruff moment.</Text>
      <Text style={[type.small, styles.msg, { color: theme.textSecondary }]}>{message}</Text>
      {retryButton}
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  box: { alignItems: 'center', padding: 20, borderWidth: 1, marginVertical: 8 },
  mascotBlob: { width: 96, height: 96, borderRadius: 48, alignItems: 'center', justifyContent: 'center', marginBottom: 10 },
  msg: { textAlign: 'center', marginTop: 4, flexShrink: 1 },
  compactBox: { flexDirection: 'row', alignItems: 'center', padding: 12, gap: 10, marginVertical: 8 },
  compactMsg: { flex: 1 },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 14,
    paddingVertical: 8,
    paddingHorizontal: 18,
    borderRadius: 999,
    borderWidth: 1.5,
  },
  compactButton: { marginTop: 0 },
});

export default ErrorState;
