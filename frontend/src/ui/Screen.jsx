// Safe-area aware screen container. Replaces the old
//   <ScrollView contentContainerStyle={{ padding: 20, paddingTop: 60 }}>
// pattern (the hard-coded paddingTop: 60 guessed the status-bar height).
//
//   <Screen>…</Screen>                                   scrolling, padded, safe top
//   <Screen refreshing={refreshing} onRefresh={onRefresh} pattern>…</Screen>
//   <Screen scroll={false}>…<FlatList contentContainerStyle={useScreenPadding()} /></Screen>
//   <Screen edges={['top', 'bottom']}>…</Screen>         screens outside the tab bar (auth)
//   <Screen footer={<Button title="Save" … />}>…</Screen> sticky bottom action
//
// Props
//   scroll (true)        ScrollView vs plain View
//   refreshing/onRefresh pull-to-refresh with the cute paw bubble (PawRefresh.jsx);
//                        refreshOffset moves the bubble down (default: below the safe top)
//   pattern (false)      faint paw-print background
//   padded (true)        horizontal padding = space.screen (20)
//   edges (['top'])      which safe-area edges to pad. Tab screens: ['top'] (the
//                        tab bar handles the bottom). Auth/full-screen: ['top','bottom'].
//   keyboard (true)      KeyboardAvoidingView on iOS for scroll={false} screens. Scrolling
//                        screens always make room themselves (see slidesUnderKeyboard)
//   header / footer      fixed nodes above / below the scrolling area
//                        (Android hides the footer while the keyboard is open, on iOS
//                        the keyboard simply covers it)
//   contentContainerStyle, style, scrollRef, scrollProps (passed to ScrollView)
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../context/ThemeContext';
import { PawPattern } from './Paw';
import { RefreshScrollView } from './PawRefresh';
import { useKeyboardAutoScroll } from './keyboardScroll';

// contentContainerStyle for FlatList/SectionList screens.
export function useScreenPadding({ edges = ['top'], padded = true, extraBottom = 0 } = {}) {
  const insets = useSafeAreaInsets();
  const { space } = useTheme();
  return {
    paddingHorizontal: padded ? space.screen : 0,
    paddingTop: (edges.includes('top') ? insets.top : 0) + space.md,
    paddingBottom: (edges.includes('bottom') ? insets.bottom : 0) + space.xxxl + extraBottom,
  };
}

