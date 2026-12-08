import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useThemeSafe } from '../context/ThemeContext';
import { Mascot } from './Mascot';
import { PawPattern } from './Paw';

// Shown instead of a red screen (dev) / white crash (production) when a
// component throws while rendering. Works with or without a ThemeProvider
// (only uses useThemeSafe + dependency-free pieces).
const ErrorFallback = ({ onRetry }) => {
  const { theme, type } = useThemeSafe();
  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      <PawPattern color={theme.pattern} opacity={0.05} />
      <View style={[styles.blob, { backgroundColor: theme.errorSoft }]}>
        <Mascot name="oops" size={130} />
      </View>
      <Text style={[type.h2, styles.title, { color: theme.text }]}>Something went wrong</Text>
      <Text style={[type.body, styles.message, { color: theme.textSecondary }]}>
        The app hit an unexpected problem. Your data is safe — please try again.
      </Text>
      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        style={({ pressed }) => [
          styles.button,
          { backgroundColor: theme.primary, opacity: pressed ? 0.85 : 1, transform: [{ scale: pressed ? 0.97 : 1 }] },
        ]}
      >
        <Text style={[type.button, { color: theme.onPrimary }]}>Try again</Text>
      </Pressable>
    </View>
  );
};

export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, resetKey: 0 };
    this.handleRetry = this.handleRetry.bind(this);
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    // Ends up in Metro (dev) and logcat / device logs (production builds).
    console.error('[ErrorBoundary] Uncaught render error:', error, info?.componentStack);
    if (typeof this.props.onError === 'function') {
      try {
        this.props.onError(error, info);
      } catch (_e) {
        // never let the logger crash the fallback
      }
    }
  }

  handleRetry() {
    // A new key remounts the subtree from scratch instead of re-rendering
    // the same broken state.
    this.setState((s) => ({ hasError: false, resetKey: s.resetKey + 1 }));
  }

  render() {
    if (this.state.hasError) {
      return <ErrorFallback onRetry={this.handleRetry} />;
    }
    return <React.Fragment key={this.state.resetKey}>{this.props.children}</React.Fragment>;
  }
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  blob: { width: 164, height: 164, borderRadius: 82, alignItems: 'center', justifyContent: 'center', marginBottom: 20 },
  title: { marginBottom: 8, textAlign: 'center' },
  message: { textAlign: 'center', marginBottom: 24, maxWidth: 320 },
  button: { paddingVertical: 14, paddingHorizontal: 32, borderRadius: 999, minWidth: 160, alignItems: 'center' },
});

export default ErrorBoundary;
