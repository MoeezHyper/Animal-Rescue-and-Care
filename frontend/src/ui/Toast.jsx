// Lightweight toast. <ToastProvider> is mounted once in App.js.
//   const toast = useToast();
//   toast.success('Pet saved!');                 // green, 🐾
//   toast.error("Couldn't save. Try again.");    // red
//   toast.info('Reminder set for 9 AM');         // blue
//   toast.show({ message: 'Woof!', type: 'success', emoji: '🐶', duration: 2500 });
// Use for non-blocking confirmations. Keep Alert.alert for questions that need
// an answer (confirm delete, etc.). One toast at a time; a new one replaces
// the old. Tap to dismiss.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { Easing, Keyframe } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';
import { MOTION } from './tokens';
import { ReduceMotion, popIn } from './motion';

const ToastContext = createContext(null);

// Drops in from the top with a soft overshoot; lifts away when it leaves.
// Transform + opacity only (UI thread); skipped with OS Reduce Motion.
const TOAST_IN = new Keyframe({
  0: { opacity: 0, transform: [{ translateY: -28 }, { scale: 0.92 }] },
  45: { opacity: 1, easing: Easing.out(Easing.quad) },
  100: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }], easing: Easing.out(Easing.back(1.3)) },
})
  .duration(320)
  .reduceMotion(ReduceMotion.System);

const TOAST_OUT = new Keyframe({
  0: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] },
  100: { opacity: 0, transform: [{ translateY: -18 }, { scale: 0.96 }], easing: Easing.in(Easing.quad) },
})
  .duration(MOTION.duration.exit)
  .reduceMotion(ReduceMotion.System);

const ICON_POP = popIn(120);

const ICONS = { success: 'checkmark-circle', error: 'alert-circle', info: 'information-circle' };

function ToastView({ toast, onHide }) {
  const { theme, type, radius, shadow } = useTheme();
  const insets = useSafeAreaInsets();
  const tone = toast
    ? {
        success: { bg: theme.successSoft, fg: theme.success },
        error: { bg: theme.errorSoft, fg: theme.error },
        info: { bg: theme.infoSoft, fg: theme.info },
      }[toast.type] || { bg: theme.successSoft, fg: theme.success }
    : null;

  // The host stays mounted so the toast's `exiting` animation can run.
  return (
    <View pointerEvents="box-none" style={[styles.host, { top: insets.top + 8 }]}>
      {toast ? (
        <Animated.View
          key={toast.id}
          entering={TOAST_IN}
          exiting={TOAST_OUT}
          style={[styles.toast, { backgroundColor: theme.surface, borderColor: tone.bg, borderRadius: radius.lg }, shadow.lg]}
        >
          <Pressable
            onPress={onHide}
            style={styles.inner}
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            accessibilityLabel={toast.message}
            accessibilityHint="Tap to dismiss"
          >
            <View style={[styles.iconBubble, { backgroundColor: tone.bg }]}>
              <Animated.View entering={ICON_POP}>
                {toast.emoji ? (
                  <Text style={styles.emoji}>{toast.emoji}</Text>
                ) : (
                  <Ionicons name={ICONS[toast.type] || ICONS.success} size={20} color={tone.fg} />
                )}
              </Animated.View>
            </View>
            <Text style={[type.bodyStrong, styles.msg, { color: theme.text }]} numberOfLines={3}>
              {toast.message}
            </Text>
          </Pressable>
        </Animated.View>
      ) : null}
    </View>
  );
}

export function ToastProvider({ children }) {
  const [toast, setToast] = useState(null);
  const timer = useRef(null);
  const nextId = useRef(1);

  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setToast(null);
  }, []);

  const show = useCallback(
    (opts) => {
      const o = typeof opts === 'string' ? { message: opts } : opts || {};
      if (!o.message) return;
      if (timer.current) clearTimeout(timer.current);
      const id = nextId.current++;
      setToast({ id, type: o.type || 'success', message: String(o.message), emoji: o.emoji });
      timer.current = setTimeout(hide, o.duration || 2800);
    },
    [hide],
  );

  useEffect(() => () => timer.current && clearTimeout(timer.current), []);

  const api = useMemo(
    () => ({
      show,
      hide,
      success: (message, o) => show({ ...o, message, type: 'success' }),
      error: (message, o) => show({ ...o, message, type: 'error' }),
      info: (message, o) => show({ ...o, message, type: 'info' }),
    }),
    [show, hide],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <ToastView toast={toast} onHide={hide} />
    </ToastContext.Provider>
  );
}

const NOOP_TOAST = { show: () => {}, hide: () => {}, success: () => {}, error: () => {}, info: () => {} };

export const useToast = () => useContext(ToastContext) || NOOP_TOAST;

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 16, right: 16, alignItems: 'center', zIndex: 1000, elevation: 1000 },
  toast: { width: '100%', maxWidth: 480, borderWidth: 1.5 },
  inner: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14 },
  iconBubble: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  emoji: { fontSize: 18 },
  msg: { flex: 1 },
});

export default ToastProvider;
