// Tab "hello" animation: every time the user switches to a tab, the page that
// opens plays one short, one-shot signature move on its header bubble / hero
// mascot (about 1 s, never loops).
//
//   const pulse = useTabFocusPulse();
//   <FocusBurst kind="adopt" pulse={pulse}><View style={bubble}>…</View></FocusBurst>
//   <TabFocusBurst kind="profile"><Avatar … /></TabFocusBurst>   (same, hook included)
//
// ScreenHeader (`celebrate="report"`) and DashboardHero (`celebrate="home"`)
// already wire this up; use it directly only for other hero elements.
//
// kind: home | report | adopt | donate | appointments | profile
//   home          happy bounce + ring of sparkles
//   report        megaphone punch + shake, sound waves radiating
//   adopt         double heartbeat, little hearts floating up
//   donate        gift jiggle + lid pop, confetti burst
//   appointments  calendar page flip, twinkling sparkles
//   profile       friendly wave, sparkle ring
// color: draw every particle in this one colour (e.g. on a green banner).
//
// Particles are absolutely positioned, ignore touches and never change
// layout. With OS Reduce Motion only the child is rendered.
import React, { useContext, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { NavigationContext } from '@react-navigation/native';
import Animated, {
  Easing,
  Extrapolation,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';

const DURATION = 1000;
const START_DELAY = 60;

// Finds the navigation object whose own state is the tab navigator (the
// screen itself when it is a tab, otherwise the nearest tab-level parent).
function findTabNavigation(navigation) {
  let n = navigation;
  for (let i = 0; n && i < 6; i += 1) {
    const state = n.getState ? n.getState() : null;
    if (state && state.type === 'tab') return n;
    n = n.getParent ? n.getParent() : null;
  }
  return null;
}

// A number that goes up on first mount and every time the user switches to
// this screen's tab while this screen is the visible one in its stack.
// Coming back from a pushed detail screen in the same stack does not count.
// Outside a navigator (or outside a tab) it only counts the first mount.
export function useTabFocusPulse() {
  const navigation = useContext(NavigationContext);
  const [pulse, setPulse] = useState(1);

  useEffect(() => {
    if (!navigation || !navigation.getState) return undefined;
    let tabNav = null;
    try {
      tabNav = findTabNavigation(navigation);
    } catch {
      tabNav = null;
    }
    if (!tabNav || !tabNav.addListener) return undefined;
    // Only a real "came back to this tab" counts: the tab must have been
    // blurred since the last pulse. Mounting while the tab is already open
    // (lazy first open) is covered by the initial pulse, however late the
    // tab's own first focus event arrives.
    let away = false;
    try {
      away = typeof tabNav.isFocused === 'function' ? !tabNav.isFocused() : false;
    } catch {
      away = false;
    }
    const offBlur = tabNav.addListener('blur', () => {
      away = true;
    });
    const offFocus = tabNav.addListener('focus', () => {
      if (!away) return;
      away = false;
      if (navigation.isFocused && !navigation.isFocused()) return;
      setPulse((n) => n + 1);
    });
    return () => {
      if (typeof offBlur === 'function') offBlur();
      if (typeof offFocus === 'function') offFocus();
    };
  }, [navigation]);

  return pulse;
}

const KIND_INDEX = { home: 0, report: 1, adopt: 2, donate: 3, appointments: 4, profile: 5 };

// Body keyframes per kind (progress 0..1 -> value). Module constants, so the
// worklet below only reads values that never change.
const BODY = [
  // home: crouch, happy jump, small second hop
  {
    at: [0, 0.08, 0.2, 0.32, 0.44, 0.56, 1],
    ty: [0, 2, -10, 0, -4, 0, 0],
    sc: [1, 0.93, 1.1, 0.97, 1.04, 1, 1],
    rot: [0, 0, -5, 0, 3, 0, 0],
  },
  // report: wind-up, punch out, shake
  {
    at: [0, 0.1, 0.22, 0.3, 0.38, 0.46, 0.54, 0.62, 1],
    ty: [0, 0, 0, 0, 0, 0, 0, 0, 0],
    sc: [1, 0.9, 1.16, 1.1, 1.06, 1.03, 1.01, 1, 1],
    rot: [0, 0, -10, 9, -7, 5, -3, 0, 0],
  },
  // adopt: lub-dub heartbeat
  {
    at: [0, 0.1, 0.2, 0.3, 0.44, 1],
    ty: [0, 0, 0, 0, 0, 0],
    sc: [1, 1.17, 0.97, 1.12, 1, 1],
    rot: [0, 0, 0, 0, 0, 0],
  },
  // donate: jiggle, then the lid pops
  {
    at: [0, 0.07, 0.14, 0.21, 0.28, 0.35, 0.45, 0.56, 0.66, 1],
    ty: [0, 0, 0, 0, 0, 0, -9, 0, 0, 0],
    sc: [1, 1, 1, 1, 1, 0.94, 1.1, 0.96, 1, 1],
    rot: [0, -9, 9, -7, 7, 0, 0, 0, 0, 0],
  },
  // appointments: a little lift around the page flip (rotateX below)
  {
    at: [0, 0.2, 0.45, 0.55, 0.68, 1],
    ty: [0, -3, 0, -2, 0, 0],
    sc: [1, 1.06, 1, 1.06, 1, 1],
    rot: [0, 0, 0, 0, 0, 0],
  },
  // profile: hop and wave
  {
    at: [0, 0.1, 0.22, 0.34, 0.46, 0.58, 0.7, 1],
    ty: [0, -6, 0, -2, 0, 0, 0, 0],
    sc: [1, 1.06, 1, 1.02, 1, 1, 1, 1],
    rot: [0, -10, 9, -7, 5, -2, 0, 0],
  },
];

// Local 0..1 progress of a particle that starts at `start` and lasts `len`.
function local(p, start, len) {
  'worklet';
  return Math.min(1, Math.max(0, (p - start) / len));
}

function easeOut(t) {
  'worklet';
  return 1 - (1 - t) * (1 - t) * (1 - t);
}

function easeInOut(t) {
  'worklet';
  return t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2;
}

const FADE_IN_OUT = [0, 0.15, 0.7, 1];
const FADE_VALUES = [0, 1, 1, 0];

function Sparkle({ size, color }) {
  return <Ionicons name="sparkles" size={size} color={color} />;
}

// Ring of sparkles / dots that pops outward (home, profile).
function RingParticle({ progress, index, count, size, color, start, len, spinRing, dot }) {
  const angle = (index / count) * Math.PI * 2 - Math.PI / 2;
  const r0 = size * 0.4;
  const r1 = size * 0.5 + 12;
  const style = useAnimatedStyle(() => {
    const t = local(progress.value, start, len);
    const e = easeOut(t);
    const a = angle + (spinRing ? e * 0.6 : 0);
    const r = r0 + (r1 - r0) * e;
    return {
      opacity: interpolate(t, FADE_IN_OUT, FADE_VALUES, Extrapolation.CLAMP),
      transform: [
        { translateX: Math.cos(a) * r },
        { translateY: Math.sin(a) * r },
        { scale: interpolate(t, [0, 0.35, 1], [0, 1, 0.3], Extrapolation.CLAMP) },
        { rotate: `${t * 90}deg` },
      ],
    };
  });
  const glyph = Math.max(9, Math.min(15, size * 0.2));
  return (
    <Animated.View style={[styles.particle, style]}>
      {dot ? (
        <View style={{ width: glyph * 0.55, height: glyph * 0.55, borderRadius: glyph, backgroundColor: color }} />
      ) : (
        <Sparkle size={glyph} color={color} />
      )}
    </Animated.View>
  );
}

// Sound-wave arc radiating to the right of the megaphone (report).
function WaveParticle({ progress, index, size, color }) {
  const start = 0.18 + index * 0.1;
  const d = size * 0.8;
  const style = useAnimatedStyle(() => {
    const t = local(progress.value, start, 0.5);
    const e = easeOut(t);
    return {
      opacity: interpolate(t, [0, 0.15, 1], [0, 0.95, 0], Extrapolation.CLAMP),
      transform: [{ translateX: size * 0.22 + size * 0.28 * e }, { scale: 0.5 + 0.75 * e }],
    };
  });
  return (
    <Animated.View
      style={[
        styles.particle,
        {
          width: d,
          height: d,
          borderRadius: d / 2,
          borderWidth: 2.5,
          borderColor: 'transparent',
          borderRightColor: color,
        },
        style,
      ]}
    />
  );
}

const HEART_X = [-0.32, 0.3, -0.05, 0.42, -0.4];
const HEART_START = [0.05, 0.12, 0.2, 0.28, 0.34];

// Little heart floating up with a sway (adopt).
function HeartParticle({ progress, index, size, color }) {
  const x0 = HEART_X[index % HEART_X.length] * size;
  const start = HEART_START[index % HEART_START.length];
  const rise = size * (0.7 + 0.1 * (index % 3));
  const style = useAnimatedStyle(() => {
    const t = local(progress.value, start, 0.6);
    const e = easeOut(t);
    return {
      opacity: interpolate(t, FADE_IN_OUT, FADE_VALUES, Extrapolation.CLAMP),
      transform: [
        { translateX: x0 + Math.sin(t * Math.PI * 2) * 4 },
        { translateY: -size * 0.15 - rise * e },
        { scale: interpolate(t, [0, 0.2, 1], [0.3, 1, 0.8], Extrapolation.CLAMP) },
      ],
    };
  });
  const glyph = Math.max(9, Math.min(17, size * 0.26));
  return (
    <Animated.View style={[styles.particle, style]}>
      <Ionicons name="heart" size={glyph} color={color} />
    </Animated.View>
  );
}

// Confetti bit thrown up out of the gift (donate).
function ConfettiParticle({ progress, index, count, size, color }) {
  const spread = (index / (count - 1)) * 150 + ((index * 37) % 11) - 5;
  const angle = ((-165 + spread) * Math.PI) / 180;
  const speed = size * (0.65 + 0.15 * (index % 3));
  const gravity = size * 0.75;
  const spin = (index % 2 ? 1 : -1) * 360;
  const style = useAnimatedStyle(() => {
    const t = local(progress.value, 0.4, 0.55);
    const e = easeOut(t);
    return {
      opacity: interpolate(t, [0, 0.1, 0.75, 1], FADE_VALUES, Extrapolation.CLAMP),
      transform: [
        { translateX: Math.cos(angle) * speed * e },
        { translateY: -size * 0.22 + Math.sin(angle) * speed * e + gravity * t * t },
        { rotate: `${spin * t}deg` },
      ],
    };
  });
  return <Animated.View style={[styles.particle, styles.confetti, { backgroundColor: color }, style]} />;
}

const TWINKLE_POS = [
  [-0.6, -0.5],
  [0.62, -0.45],
  [0.64, 0.42],
  [-0.6, 0.46],
  [0.05, -0.7],
];

// Sparkle twinkling at a corner after the flip (appointments).
function TwinkleParticle({ progress, index, size, color }) {
  const [px, py] = TWINKLE_POS[index % TWINKLE_POS.length];
  const start = 0.38 + index * 0.06;
  const style = useAnimatedStyle(() => {
    const t = local(progress.value, start, 0.4);
    return {
      opacity: interpolate(t, [0, 0.2, 0.8, 1], FADE_VALUES, Extrapolation.CLAMP),
      transform: [
        { translateX: px * size },
        { translateY: py * size },
        { scale: interpolate(t, [0, 0.4, 1], [0, 1.1, 0], Extrapolation.CLAMP) },
        { rotate: `${t * 120}deg` },
      ],
    };
  });
  const glyph = Math.max(9, Math.min(15, size * 0.24));
  return (
    <Animated.View style={[styles.particle, style]}>
      <Sparkle size={glyph} color={color} />
    </Animated.View>
  );
}

function Particles({ kind, progress, size, palette }) {
  const pick = (i) => palette[i % palette.length];
  switch (kind) {
    case 'home':
      return Array.from({ length: 8 }, (_, i) => (
        <RingParticle key={i} progress={progress} index={i} count={8} size={size} color={pick(i)} start={0.14} len={0.6} />
      ));
    case 'profile':
      return Array.from({ length: 10 }, (_, i) => (
        <RingParticle key={i} progress={progress} index={i} count={10} size={size} color={pick(i)} start={0.06} len={0.75} spinRing dot={i % 2 === 1} />
      ));
    case 'report':
      return Array.from({ length: 3 }, (_, i) => <WaveParticle key={i} progress={progress} index={i} size={size} color={pick(i)} />);
    case 'adopt':
      return Array.from({ length: 5 }, (_, i) => <HeartParticle key={i} progress={progress} index={i} size={size} color={pick(i)} />);
    case 'donate':
      return Array.from({ length: 12 }, (_, i) => (
        <ConfettiParticle key={i} progress={progress} index={i} count={12} size={size} color={pick(i)} />
      ));
    case 'appointments':
      return Array.from({ length: 5 }, (_, i) => <TwinkleParticle key={i} progress={progress} index={i} size={size} color={pick(i)} />);
    default:
      return null;
  }
}

function paletteFor(kind, theme, color) {
  if (color) return [color];
  const p = theme.pastel;
  switch (kind) {
    case 'report':
      return [p.rose.fg, p.peach.fg, p.rose.fg];
    case 'adopt':
      return [p.rose.fg, p.peach.fg, p.rose.fg, p.lavender.fg, p.rose.fg];
    case 'appointments':
      return [p.butter.fg, p.sky.fg, theme.primary, p.lavender.fg, p.sky.fg];
    default:
      return [theme.primary, p.rose.fg, p.butter.fg, p.sky.fg, p.lavender.fg, p.peach.fg];
  }
}

export function FocusBurst({ kind = 'home', pulse, color, style, children }) {
  const { theme } = useTheme();
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(0);
  const kindSV = useSharedValue(KIND_INDEX[kind] ?? 0);
  const [size, setSize] = useState(0);
  // 0 = idle, otherwise the id of the current run (remounts the particles).
  const [run, setRun] = useState(0);

  useEffect(() => {
    kindSV.value = KIND_INDEX[kind] ?? 0;
  }, [kind, kindSV]);

  // Stop a running move if the screen goes away mid-animation.
  useEffect(() => () => cancelAnimation(progress), [progress]);

  // 1) A new pulse mounts the particles…
  useEffect(() => {
    if (!pulse || reduceMotion) return;
    setRun((n) => n + 1);
  }, [pulse, reduceMotion]);

  // 2) …and the animation starts once they are on screen.
  useEffect(() => {
    if (!run) return undefined;
    cancelAnimation(progress);
    progress.value = 0;
    progress.value = withDelay(START_DELAY, withTiming(1, { duration: DURATION, easing: Easing.linear }));
    const t = setTimeout(() => setRun(0), START_DELAY + DURATION + 100);
    return () => clearTimeout(t);
  }, [run, progress]);

  const bodyStyle = useAnimatedStyle(() => {
    const k = kindSV.value;
    const b = BODY[k] || BODY[0];
    const p = progress.value;
    const flip = k === 4 ? 360 * easeInOut(local(p, 0, 0.45)) : 0;
    return {
      transform: [
        { perspective: 600 },
        { translateY: interpolate(p, b.at, b.ty, Extrapolation.CLAMP) },
        { scale: interpolate(p, b.at, b.sc, Extrapolation.CLAMP) },
        { rotate: `${interpolate(p, b.at, b.rot, Extrapolation.CLAMP)}deg` },
        { rotateX: `${flip}deg` },
      ],
    };
  });

  if (reduceMotion) return <View style={style}>{children}</View>;

  const measured = size || 44;
  return (
    <View
      style={[styles.wrap, style]}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        const s = Math.round(Math.min(width, height));
        if (s && s !== size) setSize(s);
      }}
    >
      <Animated.View style={[kind === 'profile' ? styles.waveOrigin : null, bodyStyle]}>{children}</Animated.View>
      {run ? (
        // collapsable={false}: keep the overlay a real native view so it draws
        // above the child (Fabric flattens layout-only views).
        <View key={run} pointerEvents="none" collapsable={false} style={styles.overlay}>
          <Particles kind={kind} progress={progress} size={measured} palette={paletteFor(kind, theme, color)} />
        </View>
      ) : null}
    </View>
  );
}

// FocusBurst that runs its own useTabFocusPulse(), so a component can opt in
// with a prop without calling the hook conditionally.
//   <TabFocusBurst kind="profile"><Avatar … /></TabFocusBurst>
export function TabFocusBurst(props) {
  const pulse = useTabFocusPulse();
  return <FocusBurst {...props} pulse={pulse} />;
}

const styles = StyleSheet.create({
  wrap: { overflow: 'visible' },
  overlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', overflow: 'visible', zIndex: 5, elevation: 5 },
  particle: { position: 'absolute' },
  confetti: { width: 4, height: 8, borderRadius: 1.5 },
  waveOrigin: { transformOrigin: '50% 85%' },
});

export default FocusBurst;
