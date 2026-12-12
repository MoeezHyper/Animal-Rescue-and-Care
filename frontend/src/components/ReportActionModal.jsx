import React, { useContext, useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, Pressable, Alert, KeyboardAvoidingView, ScrollView, BackHandler, Keyboard, Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { FadeIn, FadeOut, SlideInDown, ZoomIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useIsFocused } from '@react-navigation/native';
import { BottomTabBarHeightContext } from '@react-navigation/bottom-tabs';
import { useTheme } from '../context/ThemeContext';
import { reportApi } from '../api/index';
import { Button, Badge, Input, AnimatedPressable, usePressScale } from '../ui';
import { TRANSITIONS, noteRequired, transitionLabel } from '../utils/streetReports';
import { KEYBOARD_BEHAVIOR, errorMessage, useMountedRef } from '../utils/screenHelpers';
import { invalidateReportQueries } from '../utils/queryKeys';

/**
 * Bottom-sheet overlay rendered inside the screen instead of an RN <Modal>.
 * In dev builds, hardware-keyboard keys typed into a TextInput inside a Modal
 * also reach the dev-menu shortcut handler ("r" "r" reloads the app); a plain
 * overlay View keeps key events with the focused TextInput.
 * Render it as the last child of a full-screen container. Android back and a
 * tap on the backdrop call onRequestClose.
 * The scrim fades in and the sheet springs up (Reanimated, UI thread); the
 * whole overlay fades out when it closes.
 */
export function SheetOverlay({ visible, onRequestClose, children }) {
  const { theme } = useTheme();
  const closeRef = useRef(onRequestClose);
  // Tab screens stay mounted in the background; only handle Back while this screen is focused.
  const focused = useIsFocused();
  useEffect(() => { closeRef.current = onRequestClose; }, [onRequestClose]);

  useEffect(() => {
    if (!visible || !focused) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      closeRef.current?.();
      return true;
    });
    return () => sub.remove();
  }, [visible, focused]);

  if (!visible) return null;

  return (
    <Animated.View style={styles.overlay} exiting={FadeOut.duration(160)}>
      <Animated.View
        entering={FadeIn.duration(220)}
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]}
      />
      <KeyboardAvoidingView behavior={KEYBOARD_BEHAVIOR} style={styles.overlayInner}>
        <Pressable
          style={styles.flex}
          onPress={() => closeRef.current?.()}
          accessibilityRole="button"
          accessibilityLabel="Close"
        />
        <Animated.View
          entering={SlideInDown.springify().damping(20).stiffness(190)}
          style={styles.sheetWrap}
        >
          {children}
        </Animated.View>
      </KeyboardAvoidingView>
    </Animated.View>
  );
}

// True while the software keyboard is shown.
function useKeyboardOpen() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const showEvt = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvt = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const show = Keyboard.addListener(showEvt, () => setOpen(true));
    const hide = Keyboard.addListener(hideEvt, () => setOpen(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return open;
}

const STATUS_ICON = {
  pending: 'time-outline',
  in_progress: 'medkit-outline',
  resolved: 'checkmark-done-outline',
  closed: 'archive-outline',
};

// One selectable status transition (radio-style row with a springy press).
function StatusOption({ label, status, selected, onPress }) {
  const { theme, type, radius } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.97);
  const tone = theme.status[status] || { bg: theme.primaryLight, fg: theme.primary };
  return (
    <AnimatedPressable
      onPress={onPress}
      {...handlers}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, selected }}
      accessibilityLabel={label}
      style={[
        styles.option,
        {
          borderRadius: radius.md,
          borderColor: selected ? tone.fg : theme.border,
          backgroundColor: selected ? tone.bg : theme.surface,
        },
        animatedStyle,
      ]}
    >
      <View style={[styles.optionIcon, { backgroundColor: selected ? theme.surface : tone.bg }]}>
        <Ionicons name={STATUS_ICON[status] || 'ellipse-outline'} size={18} color={tone.fg} />
      </View>
      <Text style={[type.bodyStrong, styles.flex, { color: selected ? tone.fg : theme.text }]}>{label}</Text>
      <View style={[styles.radio, { borderColor: selected ? tone.fg : theme.borderStrong }]}>
        {selected ? (
          <Animated.View entering={ZoomIn.springify().damping(14)} style={[styles.radioDot, { backgroundColor: tone.fg }]} />
        ) : null}
      </View>
    </AnimatedPressable>
  );
}

/**
 * Bottom-sheet for rescue coordination on one street report.
 * mode: 'status' (staff: change status + optional note) or 'note' (just add a note).
 * onDone(updatedReport | null) is called after a successful write.
 * Render it as the last child of the screen's root View.
 * bottomInset: pad the sheet for the bottom safe area. Defaults to true only
 * outside a tab navigator — inside one, the tab bar is laid out below the
 * screen and already covers that inset.
 */
