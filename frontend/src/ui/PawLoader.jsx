// Loading indicators (the only components allowed to loop forever).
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

const STEPS = 4;
const SIZES = { sm: 14, md: 20, lg: 28 };

function useLoop(duration) {
  const p = useSharedValue(0);
  useEffect(() => {
    p.value = withRepeat(withTiming(1, { duration, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(p);
  }, [p, duration]);
  return p;
}

function TrailPaw({ progress, index, size, color }) {
  const style = useAnimatedStyle(() => {
    const t = progress.value * (STEPS + 1.5) - index;
    const opacity = interpolate(t, [-0.2, 0, 0.6, 2.2, 3], [0.15, 0.25, 1, 1, 0.15], Extrapolation.CLAMP);
    const lift = interpolate(t, [0, 0.35, 0.7], [0, -size * 0.35, 0], Extrapolation.CLAMP);
    const scale = interpolate(t, [0, 0.35, 0.7], [0.7, 1.12, 1], Extrapolation.CLAMP);
    return { opacity, transform: [{ translateY: lift + (index % 2 ? size * 0.3 : -size * 0.1) }, { rotate: index % 2 ? '14deg' : '-14deg' }, { scale }] };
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
  const progress = useLoop(1700);
  return (
    <View style={[styles.wrap, style]} accessibilityRole="progressbar" accessibilityLabel={label || 'Loading'}>
      <View style={[styles.row, { height: px * 2 }]}>
        {Array.from({ length: STEPS }).map((_, i) => (
          // eslint-disable-next-line react/no-array-index-key
          <TrailPaw key={i} progress={progress} index={i} size={px} color={color || theme.primary} />
        ))}
      </View>
      {label ? <Text style={[type.small, { color: theme.textSecondary, marginTop: 8 }]}>{label}</Text> : null}
    </View>
  );
}

export function PawSpinner({ size = 16, color = '#FFFFFF', style }) {
  const progress = useLoop(1100);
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
      <Text style={[type.bodyStrong, { color: theme.textSecondary, marginTop: 6 }]}>{message || fallback}</Text>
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
