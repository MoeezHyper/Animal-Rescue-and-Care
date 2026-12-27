// Cute pull-to-refresh: a paw bubble slides down as you pull, the paw fills up
// with brand green, pops when you have pulled far enough, then happily hops
// while the screen reloads.
//
//   <RefreshScrollView refreshing={r} onRefresh={load} refreshOffset={insets.top}>…</RefreshScrollView>
//   <RefreshFlatList data={…} renderItem={…} refreshing={r} onRefresh={load} refreshOffset={pad.paddingTop} />
//   <RefreshSectionList sections={…} … />
//   (<Screen refreshing onRefresh> uses RefreshScrollView for you.)
//   passY + onPass(past): called when the list scrolls down past passY, and back.
//
// iOS: the list bounces as usual and the bubble sits in the gap above it.
// Android: lists don't bounce, so a pan gesture (only when the list is at the
// very top and the finger moves down) drives the bubble over the content, like
// the stock Android spinner. These replace RefreshControl, whose native
// spinner can't be restyled.
import React, { forwardRef, useCallback, useEffect, useState } from 'react';
import { FlatList, Platform, ScrollView, SectionList, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  cancelAnimation,
  interpolate,
  Extrapolation,
  runOnJS,
  useAnimatedReaction,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { PawIcon } from './Paw';

const IS_ANDROID = Platform.OS === 'android';
export const REFRESH_THRESHOLD = 72; // pull distance (dp) that triggers a refresh
const BUBBLE = 44;
const PAW = 24;
const REST_Y = 12; // where the bubble waits while refreshing, below refreshOffset
const ANDROID_DRAG = 0.55; // finger travel → pull distance (feels like a soft spring)

function PawRefreshIndicator({ pull, busy, offset }) {
  const { theme } = useTheme();
  const reduceMotion = useReducedMotion();
  const shown = useSharedValue(0); // 0 following the finger, 1 refreshing
  const hop = useSharedValue(0);

  useEffect(() => {
    shown.value = busy ? withSpring(1, { damping: 14, stiffness: 180 }) : withTiming(0, { duration: 220 });
    if (busy && !reduceMotion) {
      hop.value = 0;
      hop.value = withRepeat(
        withSequence(
          withTiming(1, { duration: 260, easing: Easing.out(Easing.quad) }),
          withTiming(0, { duration: 260, easing: Easing.in(Easing.quad) }),
          withTiming(0, { duration: 120 }),
        ),
        -1,
        false,
      );
    } else {
      cancelAnimation(hop);
      hop.value = withTiming(0, { duration: 150 });
    }
    return () => cancelAnimation(hop);
  }, [busy, reduceMotion, shown, hop]);

  const bubble = useAnimatedStyle(() => {
    const p = pull.value;
    const progress = Math.min(1, p / REFRESH_THRESHOLD);
    const s = shown.value;
    // While pulling: centred in the gap (iOS) / half the pull (Android).
    const dragY = Math.min(p, REFRESH_THRESHOLD * 1.8) * 0.5 - BUBBLE / 2;
    const y = dragY + (REST_Y - dragY) * s;
    const ready = progress >= 1 ? 1 : 0;
    const scale = Math.max(s, 0.55 + 0.4 * progress + 0.07 * ready);
    const opacity = Math.max(s, interpolate(p, [6, 30], [0, 1], Extrapolation.CLAMP));
    return {
      opacity,
      transform: [{ translateY: y }, { scale }, { rotate: `${(1 - s) * (progress * 200 - 20)}deg` }],
    };
  });
  // Green paw rising inside the pale one as you pull; full while refreshing.
  const fill = useAnimatedStyle(() => {
    const progress = Math.max(shown.value, Math.min(1, pull.value / REFRESH_THRESHOLD));
    return { height: PAW * progress };
  });
  const hopStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: -hop.value * 5 },
      { scaleX: 1 + (hop.value < 0.15 ? (0.15 - hop.value) * 0.6 : 0) },
      { rotate: `${hop.value * 12 - 6 * shown.value * (1 - hop.value)}deg` },
    ],
  }));

  return (
    <View pointerEvents="none" style={[styles.indicatorWrap, { top: offset }]}>
      <Animated.View
        style={[
          styles.bubble,
          theme.shadow?.md,
          { backgroundColor: theme.surface, borderColor: theme.border },
          bubble,
        ]}
      >
        <Animated.View style={[styles.paw, hopStyle]}>
          <PawIcon size={PAW} color={theme.primaryLight || '#DCFCE7'} />
          <Animated.View style={[styles.fill, fill]}>
            <PawIcon size={PAW} color={theme.primary} heart heartColor={theme.surface} />
          </Animated.View>
        </Animated.View>
      </Animated.View>
    </View>
  );
}

