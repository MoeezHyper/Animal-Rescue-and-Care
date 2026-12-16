// Bottom sheet for the in-app updater: version, size, what's new, and the
// Update / Later choice, then progress → Install (and the one-time "Install
// unknown apps" step). Rendered once at the app root by AppUpdateHost, as an
// absolutely positioned overlay (it sits outside the navigator, so no
// useIsFocused; Android Back is handled here).
// A required update (installed < minSupportedVersionCode) has no Later and
// can't be dismissed.
import React, { useEffect, useRef } from 'react';
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import * as WebBrowser from 'expo-web-browser';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../context/ThemeContext';
import { Button, IconButton, PawSpinner, ProgressBar, sheetIn, sheetOut } from '../ui';
import {
  cancelDownload,
  closeSheet,
  installUpdate,
  openPermissionSettings,
  snooze,
  startDownload,
} from '../services/appUpdate';
import { LARGE_DOWNLOAD_BYTES, formatMB } from '../services/appUpdateCore';

const SHEET_PHASES = ['available', 'downloading', 'verifying', 'ready', 'needsPermission'];

/** Whether the sheet is shown for this updater state. */
export const sheetVisible = (u) =>
  Boolean(u?.enabled && u.manifest && SHEET_PHASES.includes(u.phase) && (u.sheetOpen || u.mandatory));

const formatDate = (iso) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  } catch {
    return d.toISOString().slice(0, 10);
  }
};

