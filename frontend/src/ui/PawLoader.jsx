// Loading indicators (the only components allowed to loop forever).
// Loops run on the UI thread, stop on unmount, pause while their screen is not
// focused, and are replaced by a static frame with OS Reduce Motion.
//   <PawLoader />                         walking paw prints (section / list loading)
//   <PawLoader size="sm" label="Fetching pets…" />
//   <PawSpinner size={16} color="#fff" />  tiny spinning paw (buttons)
//   <FullScreenLoader message="Waking up the pups…" />
import React, { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  Extrapolation,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useThemeSafe } from '../context/ThemeContext';
import { PawIcon, PawPattern } from './Paw';
import { useLoopActive } from './motion';

const STEPS = 4;
const SIZES = { sm: 14, md: 20, lg: 28 };

// Shared value looping 0 → 1 while `active`; parked at `rest` otherwise.
function useLoop(duration, active, rest = 0) {
  const p = useSharedValue(active ? 0 : rest);
  useEffect(() => {
    if (!active) {
      cancelAnimation(p);
      p.value = rest;
      return undefined;
    }
    p.value = 0;
    p.value = withRepeat(withTiming(1, { duration, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(p);
  }, [p, duration, active, rest]);
  return p;
}

function TrailPaw({ progress, index, size, color, still }) {
  const style = useAnimatedStyle(() => {
    const offsetY = index % 2 ? size * 0.3 : -size * 0.1;
    const rotate = index % 2 ? '14deg' : '-14deg';
    // static frame (reduce motion / unfocused): a fading trail of resting paws
    if (still) return { opacity: 0.4 + (0.6 * index) / (STEPS - 1), transform: [{ translateY: offsetY }, { rotate }, { scale: 1 }] };
    const t = progress.value * (STEPS + 1.5) - index;
    const opacity = interpolate(t, [-0.2, 0, 0.6, 2.2, 3], [0.15, 0.25, 1, 1, 0.15], Extrapolation.CLAMP);
    const lift = interpolate(t, [0, 0.35, 0.7], [0, -size * 0.35, 0], Extrapolation.CLAMP);
    const scale = interpolate(t, [0, 0.35, 0.7], [0.7, 1.12, 1], Extrapolation.CLAMP);
    return { opacity, transform: [{ translateY: lift + offsetY }, { rotate }, { scale }] };
  });
  return (
    <Animated.View style={[{ marginHorizontal: size * 0.12 }, style]}>
      <PawIcon size={size} color={color} />
    </Animated.View>
  );
}

export function PawLoader({ size = 'md', color, label, style }) {
  const { theme, type } = useThemeSafe();
  const px = typeof size === 'number' ? size : SIZES[size] || SIZES.md;
  const active = useLoopActive();
  const progress = useLoop(1700, active);
  return (
    <View style={[styles.wrap, style]} accessibilityRole="progressbar" accessibilityLabel={label || 'Loading'}>
      <View style={[styles.row, { height: px * 2 }]}>
        {Array.from({ length: STEPS }).map((_, i) => (
          // eslint-disable-next-line react/no-array-index-key
          <TrailPaw key={i} progress={progress} index={i} size={px} color={color || theme.primary} still={!active} />
        ))}
      </View>
      {label ? <Text style={[type.small, { color: theme.textSecondary, marginTop: 8 }]}>{label}{' '}</Text> : null}
    </View>
  );
}

export function PawSpinner({ size = 16, color = '#FFFFFF', style }) {
  const progress = useLoop(1100, useLoopActive());
  const s = useAnimatedStyle(() => ({
    transform: [
      { rotate: `${progress.value * 360}deg` },
      { scale: interpolate(progress.value, [0, 0.5, 1], [1, 0.82, 1]) },
    ],
  }));
  return (
    <Animated.View style={[s, style]} accessibilityRole="progressbar" accessibilityLabel="Loading">
      <PawIcon size={size} color={color} />
    </Animated.View>
  );
}

const MESSAGES = ['Fetching treats…', 'Waking up the pups…', 'Fluffing the cushions…', 'Counting whiskers…'];

export function FullScreenLoader({ message, pattern = true, style }) {
  const { theme, type } = useThemeSafe();
  // Stable per mount so it does not flicker on re-render.
  const [fallback] = React.useState(() => MESSAGES[Math.floor(Math.random() * MESSAGES.length)]);
  return (
    <View style={[styles.full, { backgroundColor: theme.background }, style]}>
      {pattern ? <PawPattern color={theme.pattern} opacity={0.06} /> : null}
      <View style={[styles.bubble, { backgroundColor: theme.primaryLight }]}>
        <PawIcon size={44} color={theme.primary} heart />
      </View>
      <PawLoader size="sm" style={{ marginTop: 18 }} />
      <Text style={[type.bodyStrong, { color: theme.textSecondary, marginTop: 6 }]}>{message || fallback}{' '}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', paddingVertical: 8 },
  row: { flexDirection: 'row', alignItems: 'center' },
  full: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  bubble: { width: 92, height: 92, borderRadius: 46, alignItems: 'center', justifyContent: 'center' },
});

export default PawLoader;
