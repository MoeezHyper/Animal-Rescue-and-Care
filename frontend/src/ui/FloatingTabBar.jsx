// Rounded floating bottom tab bar with a gliding active pill and a little paw
// accent. Used by MainNavigator via
//   <Tab.Navigator tabBar={(props) => <FloatingTabBar {...props} />} …>
// Reads each screen's options: tabBarIcon({ focused, color, size }),
// tabBarLabel (or title / route name), tabBarAccessibilityLabel, tabBarBadge.
// It is laid out BELOW the screens (not absolutely positioned), so screen
// content is never hidden behind it.
// Motion (UI thread, transform/opacity only, static with OS Reduce Motion):
// the pill glides to the active tab (eased, no overshoot), the active icon
// grows slightly, and the paw accent pops in gently with a small tilt.
// Each tab also plays one short signature move when it becomes active (see
// SIGNATURES): Home hops, Report shouts, Adopt's heart beats, Donate's gift
// jiggles open, Schedule's calendar tips back, Profile half-turns. Any other
// tab gets a springy pop. All amplitudes are kept gentle (halved from the
// first version) so the moves read as a nudge, not a shout.
import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  Easing,
  Extrapolation,
  Keyframe,
  ZoomOut,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { PawIcon } from './Paw';
import { EASE, ReduceMotion, timing } from './motion';

// Paw accent (the one cute touch here): pops in just past full size with a
// small tilt, then settles.
const PAW_IN = new Keyframe({
  0: { opacity: 0, transform: [{ scale: 0.5 }, { rotate: '-10deg' }] },
  60: { opacity: 1, transform: [{ scale: 1.1 }, { rotate: '8deg' }], easing: Easing.out(Easing.quad) },
  100: { opacity: 1, transform: [{ scale: 1 }, { rotate: '0deg' }], easing: Easing.inOut(Easing.quad) },
})
  .delay(40)
  .duration(260)
  .reduceMotion(ReduceMotion.System);
const PAW_OUT = ZoomOut.duration(120).reduceMotion(ReduceMotion.System);


// ─── Signature moves (one per tab, played once each time it is opened) ───────
// Each is a pure function of `p` (0 → 1 over the move's duration).
const SIGNATURES = {
  HomeTab: 'hop',
  ReportTab: 'shout',
  AdoptTab: 'beat',
  DonateTab: 'gift',
  AppointmentsTab: 'flip',
  ProfileTab: 'spin',
};
const DURATION = { hop: 650, shout: 620, beat: 720, gift: 680, flip: 640, spin: 700, pop: 480 };
const ICON_H = 26;

