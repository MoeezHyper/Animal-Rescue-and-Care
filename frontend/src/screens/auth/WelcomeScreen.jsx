import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { Screen, Button, AnimatedDog, PawIcon, enteringFor, enter, fadeIn, popCute, useLoopActive } from '../../ui';

const FEATURES = [
  { key: 'ai', label: 'AI health checks', icon: 'sparkles', tone: 'sky' },
  { key: 'report', label: 'Report street animals', icon: 'location', tone: 'peach' },
  { key: 'adopt', label: 'Pet adoption', icon: 'home', tone: 'mint' },
  { key: 'vaccine', label: 'Vaccination tracking', icon: 'medkit', tone: 'sky' },
];

// Little paws that pop in around the mascot and then float, all in the brand
// mint so the pastels stay with the feature tiles. [top, left, size, rotation]
const HERO_PAWS = [
  [6, 18, 22, -24],
  [22, 182, 18, 18],
  [128, 4, 16, 12],
  [140, 190, 24, -14],
];

const HERO = 200;
const HALO = 164;
const HERO_W = HERO + 16;
const HERO_H = HERO - 24;
const sin = Easing.inOut(Easing.sin);

// Starts `make()` as an endless loop while the screen is focused and Reduce
// Motion is off; parks the value at 0 otherwise.
function useLoop(make) {
  const v = useSharedValue(0);
  const active = useLoopActive();
  useEffect(() => {
    if (!active) {
      cancelAnimation(v);
      v.value = 0;
      return undefined;
    }
    v.value = make();
    return () => cancelAnimation(v);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, v]);
  return v;
}

// A paw that drifts up and down and sways a little; the heart paw also
// gives a small heartbeat.
function FloatingPaw({ index, top, left, size, rot, color }) {
  const period = 1700 + index * 260;
  const t = useLoop(() =>
    withDelay(
      500 + index * 180,
      withRepeat(
        withSequence(withTiming(1, { duration: period, easing: sin }), withTiming(0, { duration: period, easing: sin })),
        -1,
        false,
      ),
    ),
  );
  const heart = index === 3;
  const float = useAnimatedStyle(() => ({
    opacity: 0.75 + t.value * 0.25,
    transform: [
      { translateY: -t.value * 6 },
      { rotate: `${rot + (t.value - 0.5) * 14}deg` },
      { scale: heart ? 1 + t.value * 0.14 : 1 },
    ],
  }));
  return (
    <Animated.View entering={fadeIn(200 + index * 40)} style={[styles.heroPaw, { top, left }]} pointerEvents="none">
      <Animated.View style={float}>
        <PawIcon size={size} color={color} heart={heart} />
      </Animated.View>
    </Animated.View>
  );
}

// Mascot in a soft halo (gentle pop, then it breathes and sends out a ripple)
// with floating paws around it. Tap the dog and it jumps for joy.
function WelcomeHero() {
  const { theme, shadow } = useTheme();
  const [hops, setHops] = useState(0);
  const ripple = useLoop(() =>
    withDelay(600, withRepeat(withTiming(1, { duration: 2400, easing: Easing.out(Easing.quad) }), -1, false)),
  );
  const breathe = useLoop(() =>
    withRepeat(
      withSequence(withTiming(1, { duration: 1400, easing: sin }), withTiming(0, { duration: 1400, easing: sin })),
      -1,
      false,
    ),
  );
  const rippleStyle = useAnimatedStyle(() => ({
    opacity: ripple.value === 0 ? 0 : 0.5 * (1 - ripple.value),
    transform: [{ scale: 1 + ripple.value * 0.3 }],
  }));
  const breatheStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 + breathe.value * 0.025 }],
  }));

  return (
    <View style={styles.hero}>
      <Animated.View
        pointerEvents="none"
        style={[styles.ripple, { borderColor: theme.primary }, rippleStyle]}
      />
      <Animated.View entering={popCute()}>
        <Animated.View
          style={[styles.halo, { backgroundColor: theme.primaryLight, borderColor: theme.primarySoft }, breatheStyle]}
        >
          <Pressable
            onPress={() => setHops((n) => n + 1)}
            accessible={false}
            style={[styles.haloInner, { backgroundColor: theme.surface }, shadow.lg]}
          >
            <AnimatedDog size={122} hop={hops} />
          </Pressable>
        </Animated.View>
      </Animated.View>
      {HERO_PAWS.map(([top, left, size, rot], i) => (
        <FloatingPaw
          key={i}
          index={i}
          top={top}
          left={left}
          size={size}
          rot={rot}
          color={theme.pastel.mint.fg}
        />
      ))}
    </View>
  );
}

