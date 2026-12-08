// Shimmer placeholders shown while content loads (prefer these over spinners
// for lists and cards).
//   <Skeleton width="60%" height={16} />
//   <SkeletonCircle size={48} />
//   <SkeletonText lines={3} />
//   <SkeletonCard />            avatar + two lines, card-shaped
//   <SkeletonList count={4} />  a stack of SkeletonCards
import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';

export function Skeleton({ width = '100%', height = 14, radius: r, style }) {
  const { theme, radius } = useTheme();
  const [w, setW] = useState(0);
  const x = useSharedValue(0);

  useEffect(() => {
    x.value = withRepeat(withTiming(1, { duration: 1250, easing: Easing.inOut(Easing.quad) }), -1, false);
    return () => cancelAnimation(x);
  }, [x]);

  const shine = useAnimatedStyle(() => ({
    transform: [{ translateX: -w + x.value * w * 2 }],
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
      {w > 0 ? (
        <Animated.View style={[StyleSheet.absoluteFill, { width: w }, shine]}>
          <LinearGradient
            colors={['transparent', theme.skeletonHighlight, 'transparent']}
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