function signatureTransform(kind, p) {
  'worklet';
  const C = Extrapolation.CLAMP;
  const easeOut = 1 - Math.pow(1 - p, 3);
  if (kind === 'hop') {
    // Crouch, jump, squash on landing, settle.
    const sy = interpolate(p, [0, 0.12, 0.4, 0.56, 0.64, 0.8, 1], [1, 0.89, 1.06, 1, 0.9, 1.025, 1], C);
    const sx = interpolate(p, [0, 0.12, 0.4, 0.56, 0.64, 0.8, 1], [1, 1.09, 0.96, 1, 1.1, 0.985, 1], C);
    const y = interpolate(p, [0, 0.12, 0.4, 0.56, 1], [0, 0, -5, 0, 0], C);
    // Squash from the ground up, not around the middle.
    return [{ translateY: y + ((1 - sy) * ICON_H) / 2 }, { scaleX: sx }, { scaleY: sy }];
  }
  if (kind === 'shout') {
    const r = interpolate(p, [0, 0.12, 0.25, 0.38, 0.5, 0.62, 0.75, 1], [0, -9, 6, -6, 4.5, -3, 1.5, 0], C);
    const sc = interpolate(p, [0, 0.14, 0.5, 1], [1, 1.16, 1.06, 1], C);
    return [{ rotate: `${r}deg` }, { scale: sc }];
  }
  if (kind === 'beat') {
    // Lub-dub.
    const sc = interpolate(p, [0, 0.12, 0.24, 0.36, 0.5, 0.7, 1], [1, 1.19, 0.97, 1.13, 0.99, 1.02, 1], C);
    return [{ scale: sc }];
  }
  if (kind === 'gift') {
    const r = interpolate(p, [0, 0.1, 0.22, 0.34, 0.46, 0.58, 0.7, 1], [0, -7, 7, -5, 4.5, -2.5, 1, 0], C);
    const y = interpolate(p, [0, 0.16, 0.36, 0.6, 1], [0, -3.5, 0, -1, 0], C);
    const sc = interpolate(p, [0, 0.16, 0.36, 1], [1, 1.13, 1, 1], C);
    return [{ translateY: y }, { rotate: `${r}deg` }, { scale: sc }];
  }
  if (kind === 'flip') {
    // A calendar page tipping back and settling (half of a full turn's travel:
    // 70 out, 90 back, 20 home = 180 degrees).
    const rx = interpolate(easeOut, [0, 0.4, 0.75, 1], [0, 70, -20, 0], C);
    const sc = interpolate(p, [0, 0.5, 1], [1, 1.09, 1], C);
    return [{ perspective: 220 }, { rotateX: `${rx}deg` }, { scale: sc }];
  }
  if (kind === 'spin') {
    // A friendly half-turn wobble with a little bounce (180 degrees of travel).
    const ry = interpolate(easeOut, [0, 0.4, 0.75, 1], [0, 70, -20, 0], C);
    const y = interpolate(p, [0, 0.25, 0.55, 0.75, 1], [0, -3, 0, -1, 0], C);
    return [{ perspective: 220 }, { translateY: y }, { rotateY: `${ry}deg` }];
  }
  const sc = interpolate(p, [0, 0.22, 0.48, 0.72, 1], [1, 1.16, 0.96, 1.025, 1], C);
  return [{ scale: sc }];
}

// Little bits that fly out of the icon during a move (sparkles, confetti,
// dust). `from`/`to` is the slice of the move they live in.
const BURSTS = {
  hop: { from: 0.52, to: 0.92, items: [{ a: 160, d: 5.5, s: 2 }, { a: 20, d: 5.5, s: 2 }, { a: 135, d: 3.5, s: 1.5 }, { a: 45, d: 3.5, s: 1.5 }], y: 11 },
  beat: {
    from: 0.1,
    to: 0.78,
    items: [
      { a: -90, d: 8.5, s: 2 },
      { a: -30, d: 8.5, s: 1.75 },
      { a: 30, d: 8, s: 1.5 },
      { a: 150, d: 8, s: 1.5 },
      { a: 210, d: 8.5, s: 1.75 },
      { a: 90, d: 7.5, s: 1.5 },
    ],
    y: 0,
  },
  gift: {
    from: 0.14,
    to: 0.8,
    items: [
      { a: -90, d: 9, s: 2 },
      { a: -55, d: 8.5, s: 1.75 },
      { a: -125, d: 8.5, s: 1.75 },
      { a: -25, d: 7, s: 1.5 },
      { a: -155, d: 7, s: 1.5 },
    ],
    y: -4,
  },
};

function BurstDot({ play, from, to, a, d, s, y, color }) {
  const rad = (a * Math.PI) / 180;
  const style = useAnimatedStyle(() => {
    const t = Math.min(1, Math.max(0, (play.value - from) / (to - from)));
    const live = play.value > from && play.value < 1 ? 1 : 0;
    const out = 1 - Math.pow(1 - t, 2);
    // Peak opacity 0.5 (toned down by half).
    const opacity = 0.5 * live * (t < 0.2 ? t / 0.2 : 1 - (t - 0.2) / 0.8);
    return {
      opacity,
      transform: [{ translateX: Math.cos(rad) * d * out }, { translateY: y + Math.sin(rad) * d * out }, { scale: 1 - 0.5 * t }],
    };
  });
  return <Animated.View style={[styles.dot, { width: s, height: s, borderRadius: s / 2, backgroundColor: color }, style]} />;
}