export default function ReportActionModal({ visible, report, mode = 'status', onClose, onDone, bottomInset }) {
  const { theme, type, radius, space } = useTheme();
  const insets = useSafeAreaInsets();
  const tabBarHeight = useContext(BottomTabBarHeightContext);
  const keyboardOpen = useKeyboardOpen();
  const padInset = (bottomInset ?? tabBarHeight === undefined) && !keyboardOpen;
  const [target, setTarget] = useState(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const mounted = useMountedRef();

  useEffect(() => {
    if (visible) { setTarget(null); setNote(''); }
  }, [visible, report?.id, mode]);

  if (!report) return null;
  const options = mode === 'status' ? TRANSITIONS[report.status] || [] : [];
  const needsNote = target && noteRequired(report.status, target);
  const isStatus = mode === 'status';

  const submit = async () => {
    if (inFlight.current) return;
    const text = note.trim();
    if (mode === 'status') {
      if (!target) return Alert.alert('Choose a status', 'Select what happened with this case.');
      if (needsNote && !text) return Alert.alert('Note required', 'Please explain the reason in the note.');
    } else if (!text) {
      return Alert.alert('Empty note', 'Write a short update first.');
    }
    inFlight.current = true;
    setSaving(true);
    try {
      if (mode === 'status') {
        const res = await reportApi.updateStatus(report.id, { status: target, note: text || undefined });
        invalidateReportQueries();
        onDone?.(res.data?.report || null);
      } else {
        await reportApi.addNote(report.id, text);
        invalidateReportQueries();
        onDone?.(null);
      }
      onClose?.();
    } catch (err) {
      Alert.alert('Could not save', errorMessage(err));
    } finally {
      inFlight.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  // Don't drop the sheet half-way through a save.
  const close = () => { if (!inFlight.current) onClose?.(); };

  return (
    <SheetOverlay visible={visible} onRequestClose={close}>
      <View
        style={[
          styles.sheet,
          {
            backgroundColor: theme.card,
            borderColor: theme.border,
            borderTopLeftRadius: radius.xl,
            borderTopRightRadius: radius.xl,
            // The keyboard (KeyboardAvoidingView) already lifts the sheet past the inset.
            paddingBottom: space.xl + (padInset ? insets.bottom : 0),
          },
        ]}
      >
        <View style={[styles.handle, { backgroundColor: theme.borderStrong }]} />
        <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          <View style={styles.headerRow}>
            <View style={[styles.headerIcon, { backgroundColor: isStatus ? theme.pastel.sky.bg : theme.pastel.butter.bg, borderRadius: radius.md }]}>
              <Ionicons
                name={isStatus ? 'swap-horizontal' : 'chatbubble-ellipses-outline'}
                size={22}
                color={isStatus ? theme.pastel.sky.fg : theme.pastel.butter.fg}
              />
            </View>
            <View style={styles.flex}>
              <Text style={[type.h3, { color: theme.text }]} accessibilityRole="header">
                {isStatus ? 'Update Case' : 'Add Note'}
              </Text>
              <View style={styles.subRow}>
                <Ionicons name="pricetag-outline" size={13} color={theme.textMuted} />
                <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>
                  {report.report_number}
                </Text>
              </View>
            </View>
            <Badge status={report.status} />
          </View>

          {isStatus && (
            options.length ? (
              <View style={styles.options} accessibilityRole="radiogroup">
                <Text style={[type.smallStrong, { color: theme.textSecondary }]}>What happened?</Text>
                {options.map((s) => (
                  <StatusOption
                    key={s}
                    status={s}
                    label={transitionLabel(report.status, s)}
                    selected={target === s}
                    onPress={() => setTarget(s)}
                  />
                ))}
              </View>
            ) : (
              <View style={[styles.closedBox, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
                <Ionicons name="lock-closed-outline" size={16} color={theme.textSecondary} />
                <Text style={[type.small, styles.flex, { color: theme.textSecondary }]}>
                  This case is closed — no further status changes.
                </Text>
              </View>
            )
          )}

          <Input
            label={mode === 'note' ? 'Coordination note' : needsNote ? 'Reason (required)' : 'Note (optional)'}
            value={note}
            onChangeText={setNote}
            placeholder={mode === 'note' ? 'e.g. Team dispatched, ETA 15 min' : 'What happened? e.g. Animal taken to shelter'}
            multiline
            numberOfLines={4}
            maxLength={1000}
            autoCapitalize="sentences"
            hint={needsNote ? `A short reason is required for this change · ${note.length}/1000` : `${note.length}/1000`}
            style={styles.input}
          />

          <View style={styles.actions}>
            <Button title="Cancel" variant="secondary" onPress={close} disabled={saving} style={styles.flex} />
            <Button
              title={isStatus ? 'Update' : 'Add Note'}
              icon={isStatus ? 'checkmark-circle' : 'send'}
              onPress={submit}
              loading={saving}
              disabled={isStatus && !options.length}
              style={styles.flex}
            />
          </View>
        </ScrollView>
      </View>
    </SheetOverlay>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 1000, elevation: 1000 },
  overlayInner: { flex: 1 },
  sheetWrap: { maxHeight: '85%' },
  sheet: { paddingHorizontal: 20, paddingTop: 10, borderWidth: 1, borderBottomWidth: 0, flexShrink: 1 },
  handle: { width: 40, height: 5, borderRadius: 3, alignSelf: 'center', marginBottom: 14 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  headerIcon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  subRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  options: { gap: 8, marginTop: 18, marginBottom: 4 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1.5, paddingVertical: 10, paddingHorizontal: 12 },
  optionIcon: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 10, height: 10, borderRadius: 5 },
  closedBox: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, marginTop: 16 },
  input: { marginTop: 16, marginBottom: 4 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 12 },
});
