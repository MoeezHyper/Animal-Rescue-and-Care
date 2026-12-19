// Animation helpers shared by every primitive. All animations run on the UI
// thread through Reanimated and respect the OS "Reduce Motion" setting
// (ReduceMotion.System): timing/spring jump straight to their end value and
// layout (entering/exiting) animations are skipped.
//
// Motion language (see UI_GUIDE.md "Motion"):
// - Structural UI (cards, lists, tabs, buttons, sheets, numbers) moves with
//   short ease-out timing curves: no spring wobble, no overshoot, no zoom-in.
// - Entrances (fade + 6 px rise) play only during a screen's first moments
//   (the "entrance window"), never again on tab switches, filters, refreshes
//   or list re-mounts.
// - Cute motion (popCute, mascots, success burst, pet avatar) is kept for the
//   moments that deserve it.
import React, { useContext, useEffect, useMemo, useState } from 'react';
import { Pressable } from 'react-native';
import { NavigationContext, NavigationRouteContext } from '@react-navigation/native';
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  FadeInUp,
  FadeInRight,
  FadeOut,
  Keyframe,
  LinearTransition,
  ReduceMotion,
  SlideInDown,
  SlideOutDown,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { MOTION } from './tokens';

export { ReduceMotion, useReducedMotion };

export const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const SYS = ReduceMotion.System;

// Easing curves (Easing.bezier returns a factory: fine for withTiming and for
// layout builders' .easing(), but NOT inside a Keyframe; Keyframes use plain
// Easing.out(Easing.cubic) / Easing.inOut(Easing.quad)).
export const EASE = {
  out: Easing.bezier(0.2, 0, 0, 1), // standard: state changes, pills, press release
  enter: Easing.bezier(0.05, 0.7, 0.1, 1), // decelerate: things arriving
  exit: Easing.bezier(0.3, 0, 0.8, 0.15), // accelerate: things leaving
  inOut: Easing.bezier(0.4, 0, 0.2, 1), // on-screen moves / resizes
};

// Ready-made animation configs (pass to withTiming / withSpring).
export const timing = (duration = MOTION.duration.base, easing = EASE.out) => ({
  duration,
  easing,
  reduceMotion: SYS,
});
export const spring = (preset = MOTION.spring) => ({ ...preset, reduceMotion: SYS });