function withPawRefresh(List) {
  const AnimatedList = Animated.createAnimatedComponent(List);
  const Wrapped = forwardRef(function PawRefreshList(
    { refreshing, onRefresh, refreshOffset = 0, wrapperStyle, passY, onPass, ...props },
    ref,
  ) {
    const enabled = typeof onRefresh === 'function';
    const scrollY = useSharedValue(0);
    const pull = useSharedValue(0);
    const busySV = useSharedValue(0);
    const startX = useSharedValue(0);
    const startY = useSharedValue(0);
    // Keeps the paw up between the release and the screen setting
    // `refreshing` (and for a moment if the screen never does).
    const [holding, setHolding] = useState(false);
    const [sawRefreshing, setSawRefreshing] = useState(false);
    const busy = !!refreshing || holding;

    useEffect(() => {
      busySV.value = busy ? 1 : 0;
    }, [busy, busySV]);
    useEffect(() => {
      if (refreshing) {
        setSawRefreshing(true);
        return undefined;
      }
      if (!holding) return undefined;
      if (sawRefreshing) {
        setHolding(false);
        setSawRefreshing(false);
        return undefined;
      }
      const t = setTimeout(() => setHolding(false), 900);
      return () => clearTimeout(t);
    }, [refreshing, holding, sawRefreshing]);

    const trigger = useCallback(() => {
      setSawRefreshing(false);
      setHolding(true);
      onRefresh?.();
    }, [onRefresh]);

    const onScroll = useAnimatedScrollHandler({
      onScroll: (e) => {
        scrollY.value = e.contentOffset.y;
        if (!IS_ANDROID) pull.value = Math.max(0, -e.contentOffset.y);
      },
      onEndDrag: (e) => {
        if (!IS_ANDROID && enabled && busySV.value === 0 && -e.contentOffset.y >= REFRESH_THRESHOLD) {
          busySV.value = 1;
          runOnJS(trigger)();
        }
      },
    });

    const watching = typeof onPass === 'function' && Number.isFinite(passY);
    useAnimatedReaction(
      () => watching && scrollY.value >= passY,
      (past, before) => {
        if (watching && past !== !!before) runOnJS(onPass)(past);
      },
      [watching, passY, onPass],
    );

    const native = Gesture.Native();
    const pan = Gesture.Pan()
      .enabled(IS_ANDROID && enabled)
      .manualActivation(true)
      .onTouchesDown((e) => {
        startX.value = e.allTouches[0].absoluteX;
        startY.value = e.allTouches[0].absoluteY;
      })
      .onTouchesMove((e, manager) => {
        if (busySV.value === 1 || scrollY.value > 0.5) {
          manager.fail();
          return;
        }
        const dx = e.allTouches[0].absoluteX - startX.value;
        const dy = e.allTouches[0].absoluteY - startY.value;
        if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 6) manager.fail();
        else if (dy > 6) manager.activate();
        else if (dy < -6) manager.fail();
      })
      .onUpdate((e) => {
        pull.value = Math.max(0, e.translationY * ANDROID_DRAG);
      })
      .onEnd(() => {
        if (pull.value >= REFRESH_THRESHOLD && busySV.value === 0) {
          busySV.value = 1;
          runOnJS(trigger)();
        }
      })
      .onFinalize(() => {
        pull.value = withTiming(0, { duration: 200 });
      });

    const list = (
      <AnimatedList
        ref={ref}
        {...props}
        onScroll={onScroll}
        scrollEventThrottle={16}
        alwaysBounceVertical={enabled ? true : props.alwaysBounceVertical}
      />
    );
    if (!enabled) return list;

    return (
      <GestureDetector gesture={pan}>
        <View style={[styles.flex, wrapperStyle]} collapsable={false}>
          <GestureDetector gesture={native}>{list}</GestureDetector>
          <PawRefreshIndicator pull={pull} busy={busy} offset={refreshOffset} />
        </View>
      </GestureDetector>
    );
  });
  return Wrapped;
}

export const RefreshScrollView = withPawRefresh(ScrollView);
export const RefreshFlatList = withPawRefresh(FlatList);
export const RefreshSectionList = withPawRefresh(SectionList);

const styles = StyleSheet.create({
  flex: { flex: 1 },
  indicatorWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 20, elevation: 20 },
  bubble: {
    width: BUBBLE,
    height: BUBBLE,
    borderRadius: BUBBLE / 2,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  paw: { width: PAW, height: PAW },
  fill: { position: 'absolute', left: 0, right: 0, bottom: 0, overflow: 'hidden', justifyContent: 'flex-end' },
});

export default RefreshScrollView;
