import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useFonts } from 'expo-font';
import {
  COLORS as TOKEN_COLORS,
  SPACE,
  RADIUS,
  MOTION,
  buildType,
  buildFont,
  buildShadow,
  pastelFor,
} from '../ui/tokens';
import { FONT_MAP, setFontsReady } from '../ui/fonts';

export const ThemeContext = createContext(null);

// Kept as a named export: ErrorBoundary (and any old code) reads COLORS.light.
export const COLORS = TOKEN_COLORS;

const buildValue = (isDark, fontsLoaded, toggleTheme, fontError) => {
  const theme = isDark ? COLORS.dark : COLORS.light;
  return {
    // ── original API (unchanged) ──
    theme,
    isDark,
    toggleTheme,
    // ── design-system tokens ──
    colors: theme, // alias of `theme`
    type: buildType(fontsLoaded), // typography presets, spread into Text styles
    font: buildFont(fontsLoaded), // { regular, semibold, bold, extrabold } families
    space: SPACE,
    radius: RADIUS,
    shadow: buildShadow(isDark), // { none, sm, md, lg, glow(hex) }
    motion: MOTION,
    pastel: theme.pastel, // { mint, peach, sky, lavender, butter, rose } -> { bg, fg, border }
    pastelFor, // (key) => pastel name, stable per string
    fontsLoaded,
    fontError: fontError || null,
  };
};

// Fallback used outside the provider (ErrorBoundary's outer fallback).
const FALLBACK_VALUE = buildValue(false, false, () => {}, null);

export const ThemeProvider = ({ children }) => {
  const [isDark, setIsDark] = useState(false);
  const [fontsLoaded, fontError] = useFonts(FONT_MAP);
  const toggleTheme = useCallback(() => setIsDark((prev) => !prev), []);

  useEffect(() => {
    setFontsReady(!!fontsLoaded);
  }, [fontsLoaded]);

  // setFontsReady must be true before the first render that uses Nunito, so
  // flip it synchronously too (the effect above keeps it in sync).
  if (fontsLoaded) setFontsReady(true);

  const value = useMemo(
    () => buildValue(isDark, !!fontsLoaded, toggleTheme, fontError),
    [isDark, fontsLoaded, toggleTheme, fontError],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

export const useTheme = () => {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
};

// Same as useTheme() but never throws — returns light-mode tokens when used
// outside ThemeProvider. Only needed by components that may render above the
// provider (e.g. the ErrorBoundary fallback).
export const useThemeSafe = () => useContext(ThemeContext) || FALLBACK_VALUE;
