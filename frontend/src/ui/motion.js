// Animation helpers shared by every primitive. All animations run on the UI
// thread through Reanimated and respect the OS "Reduce Motion" setting
// (ReduceMotion.System): timing/spring jump straight to their end value and
// layout (entering/exiting) animations are skipped.
import React, { useContext, useEffect, useMemo, useState } from 'react';
import { Pressable } from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  FadeInUp,
  FadeInRight,
  FadeOut,
  ReduceMotion,
  ZoomIn,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { MOTION } from './tokens';

export { ReduceMotion, useReducedMotion };

export const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const SYS = ReduceMotion.System;

// Ready-made animation configs (pass to withTiming / withSpring).
export const timing = (duration = MOTION.duration.base, easing = Easing.out(Easing.cubic)) => ({
  duration,
  easing,
  reduceMotion: SYS,
});
export const spring = (preset = MOTION.spring) => ({ ...preset, reduceMotion: SYS });

// Press-scale spring for any pressable. Spread `handlers` on the Pressable and
// put `animatedStyle` in its style array. Quick ease into the pressed scale,
// lightly damped spring back. Options (both optional):
//   opacityTo        also dims to this opacity while pressed
//   disabledOpacity  resting opacity while `disabled` (only with opacityTo — an
//                    animated opacity overrides a static one in the style array)
//   const { animatedStyle, handlers } = usePressScale(0.97);
//   <AnimatedPressable {...handlers} onPress={…} style={[s, animatedStyle]} />
export function usePressScale(scaleTo = MOTION.pressScale, disabled = false, { opacityTo, disabledOpacity = 1 } = {}) {
  const pressed = useSharedValue(0);
  const dim = opacityTo != null;
  const base = disabled ? disabledOpacity : 1;
  const animatedStyle = useAnimatedStyle(() => {
    const p = pressed.value;
    const style = { transform: [{ scale: 1 + (scaleTo - 1) * p }] };
    if (dim) style.opacity = base * (1 + (opacityTo - 1) * Math.min(1, Math.max(0, p)));
    return style;
  });
  const handlers = useMemo(
    () => ({
      onPressIn: () => {
        if (!disabled) pressed.value = withTiming(1, timing(MOTION.pressIn, Easing.out(Easing.quad)));
      },
      onPressOut: () => {
        pressed.value = withSpring(0, spring(MOTION.springRelease));
      },
    }),
    [disabled, pressed],
  );
  return { animatedStyle, handlers };
}

// True while the screen that renders the caller is focused (always true outside
// a navigator) AND the OS Reduce Motion setting is off. Infinite loops
// (loaders, skeleton shimmer) run only while this is true, so they stop on
// screens hidden under another stack screen or in an inactive tab.
export function useLoopActive() {
  const reduceMotion = useReducedMotion();
  const navigation = useContext(NavigationContext);
  const [focused, setFocused] = useState(() => (navigation?.isFocused ? navigation.isFocused() : true));

  useEffect(() => {
    if (!navigation?.addListener) return undefined;
    setFocused(navigation.isFocused ? navigation.isFocused() : true);
    const offFocus = navigation.addListener('focus', () => setFocused(true));
    const offBlur = navigation.addListener('blur', () => setFocused(false));
    return () => {
      offFocus();
      offBlur();
    };
  }, [navigation]);

  return !reduceMotion && focused;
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
// cheap, and the stagger part of the delay is capped at MOTION.maxStaggerDelay.
// `spring: true` (default) = a short, well-damped spring (no wobble);
// `spring: false` = a 300 ms ease-out. Skipped entirely with Reduce Motion.
// Use as <Animated.View entering={enteringFor(i)} />.
export function enteringFor(index = 0, { from = 'down', delay = 0, spring: springy = true } = {}) {
  const i = Number(index) || 0;
  if (i >= MOTION.maxStagger) return undefined;
  const Builder = BUILDERS[from] || FadeInDown;
  const anim = Builder.delay(delay + Math.min(i * MOTION.stagger, MOTION.maxStaggerDelay)).reduceMotion(SYS);
  if (springy && from !== 'fade') return anim.springify().damping(20).stiffness(220).mass(0.8);
  return anim.duration(MOTION.duration.enter).easing(Easing.out(Easing.cubic));
}

// Small springy "pop" for badges, check marks and icons appearing.
export const popIn = (delay = 0) =>
  ZoomIn.springify()
    .damping(MOTION.springPop.damping)
    .stiffness(MOTION.springPop.stiffness)
    .mass(MOTION.springPop.mass)
    .delay(delay)
    .reduceMotion(SYS);

// Short fade-out preset for things that leave (toasts, error text, chips).
export const exitFade = (duration = MOTION.duration.exit) => FadeOut.duration(duration).reduceMotion(SYS);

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
// MOTION.maxStagger items only (later items appear instantly, so scrolling a
// long list never waits on animations). Pass `animate={false}` to skip (e.g.
// after a refresh).
export function AnimatedListItem({ children, index = 0, animate = true, from = 'down', style, ...rest }) {
  return (
    <Animated.View entering={animate ? enteringFor(index, { from }) : undefined} style={style} {...rest}>
      {children}
    </Animated.View>
  );
}