export function UpdateSheet({ update }) {
  const { theme, type, radius, shadow } = useTheme();
  const insets = useSafeAreaInsets();
  const visible = sheetVisible(update);
  const m = update.manifest;
  const dismissible = !update.mandatory;
  const closeRef = useRef(null);
  closeRef.current = () => {
    if (dismissible) closeSheet();
  };

  useEffect(() => {
    if (!visible) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      closeRef.current?.();
      return true; // a required update keeps the sheet
    });
    return () => sub.remove();
  }, [visible]);

  if (!visible || !m) return null;

  const p = theme.pastel.sky;
  const phase = update.phase;
  const written = update.progress?.written || 0;
  const total = update.progress?.total || m.size;
  const pct = Math.floor((written / total) * 100);
  const partialPct = update.partialBytes > 0 ? Math.floor((update.partialBytes / m.size) * 100) : 0;
  const meta = [`v${m.versionName}`, formatMB(m.size), formatDate(m.publishedAt)].filter(Boolean).join(' · ');
  const err = update.error;

  let primary = null;
  let secondary = null;
  if (phase === 'available') {
    primary = (
      <Button
        title={partialPct > 0 ? 'Resume' : 'Update'}
        icon="download-outline"
        onPress={() => startDownload()}
        fullWidth
        accessibilityLabel={`${partialPct > 0 ? 'Resume downloading' : 'Download'} version ${m.versionName}`}
      />
    );
    if (dismissible) {
      secondary = <Button title="Later" variant="secondary" onPress={() => snooze()} fullWidth accessibilityLabel="Remind me later" />;
    }
  } else if (phase === 'downloading') {
    secondary = <Button title="Cancel" variant="secondary" onPress={() => cancelDownload()} fullWidth accessibilityLabel="Cancel the update download" />;
  } else if (phase === 'verifying') {
    primary = <Button title="Checking the download…" loading fullWidth onPress={() => {}} />;
  } else if (phase === 'ready') {
    primary = <Button title="Install" icon="arrow-up-circle-outline" onPress={() => installUpdate()} fullWidth accessibilityLabel={`Install version ${m.versionName}`} />;
  } else if (phase === 'needsPermission') {
    primary = <Button title="Open settings" icon="settings-outline" onPress={() => openPermissionSettings()} fullWidth accessibilityLabel="Open settings to allow installing the update" />;
  }
  if (!secondary && dismissible && phase !== 'available') {
    secondary = <Button title="Close" variant="secondary" onPress={() => closeSheet()} fullWidth accessibilityLabel="Close" />;
  }

  return (
    <Animated.View style={styles.overlay} exiting={FadeOut.duration(160)}>
      <Animated.View entering={FadeIn.duration(220)} style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]} />
      <Pressable
        style={styles.flex}
        onPress={() => closeRef.current?.()}
        accessibilityRole="button"
        accessibilityLabel={dismissible ? 'Close' : 'Required update'}
        disabled={!dismissible}
      />
      <Animated.View
        entering={sheetIn()}
        exiting={sheetOut()}
        style={[
          styles.sheet,
          {
            backgroundColor: theme.card,
            borderColor: theme.border,
            borderTopLeftRadius: radius.xl,
            borderTopRightRadius: radius.xl,
            paddingBottom: 20 + insets.bottom,
          },
          shadow.lg,
        ]}
        accessibilityViewIsModal
      >
        <View style={[styles.grabber, { backgroundColor: theme.borderStrong }]} />
        <View style={styles.header}>
          <View style={[styles.bubble, { backgroundColor: p.bg }]}>
            <Ionicons name="cloud-download-outline" size={22} color={p.fg} />
          </View>
          <View style={styles.flex}>
            <Text style={[type.h3, { color: theme.text }]} accessibilityRole="header">
              {update.mandatory ? 'Required update' : 'Update available'}
            </Text>
            <Text style={[type.small, { color: theme.textSecondary }]}>{meta}</Text>
          </View>
          {dismissible ? (
            <IconButton name="close" variant="surface" size="sm" onPress={() => closeSheet()} accessibilityLabel="Close" />
          ) : null}
        </View>

        <ScrollView style={styles.notesScroll} contentContainerStyle={styles.notesContent} bounces={false}>
          <Text style={[type.smallStrong, { color: theme.text }]}>What's new</Text>
          <Text style={[type.body, { color: theme.textSecondary }]}>
            {m.notes || 'Improvements and fixes.'}
          </Text>
          {m.notesUrl ? (
            <Button
              title="Full release notes"
              icon="open-outline"
              variant="ghost"
              size="sm"
              style={styles.link}
              onPress={() => WebBrowser.openBrowserAsync(m.notesUrl).catch(() => {})}
              accessibilityLabel="Open the full release notes"
            />
          ) : null}
        </ScrollView>

        {update.mandatory ? (
          <InfoLine icon="alert-circle-outline" color={theme.warning} text="This version is required to keep using the app." />
        ) : null}
        {m.size > LARGE_DOWNLOAD_BYTES && phase === 'available' ? (
          <InfoLine icon="wifi-outline" color={theme.textSecondary} text="Large download. Wi-Fi recommended." />
        ) : null}
        {phase === 'needsPermission' ? (
          <InfoLine
            icon="shield-checkmark-outline"
            color={p.fg}
            text="To install updates, allow Animal Rescue to install apps. You only need to do this once."
          />
        ) : null}

        {phase === 'downloading' ? (
          <View style={styles.progressBlock}>
            <View style={styles.progressRow}>
              <Text style={[type.smallStrong, styles.flex, { color: theme.text }]}>Downloading {pct}%</Text>
              <Text style={[type.caption, { color: theme.textSecondary }]}>
                {formatMB(written)} / {formatMB(total)}{' '}
              </Text>
            </View>
            <ProgressBar value={written / total} tone="sky" height={8} accessibilityLabel={`Downloading ${pct}%`} />
          </View>
        ) : null}
        {phase === 'verifying' ? (
          <View style={styles.progressRow}>
            <PawSpinner size={16} color={p.fg} />
            <Text style={[type.small, styles.flex, { color: theme.textSecondary }]}>Checking the download…</Text>
          </View>
        ) : null}

        {err ? <InfoLine icon="alert-circle-outline" color={theme.error} text={err.message} /> : null}

        <View style={styles.buttons}>
          {primary}
          {secondary}
        </View>
      </Animated.View>
    </Animated.View>
  );
}

function InfoLine({ icon, color, text }) {
  const { theme, type } = useTheme();
  return (
    <View style={styles.infoLine}>
      <Ionicons name={icon} size={16} color={color} />
      <Text style={[type.small, styles.flex, { color: theme.text }]}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 950, elevation: 950 },
  flex: { flex: 1 },
  sheet: { maxHeight: '85%', paddingHorizontal: 20, paddingTop: 10, borderWidth: 1, borderBottomWidth: 0 },
  grabber: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, marginBottom: 12 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 },
  bubble: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  notesScroll: { flexGrow: 0, maxHeight: 260 },
  notesContent: { gap: 6, paddingBottom: 4 },
  link: { alignSelf: 'flex-start', marginTop: 4 },
  infoLine: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
  progressBlock: { gap: 8, marginTop: 12 },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 },
  buttons: { gap: 10, marginTop: 16 },
});

export default UpdateSheet;
