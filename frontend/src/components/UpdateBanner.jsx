// Small floating card at the top of the app for the in-app updater
// (services/appUpdate.js): "Update available", download progress, "ready to
// install", the one-time install permission, and download / install errors.
// Non-blocking: it never shifts the screen and can always be hidden (except
// for a required update, which the sheet handles).
import React from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../context/ThemeContext';
import { Button, Card, IconButton, PawSpinner, ProgressBar, exitFade, fadeIn } from '../ui';
import {
  cancelDownload,
  dismissError,
  hideBanner,
  installUpdate,
  openPermissionSettings,
  openSheet,
  snooze,
  startDownload,
} from '../services/appUpdate';
import { formatMB } from '../services/appUpdateCore';

/** Which banner (if any) the current updater state shows. */
export const bannerKind = (u) => {
  if (!u?.enabled || u.sheetOpen || u.bannerHidden) return null;
  // A required update is handled entirely by the (non-dismissible) sheet.
  if (u.mandatory && u.manifest && u.phase !== 'installing') return null;
  if (u.error && u.phase !== 'installing') return 'error';
  switch (u.phase) {
    case 'available':
      return u.snoozed || u.mandatory ? null : 'available';
    case 'downloading':
    case 'verifying':
    case 'ready':
    case 'needsPermission':
      return u.phase;
    default:
      return null;
  }
};

export function UpdateBanner({ update }) {
  const { theme, type } = useTheme();
  const insets = useSafeAreaInsets();
  const kind = bannerKind(update);
  const m = update.manifest;
  const p = theme.pastel.sky;

  let icon = 'cloud-download-outline';
  let title = '';
  let subtitle = '';
  let actions = null;
  let showProgress = false;
  let closeLabel = 'Hide';
  let onClose = hideBanner;

  if (kind === 'available' && m) {
    const pct = update.partialBytes > 0 ? Math.floor((update.partialBytes / m.size) * 100) : 0;
    title = `Update available · v${m.versionName}`;
    subtitle = pct > 0 ? `${formatMB(m.size)} · paused at ${pct}%` : formatMB(m.size);
    closeLabel = 'Later';
    onClose = snooze;
    actions = (
      <>
        <Button title="What's new" size="sm" variant="secondary" onPress={openSheet} accessibilityLabel={`What's new in version ${m.versionName}`} />
        <Button title={pct > 0 ? 'Resume' : 'Update'} icon="download-outline" size="sm" onPress={startDownload} accessibilityLabel={`${pct > 0 ? 'Resume downloading' : 'Download'} version ${m.versionName}`} />
      </>
    );
  } else if (kind === 'downloading' && m) {
    const written = update.progress?.written || 0;
    const total = update.progress?.total || m.size;
    const pct = Math.floor((written / total) * 100);
    title = `Downloading update ${pct}%`;
    subtitle = `${formatMB(written)} / ${formatMB(total)}`;
    showProgress = true;
    actions = (
      <Button title="Cancel" size="sm" variant="secondary" onPress={() => cancelDownload()} accessibilityLabel="Cancel the update download" />
    );
  } else if (kind === 'verifying') {
    icon = null;
    title = 'Checking the download…';
    subtitle = m ? `v${m.versionName}` : '';
  } else if (kind === 'ready' && m) {
    icon = 'checkmark-circle-outline';
    title = 'Update ready to install';
    subtitle = `v${m.versionName}`;
    actions = <Button title="Install" icon="arrow-up-circle-outline" size="sm" onPress={installUpdate} accessibilityLabel={`Install version ${m.versionName}`} />;
  } else if (kind === 'needsPermission') {
    icon = 'shield-checkmark-outline';
    title = 'Allow installs to finish updating';
    subtitle = 'You only need to do this once.';
    actions = <Button title="Open settings" icon="settings-outline" size="sm" onPress={openPermissionSettings} accessibilityLabel="Open settings to allow installing the update" />;
  } else if (kind === 'error') {
    const e = update.error;
    icon = 'alert-circle-outline';
    title = 'Update problem';
    subtitle = e.message;
    closeLabel = 'Dismiss';
    onClose = dismissError;
    const retry = update.phase === 'ready' || update.phase === 'needsPermission' ? installUpdate : startDownload;
    if (e.kind === 'signatureMismatch' && m?.notesUrl) {
      actions = <Button title="Release page" icon="open-outline" size="sm" variant="secondary" onPress={() => Linking.openURL(m.notesUrl).catch(() => {})} accessibilityLabel="Open the release page" />;
    } else if (e.kind === 'permissionDenied') {
      actions = <Button title="Open settings" icon="settings-outline" size="sm" onPress={openPermissionSettings} accessibilityLabel="Open settings to allow installing the update" />;
    } else if (e.retryable && m) {
      actions = <Button title={update.phase === 'ready' ? 'Install' : 'Retry'} icon="refresh" size="sm" variant="secondary" onPress={() => { dismissError(); retry(); }} accessibilityLabel={update.phase === 'ready' ? 'Install the update' : 'Retry the update'} />;
    }
  }

  return (
    <View pointerEvents="box-none" style={[styles.host, { top: insets.top + 8 }]}>
      {kind && title ? (
        <Animated.View key={kind} entering={fadeIn(0, 220)} exiting={exitFade()} style={styles.wrap} accessibilityLiveRegion="polite">
          <Card tint="sky" padding={12} style={styles.card}>
            <View style={styles.row}>
              {icon ? (
                <Ionicons name={icon} size={22} color={kind === 'error' ? theme.error : p.fg} />
              ) : (
                <PawSpinner size={18} color={p.fg} />
              )}
              <View style={styles.flex}>
                <Text style={[type.smallStrong, { color: kind === 'error' ? theme.error : p.fg }]} numberOfLines={1}>
                  {title}
                </Text>
                {subtitle ? (
                  <Text style={[type.caption, { color: theme.text }]} numberOfLines={kind === 'error' ? 4 : 2}>
                    {subtitle}
                  </Text>
                ) : null}
              </View>
              {kind !== 'verifying' ? (
                <IconButton name="close" size="sm" variant="ghost" color={p.fg} onPress={onClose} accessibilityLabel={closeLabel} />
              ) : null}
            </View>
            {showProgress ? (
              <ProgressBar
                value={(update.progress?.written || 0) / (update.progress?.total || 1)}
                tone="sky"
                height={6}
                style={styles.progress}
                accessibilityLabel={title}
              />
            ) : null}
            {actions ? <View style={styles.actions}>{actions}</View> : null}
          </Card>
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 16, right: 16, zIndex: 900, elevation: 900 },
  wrap: { width: '100%' },
  card: { marginVertical: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  flex: { flex: 1 },
  progress: { marginTop: 10 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginTop: 10 },
});

export default UpdateBanner;
