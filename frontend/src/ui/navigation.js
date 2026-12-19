// Navigation styling presets (no routes here; navigators own those).
//
// Transitions run on the native driver (React Navigation's Animated with
// useNativeDriver), are gesture-friendly springs that settle in ~300 ms, and
// collapse to a short cross-fade when the OS "Reduce Motion" setting is on.
//   stacks  → iOS-style slide from the right (swipe-back on iOS)
//   sheets  → forms slide up from the bottom (swipe-down on iOS)
//   fade    → results / receipts fade in with a very slight scale-up (0.97 → 1)
//   tabs    → switch instantly (no cross-fade, see useTransitionOptions)
// Navigators should use `useTransitionOptions()` (live Reduce Motion); the
// static exports below are kept for compatibility.
import { useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, Easing } from 'react-native';
import { DarkTheme, DefaultTheme } from '@react-navigation/native';
import { TransitionPresets } from '@react-navigation/stack';
import { useReducedMotion } from 'react-native-reanimated';

// Critically damped (no bounce), settles in ~300 ms; velocity-aware so a
// released swipe-back finishes naturally. Thresholds are in px.
const SLIDE_SPEC = {
  animation: 'spring',
  config: {
    stiffness: 420,
    damping: 41,
    mass: 1,
    overshootClamping: true,
    restDisplacementThreshold: 10,
    restSpeedThreshold: 10,
  },
};
const SHEET_SPEC = {
  animation: 'spring',
  config: { ...SLIDE_SPEC.config, stiffness: 360, damping: 38 },
};
const FADE_OPEN = { animation: 'timing', config: { duration: 220, easing: Easing.out(Easing.cubic) } };
const FADE_CLOSE = { animation: 'timing', config: { duration: 180, easing: Easing.in(Easing.cubic) } };
const CROSSFADE = { animation: 'timing', config: { duration: 150, easing: Easing.linear } };

// Fade + slight scale-up (dialogs, receipts, "done" screens).
const forFadeScale = ({ current }) => ({
  cardStyle: {
    opacity: current.progress.interpolate({ inputRange: [0, 0.6, 1], outputRange: [0, 1, 1] }),
    transform: [{ scale: current.progress.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] }) }],
  },
});

// Reduce Motion: opacity only, no movement (swipe-back still works and fades).
const forCrossFade = ({ current }) => ({
  cardStyle: { opacity: current.progress },
});

const REDUCED = {
  cardStyleInterpolator: forCrossFade,
  transitionSpec: { open: CROSSFADE, close: CROSSFADE },
};

const SLIDE = {
  ...TransitionPresets.SlideFromRightIOS,
  transitionSpec: { open: SLIDE_SPEC, close: SLIDE_SPEC },
};

const SHEET = {
  ...TransitionPresets.ModalSlideFromBottomIOS,
  transitionSpec: { open: SHEET_SPEC, close: SHEET_SPEC },
};

const FADE = {
  gestureEnabled: false,
  cardStyleInterpolator: forFadeScale,
  transitionSpec: { open: FADE_OPEN, close: FADE_CLOSE },
};

// Default for every stack: iOS-style slide from the right, header-less,
// themed card background (no white flash between screens in dark mode).
export const buildStackScreenOptions = (theme, { reduceMotion = false } = {}) => ({
  headerShown: false,
  ...(reduceMotion ? REDUCED : SLIDE),
  cardStyle: { backgroundColor: theme.background },
});

// Forms / "create" flows: slide up from the bottom like a sheet.
//   <Stack.Screen name="BookAppointment" component={…} options={sheetScreenOptions} />
export const sheetScreenOptions = SHEET;

// Results / receipts: soft fade + scale-up.
export const fadeScreenOptions = FADE;

// Live OS Reduce Motion flag (starts from Reanimated's synchronous value, then
// follows the AccessibilityInfo setting while the app runs).
export function useReduceMotionSetting() {
  const initial = useReducedMotion();
  const [on, setOn] = useState(!!initial);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((v) => alive && setOn(!!v))
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => setOn(!!v));
    return () => {
      alive = false;
      if (sub && sub.remove) sub.remove();
    };
  }, []);
  return on;
}

// All transition presets for navigators, Reduce-Motion aware:
//   const t = useTransitionOptions(theme);
//   <Stack.Navigator screenOptions={t.stack}> … options={t.sheet} … options={t.fade}
//   <Tab.Navigator screenOptions={{ ...t.tabs }}>
export function useTransitionOptions(theme) {
  const reduceMotion = useReduceMotionSetting();
  return useMemo(
    () => ({
      reduceMotion,
      stack: buildStackScreenOptions(theme, { reduceMotion }),
      sheet: reduceMotion ? REDUCED : SHEET,
      fade: reduceMotion ? REDUCED : FADE,
      // No tab cross-fade: bottom-tabs drives it with a native Animated value,
      // and a tab coming back from a detached/frozen state could keep opacity 0
      // (a blank screen until the user switched tabs again). Screens have their
      // own entrance animations, so tabs simply swap instantly.
      tabs: { animation: 'none' },
    }),
    [theme, reduceMotion],
  );
}

// Theme for <NavigationContainer theme={…}> so navigator backgrounds match.
export const buildNavigationTheme = (theme, isDark) => {
  const base = isDark ? DarkTheme : DefaultTheme;
  return {
    ...base,
    dark: !!isDark,
    colors: {
      ...base.colors,
      primary: theme.primary,
      background: theme.background,
      card: theme.surface,
      text: theme.text,
      border: theme.border,
      notification: theme.error,
    },
  };
};
