// Rounded progress bar that eases to its value (no overshoot).
//   <ProgressBar value={raised / goal} />                     0..1
//   <ProgressBar value={0.72} tone="peach" height={10} showPaw />
// `showPaw` puts a tiny paw at the tip of the fill.
// Perf: the fill is a full-width bar slid in with translateX inside the clipped
// track (transform only - no per-frame width/layout changes).
import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { PawIcon } from './Paw';
import { EASE, timing } from './motion';

export function ProgressBar({ value = 0, tone, color, height = 8, showPaw = false, style, accessibilityLabel }) {
  const { theme } = useTheme();
  const [w, setW] = useState(0);
  const pct = Math.max(0, Math.min(1, Number(value) || 0));
  const progress = useSharedValue(0);
  // The width lives in a shared value too: the animated styles must re-run
  // when it is measured, even if the progress never changes (a 0% bar used
  // to keep its first-frame style, translateX 0, and showed as full).
  const width = useSharedValue(0);
  const p = tone && theme.pastel[tone];
  const fill = color || (p ? p.fg : theme.primary);
  const track = p ? p.bg : theme.primaryLight;

  useEffect(() => {
    progress.value = withTiming(pct, timing(450, EASE.out));
  }, [pct, progress]);

  const pawSize = Math.max(14, height * 2);
  const fillStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: (Math.min(1, Math.max(0, progress.value)) - 1) * width.value }],
  }));
  const pawStyle = useAnimatedStyle(() => ({ transform: [{ translateX: Math.max(0, progress.value * width.value - pawSize * 0.8) }] }));

  return (
    <View
      onLayout={(e) => {
        const lw = e.nativeEvent.layout.width;
        width.value = lw;
        setW(lw);
      }}
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(pct * 100) }}
      style={[{ height: showPaw ? pawSize + 4 : height, justifyContent: 'center' }, style]}
    >
      <View style={[styles.track, { height, borderRadius: height / 2, backgroundColor: track }]}>
        {w > 0 ? (
          <Animated.View style={[styles.fill, { width: w, borderRadius: height / 2, backgroundColor: fill }, fillStyle]} />
        ) : null}
      </View>
      {showPaw && w > 0 ? (
        <Animated.View style={[styles.paw, pawStyle]} pointerEvents="none">
          <PawIcon size={pawSize} color={fill} />
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { width: '100%', overflow: 'hidden' },
  fill: { height: '100%' },
  paw: { position: 'absolute', left: 0 },
});

export default ProgressBar;
