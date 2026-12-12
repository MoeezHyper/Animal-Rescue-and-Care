// Little celebratory burst of paws and hearts. Place it inside a
// `position: 'relative'` container (e.g. around a success icon or a button);
// it centres itself and ignores touches.
//   const [burst, setBurst] = useState(0);
//   …after a successful save: setBurst((n) => n + 1);
//   <View><SuccessIcon /><SuccessBurst play={burst} /></View>
// `play`: a number that increments (each change replays) or a boolean
// (plays when it turns true). Plays once per trigger, ~0.8 s. With OS Reduce
// Motion nothing is drawn and `onDone` fires right away.
// For a whole "saved!" moment use <SuccessCheck /> (check disc + this burst).
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { PawIcon } from './Paw';
import { timing } from './motion';

const COUNT = 10;

function Particle({ progress, index, size, color }) {
  const angle = (index / COUNT) * Math.PI * 2 - Math.PI / 2;
  const dist = size * (index % 2 ? 0.42 : 0.55);
  const spin = (index % 2 ? 1 : -1) * 35;
  const style = useAnimatedStyle(() => {
    const p = progress.value;
    return {
      opacity: interpolate(p, [0, 0.1, 0.65, 1], [0, 1, 1, 0]),
      transform: [
        { translateX: Math.cos(angle) * dist * p },
        { translateY: Math.sin(angle) * dist * p - p * p * size * 0.08 },
        { scale: interpolate(p, [0, 0.35, 1], [0.3, 1.1, 0.8]) },
        { rotate: `${spin * p}deg` },
      ],
    };
  });
  const glyph = size * 0.16;
  return (
    <Animated.View style={[styles.particle, style]}>
      {index % 2 ? <Ionicons name="heart" size={glyph} color={color} /> : <PawIcon size={glyph} color={color} />}
    </Animated.View>
  );
}

export function SuccessBurst({ play, size = 140, onDone, style }) {
  const { theme } = useTheme();
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(0);
  const ring = useSharedValue(0);
  // 0 = idle, otherwise the id of the current run.
  const [active, setActive] = useState(0);
  const first = useRef(true);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  // 1) A new trigger mounts the particles…
  useEffect(() => {
    // A boolean `false` / 0 / initial undefined never plays.
    if (first.current && !play) {
      first.current = false;
      return;
    }
    first.current = false;
    if (!play) return;
    if (reduceMotion) {
      if (doneRef.current) doneRef.current();
      return;
    }
    setActive((n) => n + 1);
  }, [play, reduceMotion]);

  // 2) …and the animation starts only once they are on screen, so a busy JS
  // thread cannot make the burst finish before it is visible.
  useEffect(() => {
    if (!active) return undefined;
    progress.value = 0;
    ring.value = 0;
    progress.value = withTiming(1, timing(760, Easing.out(Easing.cubic)));
    ring.value = withTiming(1, timing(520, Easing.out(Easing.quad)));
    const t = setTimeout(() => {
      setActive(0);
      if (doneRef.current) doneRef.current();
    }, 1200); // generous: particles are already invisible by ~760 ms
    return () => clearTimeout(t);
  }, [active, progress, ring]);

  const ringStyle = useAnimatedStyle(() => ({
    opacity: interpolate(ring.value, [0, 0.2, 1], [0, 0.55, 0]),
    transform: [{ scale: interpolate(ring.value, [0, 1], [0.3, 1.15]) }],
  }));

  if (!active) return null;
  const colors = [theme.primary, theme.pastel.rose.fg, theme.pastel.butter.fg, theme.pastel.sky.fg, theme.pastel.lavender.fg];

  return (
    // collapsable={false}: keep the overlay a real native view so zIndex/elevation
    // lift the burst above its siblings (Fabric flattens layout-only views).
    <View pointerEvents="none" collapsable={false} style={[styles.overlay, style]}>
      <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
        <Animated.View
          style={[
            styles.ring,
            { width: size * 0.7, height: size * 0.7, borderRadius: size * 0.35, borderColor: theme.primary },
            ringStyle,
          ]}
        />
        {Array.from({ length: COUNT }).map((_, i) => (
          // eslint-disable-next-line react/no-array-index-key
          <Particle key={i} progress={progress} index={i} size={size} color={colors[i % colors.length]} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', overflow: 'visible', zIndex: 20, elevation: 20 },
  ring: { position: 'absolute', borderWidth: 3 },
  particle: { position: 'absolute' },
});

export default SuccessBurst;