// Two sound-wave arcs popping out of the megaphone.
function ShoutWaves({ play, color }) {
  const wave = (i) => {
    'worklet';
    const from = 0.08 + i * 0.12;
    const t = Math.min(1, Math.max(0, (play.value - from) / 0.5));
    const live = play.value > from && play.value < 1 ? 1 : 0;
    return {
      opacity: 0.5 * live * (t < 0.25 ? t / 0.25 : 1 - (t - 0.25) / 0.75),
      transform: [{ translateX: 4 + t * 2.5 }, { scale: 0.8 + t * 0.3 }],
    };
  };
  const w0 = useAnimatedStyle(() => wave(0));
  const w1 = useAnimatedStyle(() => wave(1));
  return (
    <>
      <Animated.View style={[styles.wave, styles.wave0, { borderRightColor: color }, w0]} />
      <Animated.View style={[styles.wave, styles.wave1, { borderRightColor: color }, w1]} />
    </>
  );
}

function SignatureBits({ kind, play, theme }) {
  if (kind === 'shout') return <ShoutWaves play={play} color={theme.primary} />;
  const b = BURSTS[kind];
  if (!b) return null;
  const colors =
    kind === 'gift'
      ? ['#F472B6', '#FBBF24', theme.primary, '#60A5FA', '#A78BFA']
      : kind === 'beat'
        ? [theme.primary, '#FBBF24', '#F472B6']
        : [theme.tabBarInactive];
  return (
    <View pointerEvents="none" style={styles.bits}>
      {b.items.map((it, i) => (
        <BurstDot key={i} play={play} from={b.from} to={b.to} y={b.y} {...it} color={colors[i % colors.length]} />
      ))}
    </View>
  );
}

function TabItem({ route, options, focused, onPress, onLongPress }) {
  const { theme, font } = useTheme();
  const reduceMotion = useReducedMotion();
  const f = useSharedValue(focused ? 1 : 0);
  const kind = SIGNATURES[route.name] || 'pop';
  const play = useSharedValue(1); // 1 = at rest
  const wasFocused = useRef(focused);

  useEffect(() => {
    f.value = withTiming(focused ? 1 : 0, timing(180, EASE.out));
  }, [focused, f]);

  // The signature move: each time this tab is opened (not on app start).
  useEffect(() => {
    const opened = focused && !wasFocused.current;
    wasFocused.current = focused;
    if (!opened || reduceMotion) return;
    play.value = 0;
    play.value = withTiming(1, { duration: DURATION[kind] || 500, easing: Easing.linear });
  }, [focused, reduceMotion, kind, play]);

  useEffect(() => () => cancelAnimation(play), [play]);

  const signatureStyle = useAnimatedStyle(() => ({
    transform: play.value >= 1 ? [] : signatureTransform(kind, play.value),
  }));

  const iconStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: interpolate(f.value, [0, 1], [0, -1]) },
      { scale: interpolate(f.value, [0, 1], [1, 1.08]) },
    ],
  }));

  const color = focused ? theme.tabBarActive : theme.tabBarInactive;
  const rawLabel = options.tabBarLabel ?? options.title ?? route.name;
  const label = typeof rawLabel === 'string' ? rawLabel : route.name;
  const badge = options.tabBarBadge;

  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="tab"
      accessibilityState={{ selected: focused }}
      accessibilityLabel={options.tabBarAccessibilityLabel || label}
      testID={options.tabBarButtonTestID}
      style={styles.item}
    >
      <Animated.View style={[styles.iconWrap, iconStyle]}>
        <SignatureBits kind={kind} play={play} theme={theme} />
        <Animated.View style={signatureStyle}>
          {options.tabBarIcon ? options.tabBarIcon({ focused, color, size: 22 }) : null}
        </Animated.View>
        {focused ? (
          <Animated.View entering={PAW_IN} exiting={PAW_OUT} style={styles.paw}>
            <PawIcon size={11} color={theme.primary} style={styles.pawTilt} />
          </Animated.View>
        ) : null}
        {badge != null ? (
          <View style={[styles.badge, { backgroundColor: theme.error, borderColor: theme.tabBar }]}>
            <Text style={[styles.badgeText, font.extrabold ? { fontFamily: font.extrabold } : { fontWeight: '800' }]}>
              {String(badge)}
            </Text>
          </View>
        ) : null}
      </Animated.View>
      <Text
        numberOfLines={1}
        style={[
          styles.label,
          { color },
          font.bold ? { fontFamily: focused ? font.extrabold : font.semibold } : { fontWeight: focused ? '800' : '600' },
        ]}
      >
        {label}{' '}
      </Text>
    </Pressable>
  );
}