export function Screen({
  children,
  scroll = true,
  refreshing,
  onRefresh,
  refreshOffset,
  pattern = false,
  padded = true,
  edges = ['top'],
  keyboard = true,
  header,
  footer,
  style,
  contentContainerStyle,
  scrollRef,
  scrollProps,
  testID,
}) {
  const { theme, space } = useTheme();
  const insets = useSafeAreaInsets();
  const padTop = edges.includes('top') ? insets.top : 0;
  const padBottom = edges.includes('bottom') ? insets.bottom : 0;
  const hasFixedHeader = !!header;
  // Lists (scroll={false}) pad their own content, so they run under the status bar too.
  // Both platforms draw edge-to-edge, so scrolled content would run under the
  // clock and battery icons without this backing strip.
  // A screen that paints its own background (style backgroundColor
  // 'transparent' over a gradient, e.g. Welcome) keeps it under the clock.
  const ownBackground = StyleSheet.flatten(style)?.backgroundColor === 'transparent';
  const statusBarHeight = !hasFixedHeader && !ownBackground ? (scroll ? padTop : insets.top) : 0;

  // Scroll the focused field above the keyboard and make room for it.
  const ownScrollRef = useRef(null);
  const setScrollRef = useCallback(
    (node) => {
      ownScrollRef.current = node;
      if (typeof scrollRef === 'function') scrollRef(node);
      else if (scrollRef) scrollRef.current = node;
    },
    [scrollRef],
  );
  const keyboardPad = useKeyboardAutoScroll(ownScrollRef, { enabled: scroll });

  // iOS: the keyboard slides over the page while the page scrolls the focused
  // field into view. Shrinking the page instead cut it off at once and left a
  // blank gap until the keyboard had arrived. (ScrollView's own
  // automaticallyAdjustKeyboardInsets is no use here: when a field with a Done
  // bar closes the keyboard, it scrolls the page up by the keyboard's height.)
  const slidesUnderKeyboard = Platform.OS === 'ios' && scroll;

  // The footer is pinned to the bottom of the screen. While the keyboard is
  // open it would ride up on top of it and cover the field being typed in,
  // so it steps aside until the keyboard closes.
  const [keyboardOpen, setKeyboardOpen] = useState(() => !!Keyboard.isVisible?.());
  useEffect(() => {
    if (!footer || slidesUnderKeyboard) return undefined;
    const showEvt = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvt = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const subs = [
      Keyboard.addListener(showEvt, () => setKeyboardOpen(true)),
      Keyboard.addListener(hideEvt, () => setKeyboardOpen(false)),
    ];
    return () => subs.forEach((sub) => sub.remove());
  }, [!!footer, slidesUnderKeyboard]); // eslint-disable-line react-hooks/exhaustive-deps
  const showFooter = !!footer && (slidesUnderKeyboard || !keyboardOpen);

  const ScrollComp = onRefresh ? RefreshScrollView : ScrollView;
  const refreshProps = onRefresh
    ? { refreshing: !!refreshing, onRefresh, refreshOffset: refreshOffset ?? (hasFixedHeader ? 0 : padTop) }
    : null;
  const content = scroll ? (
    <ScrollComp
      ref={setScrollRef}
      {...refreshProps}
      style={styles.flex}
      contentContainerStyle={[
        {
          paddingHorizontal: padded ? space.screen : 0,
          paddingTop: hasFixedHeader ? space.sm : padTop + space.md,
          paddingBottom: showFooter ? space.lg : padBottom + space.xxxl,
          flexGrow: 1,
        },
        contentContainerStyle,
        // Room to scroll the last fields above the keyboard (Android), on top
        // of whatever bottom padding the screen asked for.
        keyboardPad > 0 && !slidesUnderKeyboard
          ? {
              paddingBottom:
                (StyleSheet.flatten(contentContainerStyle)?.paddingBottom ?? (showFooter ? space.lg : padBottom + space.xxxl)) +
                keyboardPad,
            }
          : null,
      ]}
      keyboardShouldPersistTaps="handled"
      contentInset={slidesUnderKeyboard ? { bottom: keyboardPad } : undefined}
      showsVerticalScrollIndicator={false}
      {...scrollProps}
    >
      {children}
    </ScrollComp>
  ) : (
    <View
      style={[
        styles.flex,
        { paddingTop: hasFixedHeader ? 0 : padTop, paddingHorizontal: padded ? space.screen : 0 },
        contentContainerStyle,
      ]}
    >
      {children}
    </View>
  );

  const body = (
    <>
      {header ? <View style={{ paddingTop: padTop + space.sm, paddingHorizontal: padded ? space.screen : 0 }}>{header}</View> : null}
      {content}
      {statusBarHeight > 0 ? (
        // Scrolled content would otherwise show through the clock and battery icons.
        <View
          pointerEvents="none"
          style={[styles.statusBar, { height: statusBarHeight, backgroundColor: theme.background }]}
        />
      ) : null}
      {showFooter ? (
        <View
          style={[
            styles.footer,
            {
              paddingHorizontal: space.screen,
              paddingBottom: padBottom + space.md,
              backgroundColor: theme.background,
              borderTopColor: theme.border,
            },
          ]}
        >
          {footer}
        </View>
      ) : null}
    </>
  );

  return (
    <View style={[styles.flex, { backgroundColor: theme.background }, style]} testID={testID}>
      {pattern ? <PawPattern color={theme.pattern} opacity={0.045} /> : null}
      {keyboard && Platform.OS === 'ios' && !scroll ? (
        <KeyboardAvoidingView behavior="padding" style={styles.flex}>
          {body}
        </KeyboardAvoidingView>
      ) : (
        body
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  statusBar: { position: 'absolute', top: 0, left: 0, right: 0 },
  footer: { paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
});

export default Screen;
