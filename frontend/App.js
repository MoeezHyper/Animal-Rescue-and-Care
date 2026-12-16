import 'react-native-gesture-handler';
// Must come before any screen module: makes <Text> default to Nunito.
import './src/ui/applyGlobalFont';
import React, { useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider } from './src/context/AuthContext';
import { ThemeProvider, useTheme } from './src/context/ThemeContext';
import AppNavigator from './src/navigation/AppNavigator';
import ErrorBoundary from './src/components/ErrorBoundary';
import AppUpdateHost from './src/components/AppUpdateHost';
import { FullScreenLoader } from './src/ui/PawLoader';
import { ToastProvider } from './src/ui/Toast';

// Never block the app on fonts for long: if Nunito has not loaded after this
// many ms (or failed), carry on with the system font.
const FONT_TIMEOUT_MS = 4000;

function FontGate({ children }) {
  const { fontsLoaded, fontError } = useTheme();
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    if (fontsLoaded) return undefined;
    const t = setTimeout(() => setTimedOut(true), FONT_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [fontsLoaded]);

  if (!fontsLoaded && !fontError && !timedOut) {
    return <FullScreenLoader message="Fluffing the cushions…" />;
  }
  return children;
}

function RootApp() {
  const { isDark } = useTheme();
  return (
    <>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      {/* Inner boundary: a crashing screen shows "Try again" but keeps the session. */}
      <ErrorBoundary>
        <AppNavigator />
      </ErrorBoundary>
      {/* In-app updater (Android release builds only): banner + sheet over every screen. */}
      <AppUpdateHost />
    </>
  );
}

export default function App() {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        {/* Outer boundary: last resort if a provider itself throws. */}
        <ErrorBoundary>
          <ThemeProvider>
            <AuthProvider>
              <ToastProvider>
                <FontGate>
                  <RootApp />
                </FontGate>
              </ToastProvider>
            </AuthProvider>
          </ThemeProvider>
        </ErrorBoundary>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