export function FloatingTabBar({ state, descriptors, navigation }) {
  const { theme, shadow, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const [width, setWidth] = useState(0);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const x = useSharedValue(0);
  const placed = useRef(false);
  const count = state.routes.length;
  const tabW = count ? width / count : 0;

  // Android: hide the bar while the keyboard is up (it would ride on top of it).
  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboardOpen(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardOpen(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  useEffect(() => {
    if (!tabW) return;
    if (!placed.current) {
      placed.current = true;
      x.value = state.index * tabW;
    } else {
      x.value = withTiming(state.index * tabW, timing(240, EASE.out));
    }
  }, [state.index, tabW, x]);

  const pillStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));

  if (keyboardOpen) return null;

  return (
    <View style={[styles.outer, { backgroundColor: theme.background, paddingBottom: Math.max(insets.bottom, 10) }]}>
      <View
        onLayout={(e) => setWidth(e.nativeEvent.layout.width - 12)}
        accessibilityRole="tablist"
        style={[
          styles.bar,
          { backgroundColor: theme.tabBar, borderColor: isDark ? theme.border : 'rgba(30, 58, 43, 0.06)' },
          shadow.lg,
        ]}
      >
        {tabW > 0 ? (
          <Animated.View
            pointerEvents="none"
            style={[styles.pill, { width: tabW - 8, backgroundColor: theme.primaryLight }, pillStyle]}
          />
        ) : null}
        {state.routes.map((route, index) => {
          const { options } = descriptors[route.key];
          const focused = state.index === index;
          const onPress = () => {
            const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
            if (!focused && !event.defaultPrevented) {
              navigation.navigate(route.name, route.params);
            }
          };
          const onLongPress = () => navigation.emit({ type: 'tabLongPress', target: route.key });
          return (
            <TabItem
              key={route.key}
              route={route}
              options={options}
              focused={focused}
              onPress={onPress}
              onLongPress={onLongPress}
            />
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: { paddingHorizontal: 14, paddingTop: 6 },
  bar: {
    flexDirection: 'row',
    height: 66,
    borderRadius: 26,
    paddingHorizontal: 6,
    alignItems: 'center',
    borderWidth: 1,
  },
  pill: { position: 'absolute', left: 10, top: 7, bottom: 7, borderRadius: 20 },
  item: { flex: 1, height: '100%', alignItems: 'center', justifyContent: 'center', gap: 3 },
  iconWrap: { width: 30, height: 26, alignItems: 'center', justifyContent: 'center' },
  paw: { position: 'absolute', top: -5, right: -8 },
  bits: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  dot: { position: 'absolute' },
  wave: {
    position: 'absolute',
    borderWidth: 2,
    borderColor: 'transparent',
    borderTopColor: 'transparent',
    borderLeftColor: 'transparent',
    borderBottomColor: 'transparent',
  },
  wave0: { right: -6, top: 7, width: 12, height: 12, borderRadius: 6 },
  wave1: { right: -11, top: 3, width: 20, height: 20, borderRadius: 10 },
  pawTilt: { transform: [{ rotate: '18deg' }] },
  label: { fontSize: 11, lineHeight: 14, maxWidth: '92%' },
  badge: {
    position: 'absolute',
    top: -6,
    right: -10,
    minWidth: 17,
    height: 17,
    borderRadius: 9,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
  },
  badgeText: { color: '#FFFFFF', fontSize: 9, lineHeight: 11 },
});

export default FloatingTabBar;