// Press feedback for any pressable. Spread `handlers` on the Pressable and
// put `animatedStyle` in its style array. Quick ease into the pressed scale,
// smooth ease back to rest (never past it). The scale is clamped to
// MOTION.minPressScale. Options (both optional):
//   opacityTo        also dims to this opacity while pressed
//   disabledOpacity  resting opacity while `disabled` (only with opacityTo - an
//                    animated opacity overrides a static one in the style array)
//   const { animatedStyle, handlers } = usePressScale(0.97);
//   <AnimatedPressable {...handlers} onPress={…} style={[s, animatedStyle]} />
export function usePressScale(scaleTo = MOTION.pressScale, disabled = false, { opacityTo, disabledOpacity = 1 } = {}) {
  const pressed = useSharedValue(0);
  const dim = opacityTo != null;
  const base = disabled ? disabledOpacity : 1;
  const s = Math.max(Number(scaleTo) || MOTION.pressScale, MOTION.minPressScale);
  const animatedStyle = useAnimatedStyle(() => {
    const p = pressed.value;
    const style = { transform: [{ scale: 1 + (s - 1) * p }] };
    if (dim) style.opacity = base * (1 + (opacityTo - 1) * Math.min(1, Math.max(0, p)));
    return style;
  });
  const handlers = useMemo(
    () => ({
      onPressIn: () => {
        if (!disabled) pressed.value = withTiming(1, timing(MOTION.pressIn, EASE.out));
      },
      onPressOut: () => {
        pressed.value = withTiming(0, timing(MOTION.pressOut, EASE.out));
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

// ── Entrance window ────────────────────────────────────────────────────────
// Entrances play only within MOTION.entranceWindow ms of the FIRST entrance
// on a screen (keyed by the route's key: a newly pushed screen gets a new key
// and animates again; a tab root animates once per session). Later mounts -
// SegmentedTabs switches, filters, pull-to-refresh with new keys, FlatList
// windowing, pagination - appear instantly. The decision is fixed when the
// component mounts, so nothing ever animates late.
const firstEnter = new Map(); // route key -> time of the screen's first entrance
const MAX_TRACKED_ROUTES = 300;

export function useEntranceAllowed(enabled = true) {
  const route = useContext(NavigationRouteContext);
  const reduce = useReducedMotion();
  const [ok] = useState(() => {
    if (!enabled || reduce) return false;
    const key = route?.key;
    if (!key) return true; // outside a navigator screen: always allowed
    const now = Date.now();
    const t = firstEnter.get(key);
    if (t == null) {
      if (firstEnter.size >= MAX_TRACKED_ROUTES) firstEnter.delete(firstEnter.keys().next().value);
      firstEnter.set(key, now);
      return true;
    }
    return now - t < MOTION.entranceWindow;
  });
  return ok;
}

const d = MOTION.enterDistance;

// Layout-animation entering preset for item `index` (0-based): a 220 ms fade
// with a small 6 px rise (8 px slide for `right`). Items at or beyond
// MOTION.maxStagger get `undefined` (no animation), and the stagger part of
// the delay is capped at MOTION.maxStaggerDelay. `zoom` is a plain fade now
// (no zoom-in for structural UI). `spring` is accepted for compatibility and
// ignored (entrances never spring). Skipped entirely with Reduce Motion.
// Use as <Animated.View entering={enteringFor(i)} />. Wrap it with
// useEntranceAllowed() (FadeInView / AnimatedListItem / Card do) so it does
// not replay when items re-mount.
// eslint-disable-next-line no-unused-vars
export function enteringFor(index = 0, { from = 'down', delay = 0, spring: _spring } = {}) {
  const i = Number(index) || 0;
  if (i >= MOTION.maxStagger) return undefined;
  const wait = (Number(delay) || 0) + Math.min(Math.max(0, i) * MOTION.stagger, MOTION.maxStaggerDelay);
  let anim;
  if (from === 'up') {
    anim = FadeInUp.withInitialValues({ opacity: 0, transform: [{ translateY: -d }] });
  } else if (from === 'right') {
    anim = FadeInRight.withInitialValues({ opacity: 0, transform: [{ translateX: 8 }] });
  } else if (from === 'fade' || from === 'zoom') {
    anim = FadeIn;
  } else {
    anim = FadeInDown.withInitialValues({ opacity: 0, transform: [{ translateY: d }] });
  }
  return anim.duration(MOTION.duration.enter).easing(EASE.enter).delay(wait).reduceMotion(SYS);
}

// ── Presets (use these instead of inline builders) ─────────────────────────
// Fade + small rise: the default "something arrived".
export const enter = (delay = 0, distance = MOTION.enterDistance) =>
  FadeInDown.duration(MOTION.duration.enter)
    .easing(EASE.enter)
    .delay(delay)
    .withInitialValues({ opacity: 0, transform: [{ translateY: distance }] })
    .reduceMotion(SYS);

// Plain fade: content swaps, keyed numbers, photos, small icons.
export const fadeIn = (delay = 0, duration = MOTION.duration.base) =>
  FadeIn.duration(duration).easing(EASE.out).delay(delay).reduceMotion(SYS);

// Short fade-out for things that leave (toasts, error text, chips, rows).
export const exitFade = (duration = MOTION.duration.exit) =>
  FadeOut.duration(duration).easing(EASE.exit).reduceMotion(SYS);

// Layout moves (expand / collapse / remove): eased, never springy.
export const layoutMove = LinearTransition.duration(220).easing(EASE.inOut).reduceMotion(SYS);

// Bottom sheets (in-screen Modals): slide up / down, no overshoot.
export const sheetIn = () => SlideInDown.duration(260).easing(EASE.enter).reduceMotion(SYS);
export const sheetOut = () => SlideOutDown.duration(200).easing(EASE.exit).reduceMotion(SYS);

// CUTE ONLY: success icons, mascots, hero avatar, badge counts. A gentle pop
// (0.6 → 1.06 → 1, 280 ms). A factory because Keyframe#delay mutates the
// instance: never share one Keyframe across different delays.
export const popCute = (delay = 0) =>
  new Keyframe({
    0: { opacity: 0, transform: [{ scale: 0.6 }] },
    60: { opacity: 1, transform: [{ scale: 1.06 }], easing: Easing.out(Easing.cubic) },
    100: { opacity: 1, transform: [{ scale: 1 }], easing: Easing.inOut(Easing.quad) },
  })
    .duration(280)
    .delay(delay)
    .reduceMotion(SYS);

// Existing name, now the gentle pop.
export const popIn = popCute;

// Fades/slides its children in once, when it mounts (first moments of a
// screen only - see useEntranceAllowed).
//   <FadeInView>…</FadeInView>
//   <FadeInView from="up" delay={120}>…</FadeInView>
//   <FadeInView index={2}>…</FadeInView>   (staggered)
export function FadeInView({ children, index = 0, delay = 0, from = 'down', disabled = false, style, ...rest }) {
  const preset = disabled ? undefined : enteringFor(index, { from, delay });
  const allowed = useEntranceAllowed(!!preset);
  return (
    <Animated.View entering={allowed ? preset : undefined} style={style} {...rest}>
      {children}
    </Animated.View>
  );
}

// Wrapper for FlatList/map items: staggered entrance for the first
// MOTION.maxStagger items only (later items appear instantly, so scrolling a
// long list never waits on animations), and only during the screen's entrance
// window. Pass `animate={false}` to skip (e.g. after a refresh).
export function AnimatedListItem({ children, index = 0, animate = true, from = 'down', style, ...rest }) {
  const preset = animate ? enteringFor(index, { from }) : undefined;
  const allowed = useEntranceAllowed(!!preset);
  return (
    <Animated.View entering={allowed ? preset : undefined} style={style} {...rest}>
      {children}
    </Animated.View>
  );
}
