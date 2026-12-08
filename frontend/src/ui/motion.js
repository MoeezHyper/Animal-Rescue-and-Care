// Animation helpers shared by every primitive. All animations run on the UI
// thread through Reanimated.
import React from 'react';
import { Pressable } from 'react-native';
import Animated, {
  FadeIn,
  FadeInDown,
  FadeInUp,
  FadeInRight,
  ZoomIn,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { MOTION } from './tokens';

export const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

// Press-scale spring for any pressable. Spread `handlers` on the Pressable and
// put `animatedStyle` in its style array.
export function usePressScale(scaleTo = MOTION.pressScale, disabled = false) {
  const scale = useSharedValue(1);
  const animatedStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  const handlers = {
    onPressIn: () => {
      if (!disabled) scale.value = withSpring(scaleTo, MOTION.spring);
    },
    onPressOut: () => {
      scale.value = withSpring(1, MOTION.springBouncy);
    },
  };
  return { animatedStyle, handlers };
}

const BUILDERS = {
  down: FadeInDown,
  up: FadeInUp,
  right: FadeInRight,
  fade: FadeIn,
  zoom: ZoomIn,
};

// Layout-animation entering preset for item `index` (0-based). Items at or
// beyond MOTION.maxStagger get `undefined` (no animation) so long lists stay
// cheap. Use as <Animated.View entering={enteringFor(i)} />.
export function enteringFor(index = 0, { from = 'down', delay = 0, spring = true } = {}) {
  const i = Number(index) || 0;
  if (i >= MOTION.maxStagger) return undefined;
  const Builder = BUILDERS[from] || FadeInDown;
  const anim = Builder.delay(delay + i * MOTION.stagger);
  if (spring && from !== 'fade') return anim.springify().damping(18).stiffness(160);
  return anim.duration(MOTION.duration.slow);
}

// Fades/slides its children in once, when it mounts.
//   <FadeInView>…</FadeInView>
//   <FadeInView from="up" delay={120}>…</FadeInView>
//   <FadeInView index={2}>…</FadeInView>   (staggered)
export function FadeInView({ children, index = 0, delay = 0, from = 'down', disabled = false, style, ...rest }) {
  return (
    <Animated.View
      entering={disabled ? undefined : enteringFor(index, { from, delay })}
      style={style}
      {...rest}
    >
      {children}
    </Animated.View>
  );
}

// Wrapper for FlatList/map items: staggered entrance for the first
// MOTION.maxStagger items only. Pass `animate={false}` to skip (e.g. after
// a refresh).
export function AnimatedListItem({ children, index = 0, animate = true, from = 'down', style, ...rest }) {
  return (
    <Animated.View entering={animate ? enteringFor(index, { from }) : undefined} style={style} {...rest}>
      {children}
    </Animated.View>
  );
}
