// Animated avatar for the pet profile hero. Wraps <Avatar> (same props) and
// adds a bit of personality, all on the UI thread:
//   <PetHeroAvatar uri={pet.avatar_url} name={pet.name} emoji="🐶" species="dog" size={88} tone="butter" ring />
// Gentle by design (the pet profile is one of the few "cute" spots):
// - every pet: very slow, subtle breathing scale + a tiny float
// - dog: every ~8 s a head tilt and one small happy hop; a small SVG tail
//   peeks out at the lower right and wags gently, a bit faster during the beat
// - cat: every ~6 s a slow lean/stretch and a slow blink; a long S-curve tail
//   at the lower left swishes slowly the whole time
// - other species: idle breathing/float only, no tail
// - tap: soft squash-and-stretch + a small burst of hearts and paws
//   (re-tapping restarts it cleanly)
// - entrance: gentle pop (popCute)
// Loops run only while useLoopActive() is true (screen focused and Reduce
// Motion off); otherwise they are cancelled and settle back to rest.
import React, { memo, useCallback, useEffect, useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Path } from 'react-native-svg';
import Animated, {
  Easing,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { Avatar } from './Avatar';
import { PawIcon } from './Paw';
import { popCute, spring, timing, useLoopActive } from './motion';
import { MOTION } from './tokens';

const SINE = Easing.inOut(Easing.sin);
const OUT = Easing.out(Easing.quad);
const IN = Easing.in(Easing.quad);
const to = (value, ms, easing = SINE) => withTiming(value, timing(ms, easing));
const forever = (anim) => withRepeat(anim, -1, false);

// Loops start after the entrance pop has settled.
const LOOP_START = 450;
const BURST_COUNT = 8;

// ── Tails ────────────────────────────────────────────────────────────────
// Drawn in a 1-unit = size/88 grid, positioned so the base sits hidden behind
// the avatar disc and rotating around that base (translate → rotate →
// translate back, so no transformOrigin support is needed).
const TAILS = {
  dog: {
    vb: [40, 40],
    base: [6, 34], // tail base inside the viewBox
    at: [0.83, 0.74], // where the base sits on the avatar (fraction of size)
    d: 'M6 34 C 16 36, 28 30, 32 13',
    stroke: 7,
  },
  cat: {
    vb: [44, 36],
    base: [40, 30],
    at: [0.2, 0.82],
    d: 'M40 30 C 32 34, 20 34, 13 28 C 7 23, 6 14, 11 9 C 15 5, 12 1, 7 3',
    stroke: 5,
  },
};

const Tail = memo(function Tail({ kind, size, color, swing, flick }) {
  const t = TAILS[kind];
  const u = size / 88;
  const w = t.vb[0] * u;
  const h = t.vb[1] * u;
  const dx = t.base[0] * u - w / 2;
  const dy = t.base[1] * u - h / 2;
  const style = useAnimatedStyle(() => ({
    transform: [
      { translateX: dx },
      { translateY: dy },
      { rotate: `${swing.value + flick.value}deg` },
      { translateX: -dx },
      { translateY: -dy },
    ],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.abs,
        { left: size * t.at[0] - t.base[0] * u, top: size * t.at[1] - t.base[1] * u, width: w, height: h },
        style,
      ]}
    >
      <Svg width={w} height={h} viewBox={`0 0 ${t.vb[0]} ${t.vb[1]}`}>
        <Path d={t.d} stroke={color} strokeOpacity={0.9} strokeWidth={t.stroke} strokeLinecap="round" fill="none" />
      </Svg>
    </Animated.View>
  );
});

// ── Tap burst ────────────────────────────────────────────────────────────
// Particles leave from the avatar's edge on a flat ellipse, so they stay
// inside a hero card with `overflow: hidden` and ~24 px top padding.
function Particle({ progress, index, size, color }) {
  const angle = ((index + 0.5) / BURST_COUNT) * Math.PI * 2 - Math.PI / 2;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const heart = index % 2 === 0;
  const spin = (index % 2 ? 1 : -1) * 30;
  const r0 = size * 0.42;
  const rx = size * 0.95;
  const ry = size * 0.62;
  const style = useAnimatedStyle(() => {
    const p = progress.value;
    return {
      opacity: interpolate(p, [0, 0.12, 0.6, 1], [0, 1, 1, 0]),
      transform: [
        { translateX: c * (r0 + (rx - r0) * p) },
        { translateY: s * (r0 + (ry - r0) * p) - (heart ? p * size * 0.05 : 0) },
        { scale: interpolate(p, [0, 0.3, 1], [0.4, 1.1, 0.85]) },
        { rotate: `${spin * p}deg` },
      ],
    };
  });
  const glyph = Math.round(size * 0.17);
  return (
    <Animated.View style={[styles.abs, style]}>
      {heart ? <Ionicons name="heart" size={glyph} color={color} /> : <PawIcon size={glyph} color={color} />}
    </Animated.View>
  );
}

function Burst({ progress, ring, size, colors }) {
  const ringStyle = useAnimatedStyle(() => ({
    opacity: interpolate(ring.value, [0, 0.15, 1], [0, 0.6, 0]),
    transform: [{ scale: interpolate(ring.value, [0, 1], [1, 1.28]) }],
  }));
  return (
    <View pointerEvents="none" collapsable={false} style={styles.burst}>
      <Animated.View
        style={[
          styles.abs,
          { width: size, height: size, borderRadius: size / 2, borderColor: colors[0] },
          styles.ring,
          ringStyle,
        ]}
      />
      {Array.from({ length: BURST_COUNT }).map((_, i) => (
        // eslint-disable-next-line react/no-array-index-key
        <Particle key={i} progress={progress} index={i} size={size} color={colors[i % colors.length]} />
      ))}
    </View>
  );
}

export const PetHeroAvatar = memo(function PetHeroAvatar({
  uri,
  name,
  emoji,
  species,
  size = 88,
  tone,
  ring = false,
  style,
}) {
  const { theme, pastelFor } = useTheme();
  const active = useLoopActive();
  const key = String(species || '').toLowerCase();
  const kind = key === 'dog' || key === 'cat' ? key : 'other';
  const p = theme.pastel[tone || pastelFor(name || species || emoji)] || theme.pastel.mint;

  // Idle + personality loop values.
  const breath = useSharedValue(0);
  const float = useSharedValue(0);
  const hop = useSharedValue(0); // px, negative = up
  const tilt = useSharedValue(0); // deg
  const sx = useSharedValue(1);
  const sy = useSharedValue(1);
  const blink = useSharedValue(1);
  const swing = useSharedValue(0); // tail, deg
  // Tap values.
  const tapX = useSharedValue(1);
  const tapY = useSharedValue(1);
  const lift = useSharedValue(0);
  const flick = useSharedValue(0);
  const burst = useSharedValue(0);
  const ringP = useSharedValue(0);

  useEffect(() => {
    const loops = [breath, float, hop, tilt, sx, sy, blink, swing];
    if (!active) {
      // Blurred screen or Reduce Motion: stop and settle to rest.
      loops.forEach(cancelAnimation);
      breath.value = to(0, 260);
      float.value = to(0, 260);
      hop.value = to(0, 200);
      tilt.value = to(0, 260);
      sx.value = to(1, 260);
      sy.value = to(1, 260);
      blink.value = to(1, 200);
      swing.value = to(0, 260);
      return undefined;
    }

    const loop = (anim) => withDelay(LOOP_START, forever(anim));
    breath.value = loop(withSequence(to(1, 1800), to(0, 1800)));
    float.value = loop(withSequence(to(1, 2400), to(0, 2400)));

    if (kind === 'dog') {
      // Values only the cat uses go back to rest (in case species changed mid-beat).
      sx.value = to(1, 200);
      sy.value = to(1, 200);
      blink.value = to(1, 200);
      // 8 s cycle: rest 5.6 s · head tilt 1.4 s · one small hop 0.36 s · rest.
      tilt.value = loop(
        withSequence(to(0, 5600), to(-6, 260), to(-6, 300), to(5, 300), to(5, 200), to(0, 340), to(0, 1000)),
      );
      hop.value = loop(withSequence(to(0, 7000), to(-size * 0.04, 160, OUT), to(0, 200, IN), to(0, 640)));
      // Gentle wag while resting (16 × 350 ms), a livelier ±12° during the
      // beat (10 × 120 ms), then settle. Total 8 s, in step with the tilt/hop.
      const wag = [];
      for (let i = 0; i < 16; i += 1) wag.push(to(i % 2 ? -6 : 6, 350));
      for (let i = 0; i < 10; i += 1) wag.push(to(i % 2 ? -12 : 12, 120, Easing.inOut(Easing.quad)));
      wag.push(to(0, 180), to(0, 1020));
      swing.value = loop(withSequence(...wag));
    } else if (kind === 'cat') {
      hop.value = to(0, 200); // dog-only value back to rest
      // 6 s cycle: rest 3.4 s · lean & stretch 1.5 s · slow blink 0.5 s · rest.
      tilt.value = loop(withSequence(to(0, 3400), to(5, 600), to(5, 300), to(0, 600), to(0, 1100)));
      sx.value = loop(withSequence(to(1, 3400), to(1.03, 600), to(1.03, 300), to(1, 600), to(1, 1100)));
      sy.value = loop(withSequence(to(1, 3400), to(0.96, 600), to(0.96, 300), to(1, 600), to(1, 1100)));
      blink.value = loop(withSequence(to(1, 4900), to(0.9, 180), to(0.9, 80), to(1, 240), to(1, 600)));
      // Slow continuous swish, ±8°.
      swing.value = loop(withSequence(to(8, 1500), to(-8, 3000), to(0, 1500)));
    } else {
      hop.value = to(0, 200);
      tilt.value = to(0, 200);
      sx.value = to(1, 200);
      sy.value = to(1, 200);
      blink.value = to(1, 200);
      swing.value = to(0, 200);
    }

    return () => loops.forEach(cancelAnimation);
  }, [active, kind, size, breath, float, hop, tilt, sx, sy, blink, swing]);

  useEffect(
    () => () => [tapX, tapY, lift, flick, burst, ringP].forEach(cancelAnimation),
    [tapX, tapY, lift, flick, burst, ringP],
  );

  const onPress = useCallback(() => {
    const back = spring(MOTION.springPop);
    // Soft squash → stretch (with a little lift) → settle. Assigning a new
    // animation cancels the previous one, so re-taps restart cleanly.
    tapX.value = withSequence(to(1.08, 100, OUT), to(0.96, 150, OUT), withSpring(1, back));
    tapY.value = withSequence(to(0.92, 100, OUT), to(1.05, 150, OUT), withSpring(1, back));
    lift.value = withSequence(to(0, 100), to(-size * 0.07, 150, OUT), withSpring(0, back));
    if (kind === 'dog') {
      const wag = [];
      for (let i = 0; i < 6; i += 1) wag.push(to(i % 2 ? -14 : 14, 70, Easing.inOut(Easing.quad)));
      wag.push(to(0, 140));
      flick.value = withSequence(...wag);
    } else if (kind === 'cat') {
      flick.value = withSequence(to(-14, 160), to(8, 240), to(0, 320));
    }
    // Reduce Motion: these jump straight to 1 (invisible), so nothing shows.
    burst.value = withSequence(withTiming(0, { duration: 0 }), to(1, 720, Easing.out(Easing.cubic)));
    ringP.value = withSequence(withTiming(0, { duration: 0 }), to(1, 520, OUT));
  }, [kind, size, tapX, tapY, lift, flick, burst, ringP]);

  const bodyStyle = useAnimatedStyle(() => {
    const b = 1 + breath.value * 0.015;
    return {
      transform: [
        { translateY: -float.value * size * 0.035 + hop.value + lift.value },
        { scaleX: b * tapX.value },
        { scaleY: b * tapY.value },
      ],
    };
  });

  const headStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${tilt.value}deg` }, { scaleX: sx.value }, { scaleY: sy.value * blink.value }],
  }));

  const entering = useMemo(() => popCute(120), []);

  return (
    <Animated.View entering={entering} style={[{ width: size, height: size }, style]}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`Pet ${name || ''}`.trim()}
        accessibilityHint="Plays a little animation"
        style={{ width: size, height: size }}
      >
        <Animated.View style={[{ width: size, height: size }, bodyStyle]}>
          {/* Tail first so it draws behind the avatar disc. */}
          {kind !== 'other' ? <Tail kind={kind} size={size} color={p.fg} swing={swing} flick={flick} /> : null}
          <Animated.View style={headStyle} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <Avatar uri={uri} name={name} emoji={emoji} size={size} tone={tone} ring={ring} />
          </Animated.View>
        </Animated.View>
      </Pressable>
      <Burst progress={burst} ring={ringP} size={size} colors={[p.fg, theme.pastel.rose.fg, theme.primary]} />
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  abs: { position: 'absolute' },
  burst: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'visible',
    zIndex: 2,
    elevation: 2,
  },
  ring: { borderWidth: 3 },
});

export default PetHeroAvatar;
