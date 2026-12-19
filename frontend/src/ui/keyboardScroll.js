// Keeps the focused text field visible above the keyboard.
//
//   const keyboardPad = useKeyboardAutoScroll(scrollRef);
//   <ScrollView ref={scrollRef} contentContainerStyle={{ paddingBottom: base + keyboardPad }} />
//
// When the keyboard opens, or focus moves to another field while it is open
// (our <Input> calls notifyInputFocused), the scroll view scrolls just enough
// to show the field above the keyboard. Fields that are already visible don't
// move. On Android (edge-to-edge, so the window may not shrink) the returned
// padding lets the last fields scroll above the keyboard. Screen uses this
// for every scrolling screen.
import { useEffect, useRef, useState } from 'react';
import { Keyboard, Platform, TextInput } from 'react-native';

const MARGIN = 24; // gap between the field and the keyboard
const focusListeners = new Set();

// Called by ui/Input on focus so a field picked while the keyboard is
// already open is scrolled into view too.
export function notifyInputFocused() {
  focusListeners.forEach((fn) => fn());
}

// FlatList / SectionList refs hand out their inner ScrollView.
function scrollViewOf(ref) {
  if (!ref) return null;
  if (typeof ref.scrollResponderScrollNativeHandleToKeyboard === 'function') return ref;
  const inner = ref.getScrollResponder?.() || ref.getNativeScrollRef?.();
  return inner && typeof inner.scrollResponderScrollNativeHandleToKeyboard === 'function' ? inner : null;
}

export function useKeyboardAutoScroll(scrollRef, { enabled = true } = {}) {
  const [pad, setPad] = useState(0);
  const keyboardY = useRef(null); // keyboard top (screen coordinates) while open

  useEffect(() => {
    if (!enabled) return undefined;
    let timer;

    const reveal = () => {
      const kbY = keyboardY.current;
      const sv = scrollViewOf(scrollRef?.current);
      const input = TextInput.State.currentlyFocusedInput?.();
      if (kbY == null || !sv || !input?.measureInWindow || typeof sv.measureInWindow !== 'function') return;
      sv.measureInWindow((sx, sy, sw, sh) => {
        input.measureInWindow((ix, iy, iw, ih) => {
          // Only fields inside this scroll view.
          if (ix < sx - 1 || iy < sy - ih || iy > sy + sh + 4000) return;
          const visibleBottom = Math.min(kbY, sy + sh) - MARGIN;
          if (iy + ih <= visibleBottom && iy >= sy) return; // already in view
          // Scrolls so the field's bottom sits MARGIN above the keyboard;
          // `sy` accounts for anything above the scroll view.
          sv.scrollResponderScrollNativeHandleToKeyboard(input, sy + MARGIN, true);
        });
      });
    };

    const later = (ms) => {
      clearTimeout(timer);
      timer = setTimeout(reveal, ms);
    };

    const onShow = (e) => {
      const kbY = e?.endCoordinates?.screenY;
      if (kbY == null) return;
      keyboardY.current = kbY;
      const sv = scrollViewOf(scrollRef?.current);
      if (Platform.OS === 'android' && sv?.measureInWindow) {
        sv.measureInWindow((sx, sy, sw, sh) => setPad(Math.max(0, Math.round(sy + sh - kbY))));
      }
      // Give the extra padding (Android) / KeyboardAvoidingView (iOS) a frame to lay out.
      later(Platform.OS === 'android' ? 90 : 30);
    };
    const onHide = () => {
      keyboardY.current = null;
      setPad(0);
    };
    const onFocus = () => {
      if (keyboardY.current != null) later(60);
    };

    const subs = [Keyboard.addListener('keyboardDidShow', onShow), Keyboard.addListener('keyboardDidHide', onHide)];
    focusListeners.add(onFocus);
    return () => {
      clearTimeout(timer);
      subs.forEach((s) => s.remove());
      focusListeners.delete(onFocus);
    };
  }, [enabled, scrollRef]);

  return pad;
}