function FeatureTile({ feature, index }) {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[feature.tone];
  return (
    <Animated.View
      entering={enteringFor(index, { delay: 120 })}
      style={[
        styles.tile,
        { backgroundColor: theme.surface, borderColor: theme.border, borderRadius: radius.lg },
      ]}
    >
      <View style={[styles.tileIcon, { backgroundColor: p.bg, borderRadius: radius.md }]}>
        <Ionicons name={feature.icon} size={18} color={p.fg} />
      </View>
      <Text style={[type.smallStrong, styles.tileText, { color: theme.text }]} numberOfLines={2}>
        {feature.label}
      </Text>
    </Animated.View>
  );
}

export default function WelcomeScreen({ navigation }) {
  const { completeWelcome } = useAuth();
  const { theme, type, radius } = useTheme();

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <LinearGradient
        colors={[theme.primarySoft, theme.primaryLight, theme.background]}
        locations={[0, 0.42, 0.85]}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />
      <Screen
        edges={['top', 'bottom']}
        pattern
        style={styles.transparent}
        contentContainerStyle={styles.content}
      >
        <View style={styles.top}>
          <WelcomeHero />

          <Animated.View
            entering={enter(40)}
            style={[styles.kicker, { backgroundColor: theme.surface, borderColor: theme.primarySoft, borderRadius: radius.pill }]}
          >
            <Text style={[type.caption, { color: theme.primary }]}>Welcome, friend!{' '}</Text>
          </Animated.View>

          <Animated.View entering={enter(80)} style={styles.titleWrap}>
            <Text
              style={[type.display, styles.center, { color: theme.text }]}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              numberOfLines={3}
              accessibilityRole="header"
            >
              Integrated Animal{'\n'}Welfare and{'\n'}
              <Text style={{ color: theme.primary }}>Rescue System</Text>
            </Text>
          </Animated.View>

          <Animated.Text
            entering={enter(120)}
            style={[type.body, styles.center, styles.subtitle, { color: theme.textSecondary }]}
          >
            Protecting, healing, and connecting animals with loving homes.
          </Animated.Text>

          <View style={styles.grid}>
            {FEATURES.map((f, i) => (
              <FeatureTile key={f.key} feature={f} index={i} />
            ))}
          </View>
        </View>

        <Animated.View entering={enter(160)} style={styles.actions}>
          <Button
            title="Get Started"
            iconRight="arrow-forward"
            size="lg"
            fullWidth
            onPress={async () => {
              // New people start by creating an account.
              await completeWelcome();
              navigation.navigate('Register');
            }}
          />
          <Pressable
            onPress={async () => {
              await completeWelcome();
              navigation.navigate('Login');
            }}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Already have an account? Sign in"
            style={({ pressed }) => [styles.secondaryBtn, { opacity: pressed ? 0.6 : 1 }]}
          >
            <Text style={[type.body, { color: theme.textSecondary }]}>
              Already have an account? <Text style={{ color: theme.primary, fontWeight: '700' }}>Sign in</Text>{' '}
            </Text>
          </Pressable>
        </Animated.View>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  transparent: { backgroundColor: 'transparent' },
  content: { justifyContent: 'space-between' },
  top: { alignItems: 'center' },
  hero: { width: HERO_W, height: HERO_H, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  ripple: {
    position: 'absolute',
    top: (HERO_H - HALO) / 2,
    left: (HERO_W - HALO) / 2,
    width: HALO,
    height: HALO,
    borderRadius: HALO / 2,
    borderWidth: 2,
  },
  halo: {
    width: HALO,
    height: HALO,
    borderRadius: HALO / 2,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  haloInner: { width: 138, height: 138, borderRadius: 69, alignItems: 'center', justifyContent: 'center' },
  heroPaw: { position: 'absolute' },
  kicker: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 5,
    paddingHorizontal: 12,
    borderWidth: 1,
    marginTop: 8,
  },
  titleWrap: { alignSelf: 'stretch', marginTop: 12 },
  center: { textAlign: 'center' },
  subtitle: { marginTop: 8, paddingHorizontal: 12 },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 10,
    alignSelf: 'stretch',
    marginTop: 22,
  },
  tile: {
    width: '48.5%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderWidth: 1,
    minHeight: 58,
  },
  tileIcon: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  tileText: { flex: 1 },
  actions: { alignSelf: 'stretch', marginTop: 24 },
  secondaryBtn: { alignSelf: 'center', paddingVertical: 12, marginTop: 4 },
});
