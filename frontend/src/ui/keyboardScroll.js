// Keeps the focused text field visible above the keyboard.
//
//   const keyboardPad = useKeyboardAutoScroll(scrollRef);
//   <ScrollView ref={scrollRef} contentContainerStyle={{ paddingBottom: base + keyboardPad }} />
//
// When the keyboard opens, or focus moves to another field while it is open
// (our <Input> calls notifyInputFocused), the scroll view scrolls just enough
// to show the field above the keyboard. Fields that are already visible don't
// move. The returned number is how much of the page the keyboard covers, so
// the last fields can still scroll above it: Screen adds it as bottom padding
// on Android and as a content inset on iOS. Screen uses this for every
// scrolling screen.
import { useEffect, useRef, useState } from 'react';
import { Keyboard, Platform, TextInput } from 'react-native';

const MARGIN = 32; // gap between the field and the keyboard (room for the box edge and an error line)
const focusListeners = new Set();

// For a KeyboardAvoidingView around a scrolling <Screen>: only Android needs it.
// On iOS the keyboard slides over the page and the page scrolls along with it.
export const PAGE_AVOIDS_KEYBOARD = Platform.OS !== 'ios';

// Called by ui/Input on focus so a field picked while the keyboard is
// already open is scrolled into view too.
export function notifyInputFocused() {
  focusListeners.forEach((fn) => fn());
}

// Screen coordinates, the same space as the keyboard's screenY. On Android
// measureInWindow starts below the status bar, so it was about 45 points
// off from the keyboard position and fields stopped right at its edge;
// measure()'s pageX/pageY are taken from the top of the screen.
function measureOnScreen(node, cb) {
  if (typeof node?.measure !== 'function') return false;
  node.measure((x, y, w, h, px, py) => cb(px, py, w, h));
  return true;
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
      if (kbY == null || !sv || !input) return;
      measureOnScreen(sv, (sx, sy, sw, sh) => {
        measureOnScreen(input, (ix, iy, iw, ih) => {
          // Only fields inside this scroll view (other tabs stay mounted
          // off to the side, so check left and right edges too).
          if (ix < sx - 1 || ix + iw > sx + sw + 1 || iy < sy - ih || iy > sy + sh + 4000) return;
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
      if (sv) measureOnScreen(sv, (sx, sy, sw, sh) => setPad(Math.max(0, Math.round(sy + sh - kbY))));
      // Give the extra room a moment to lay out before scrolling into it.
      later(Platform.OS === 'android' ? 90 : 30);
    };
    const onHide = () => {
      keyboardY.current = null;
      clearTimeout(timer);
      const sv = Platform.OS === 'ios' ? scrollViewOf(scrollRef?.current) : null;
      const inner = sv?.getInnerViewRef?.();
      if (!inner) {
        setPad(0);
        return;
      }
      // iOS: a page scrolled into the extra room first glides back to its own
      // end, otherwise it would jump there when the room is taken away.
      measureOnScreen(sv, (sx, sy, sw, sh) => {
        measureOnScreen(inner, (ix, iy, iw, ih) => {
          const end = Math.max(0, ih - sh);
          if (sy - iy <= end + 1) {
            setPad(0);
            return;
          }
          sv.scrollTo({ y: end, animated: true });
          timer = setTimeout(() => setPad(0), 400);
        });
      });
    };
    const onFocus = () => {
      if (keyboardY.current != null) later(60);
    };

    // iOS announces the keyboard before it moves, so the page can move with it.
    const [showEvt, hideEvt] = Platform.OS === 'ios' ? ['keyboardWillShow', 'keyboardWillHide'] : ['keyboardDidShow', 'keyboardDidHide'];
    const subs = [Keyboard.addListener(showEvt, onShow), Keyboard.addListener(hideEvt, onHide)];
    focusListeners.add(onFocus);
    return () => {
      clearTimeout(timer);
      subs.forEach((s) => s.remove());
      focusListeners.delete(onFocus);
    };
  }, [enabled, scrollRef]);

  return pad;
}
