// Animated "done!" check for form success states (pet added, appointment
// booked, donation made). The green disc pops in, the tick springs in after
// it, a soft halo ripples out once and (by default) a SuccessBurst of paws and
// hearts goes off around it. Plays once per trigger; static with OS Reduce
// Motion. Transform + opacity only (UI thread).
//   <SuccessCheck />                               plays on mount
//   <SuccessCheck size={88} play={savedCount} />   replays when the number changes
//   <SuccessCheck burst={false} tone="sky" />
// tone: pastel name for the disc (default brand green).
import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, {
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { spring, timing } from './motion';
import { SuccessBurst } from './SuccessBurst';

export function SuccessCheck({ size = 72, play = true, burst = true, tone, style, accessibilityLabel = 'Success' }) {
  const { theme, motion } = useTheme();
  const reduceMotion = useReducedMotion();
  const disc = useSharedValue(reduceMotion ? 1 : 0);
  const tick = useSharedValue(reduceMotion ? 1 : 0);
  const halo = useSharedValue(0);
  const [burstKey, setBurstKey] = useState(0);

  useEffect(() => {
    if (play === false || play == null || play === 0) return;
    if (reduceMotion) {
      disc.value = 1;
      tick.value = 1;
      return;
    }
    disc.value = 0;
    tick.value = 0;
    halo.value = 0;
    disc.value = withSpring(1, spring(motion.springPop));
    tick.value = withDelay(140, withSpring(1, spring(motion.springPop)));
    halo.value = withDelay(120, withTiming(1, timing(520, Easing.out(Easing.quad))));
    if (burst) setBurstKey((k) => k + 1);
  }, [play, reduceMotion, burst, disc, tick, halo, motion.springPop]);

  const discStyle = useAnimatedStyle(() => ({
    opacity: interpolate(disc.value, [0, 0.4], [0, 1], Extrapolation.CLAMP),
    transform: [{ scale: interpolate(disc.value, [0, 1], [0.4, 1]) }],
  }));
  const tickStyle = useAnimatedStyle(() => ({
    opacity: interpolate(tick.value, [0, 0.5], [0, 1], Extrapolation.CLAMP),
    transform: [{ scale: tick.value }, { rotate: `${interpolate(tick.value, [0, 1], [-25, 0])}deg` }],
  }));
  const haloStyle = useAnimatedStyle(() => ({
    opacity: interpolate(halo.value, [0, 0.15, 1], [0, 0.35, 0]),
    transform: [{ scale: interpolate(halo.value, [0, 1], [1, 1.6]) }],
  }));

  const p = tone && theme.pastel[tone];
  const fill = p ? p.fg : theme.primary;
  const fg = p ? theme.surface : theme.onPrimary;

  return (
    <View
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
      style={[{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }, style]}
    >
      <Animated.View
        pointerEvents="none"
        style={[styles.abs, { width: size, height: size, borderRadius: size / 2, backgroundColor: fill }, haloStyle]}
      />
      <Animated.View
        style={[
          styles.disc,
          { width: size, height: size, borderRadius: size / 2, backgroundColor: fill },
          discStyle,
        ]}
      >
        <Animated.View style={tickStyle}>
          <Ionicons name="checkmark" size={Math.round(size * 0.56)} color={fg} />
        </Animated.View>
      </Animated.View>
      {burst ? <SuccessBurst play={burstKey} size={Math.round(size * 2.4)} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  abs: { position: 'absolute' },
  disc: { alignItems: 'center', justifyContent: 'center' },
});

export default SuccessCheck;
