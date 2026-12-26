// Shimmer placeholders shown while content loads (prefer these over spinners
// for lists and cards).
//   <Skeleton width="60%" height={16} />
//   <SkeletonCircle size={48} />
//   <SkeletonText lines={3} />
//   <SkeletonCard />            avatar + two lines, card-shaped
//   <SkeletonList count={4} />  a stack of SkeletonCards
//
// Performance: every Skeleton on screen shares ONE looping clock (a module
// level shared value), so 16 placeholders cost one animation, not 16, and the
// shine sweeps in sync. The clock runs only while at least one skeleton is on
// a focused screen, and with OS Reduce Motion the blocks are static (no shine).
import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, {
  Easing,
  cancelAnimation,
  makeMutable,
  useAnimatedStyle,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { useLoopActive } from './motion';
import { hexToRgba } from './tokens';

const shimmer = makeMutable(0);
let shimmerUsers = 0;

function useSharedShimmer(active) {
  useEffect(() => {
    if (!active) return undefined;
    shimmerUsers += 1;
    if (shimmerUsers === 1) {
      shimmer.value = 0;
      shimmer.value = withRepeat(withTiming(1, { duration: 1400, easing: Easing.inOut(Easing.quad) }), -1, false);
    }
    return () => {
      shimmerUsers -= 1;
      if (shimmerUsers === 0) cancelAnimation(shimmer);
    };
  }, [active]);
}

export function Skeleton({ width = '100%', height = 14, radius: r, style }) {
  const { theme, radius } = useTheme();
  const active = useLoopActive();
  const [w, setW] = useState(0);
  useSharedShimmer(active);
  const edge = hexToRgba(theme.skeletonHighlight, 0);

  const shine = useAnimatedStyle(() => ({
    transform: [{ translateX: -w + shimmer.value * w * 2 }],
  }));

  return (
    <View
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        { width, height, borderRadius: r ?? radius.sm, backgroundColor: theme.skeleton, overflow: 'hidden' },
        style,
      ]}
    >
      {active && w > 0 ? (
        <Animated.View style={[StyleSheet.absoluteFill, { width: w }, shine]}>
          <LinearGradient
            // Fade to the same colour at 0 alpha: on iOS 'transparent' is black and leaves dark smears.
            colors={[edge, theme.skeletonHighlight, edge]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      ) : null}
    </View>
  );
}

export const SkeletonCircle = ({ size = 44, style }) => (
  <Skeleton width={size} height={size} radius={size / 2} style={style} />
);

export const SkeletonText = ({ lines = 3, lineHeight = 12, gap = 8, style }) => (
  <View style={[{ gap }, style]}>
    {Array.from({ length: lines }).map((_, i) => (
      // eslint-disable-next-line react/no-array-index-key
      <Skeleton key={i} height={lineHeight} width={i === lines - 1 && lines > 1 ? '60%' : '100%'} />
    ))}
  </View>
);

export function SkeletonCard({ style }) {
  const { theme, radius } = useTheme();
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.card, borderColor: theme.border, borderRadius: radius.lg },
        style,
      ]}
    >
      <SkeletonCircle size={46} />
      <View style={{ flex: 1, gap: 8 }}>
        <Skeleton width="55%" height={14} />
        <Skeleton width="85%" height={11} />
        <Skeleton width="35%" height={11} />
      </View>
    </View>
  );
}

export const SkeletonList = ({ count = 3, style }) => (
  <View style={style} accessibilityLabel="Loading" accessibilityRole="progressbar">
    {Array.from({ length: count }).map((_, i) => (
      // eslint-disable-next-line react/no-array-index-key
      <SkeletonCard key={i} />
    ))}
  </View>
);

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, marginVertical: 6, borderWidth: 1 },
});

export default Skeleton;
