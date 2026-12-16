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
import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  Easing,
  Keyframe,
  ZoomOut,
  interpolate,
  useAnimatedStyle,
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

function TabItem({ route, options, focused, onPress, onLongPress }) {
  const { theme, font } = useTheme();
  const f = useSharedValue(focused ? 1 : 0);

  useEffect(() => {
    f.value = withTiming(focused ? 1 : 0, timing(180, EASE.out));
  }, [focused, f]);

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
        {options.tabBarIcon ? options.tabBarIcon({ focused, color, size: 22 }) : null}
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
