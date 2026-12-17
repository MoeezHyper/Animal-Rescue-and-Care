// Dev-only: runs every on-device AI pipeline over the bundled fixtures
// (src/ondevice/__fixtures__) and compares the results with expected.json:
// image + audio cases with the server's own output (app.py, original models),
// document cases with recorded on-device OCR output run through the server's
// parser (plus a server-parity note). No network or backend needed.
//
// Registered as route "OnDeviceSelfTest" in __DEV__ builds only. Progress is
// also logged for `adb logcat`:
//   ONDEVICE_CASE {"id":…,"pass":true,"ms":…}
//   ONDEVICE_SELFTEST: <passed>/<total>
// Pass { autorun: true } as a route param to start immediately.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Asset } from 'expo-asset';
import { useTheme } from '../../context/ThemeContext';
import { AppText, Badge, Button, Card, Screen, ScreenHeader } from '../../ui';
import {
  detectAudioSpecies,
  detectBreed,
  detectEmotion,
  detectEyeDisease,
  detectImageSpecies,
  extractDocument,
  isOnDeviceAvailable,
} from '../../ondevice';
import { describeReferences, planCases, runSelfTest } from '../../ondevice/selfTest';
import * as FixturesModule from '../../ondevice/__fixtures__';
import EXPECTED from '../../ondevice/__fixtures__/expected.json';

const FIXTURES = (() => {
  const mod = FixturesModule && FixturesModule.default !== undefined ? FixturesModule.default : FixturesModule;
  if (Array.isArray(mod)) return mod;
  if (mod && Array.isArray(mod.FIXTURES)) return mod.FIXTURES;
  if (mod && Array.isArray(mod.fixtures)) return mod.fixtures;
  return [];
})();

// One row per check: expected.json may run a fixture through several calls
// (e.g. a dog photo through breed/dog, breed/any and breed/cat).
// Documents and audio first: they are quick, the photo models are slow on an emulator.
const KIND_ORDER = ['ocr', 'emotion', 'gate', 'eye', 'breed'];
const CASES = planCases(FIXTURES, EXPECTED)
  .map((c, i) => ({ c, i }))
  .sort((a, b) => KIND_ORDER.indexOf(a.c.kind) - KIND_ORDER.indexOf(b.c.kind) || a.i - b.i)
  .map(({ c }) => c);

const API = {
  detectBreed,
  detectEyeDisease,
  detectEmotion,
  extractDocument,
  detectImageSpecies,
  detectAudioSpecies,
};

const STATUS_BADGE = {
  pending: { status: 'pending', label: 'WAITING' },
  running: { status: 'in_progress', label: 'RUNNING' },
  pass: { status: 'completed', label: 'PASS' },
  fail: { status: 'failed', label: 'FAIL' },
};

const KIND_ICON = { breed: '🐾', eye: '👁️', emotion: '🎙️', ocr: '📄', gate: '🚦' };

// console.log reaches `adb logcat` (ReactNativeJS tag) in dev and release. The iOS emulator has
// no such log, so its test build (ios-ipa.yml) also posts each line to a listener on the PC.
const LOG_URL = process.env.EXPO_PUBLIC_SELFTEST_LOG_URL;
function report(line) {
  console.log(line);
  if (LOG_URL) fetch(LOG_URL, { method: 'POST', body: line }).catch(() => {});
}

/** Copy a bundled fixture to a local file and return its file:// URI. */
async function resolveFixtureUri(fixture) {
  const asset = Asset.fromModule(fixture.asset);
  await asset.downloadAsync();
  const uri = asset.localUri || asset.uri;
  if (!uri) throw new Error(`Fixture ${fixture.key || fixture.id} has no local file`);
  return uri;
}

const initialRows = () =>
  CASES.map((c) => ({ id: c.id, kind: c.kind, species: c.species, status: 'pending', problems: [] }));

export default function OnDeviceSelfTestScreen({ route }) {
  const { theme, type, space } = useTheme();
  const [rows, setRows] = useState(initialRows);
  const [running, setRunning] = useState(false);
  const [summary, setSummary] = useState(null);
  const mounted = useRef(true);
  const available = isOnDeviceAvailable();

  useEffect(() => () => {
    mounted.current = false;
  }, []);

  const runAll = useCallback(async () => {
    if (running) return;
    setRunning(true);
    setSummary(null);
    setRows(initialRows());
    const startedAt = Date.now();
    try {
      const out = await runSelfTest({
        cases: CASES,
        api: API,
        resolveUri: resolveFixtureUri,
        onUpdate: (index, row) => {
          if (!mounted.current) return;
          setRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...row } : r)));
        },
        log: report,
      });
      if (mounted.current) setSummary({ ...out, seconds: Math.round((Date.now() - startedAt) / 100) / 10 });
    } catch (e) {
      report(`ONDEVICE_SELFTEST: 0/${CASES.length} (crashed: ${e && e.message})`);
      if (mounted.current) setSummary({ passed: 0, total: CASES.length, error: e && e.message });
    } finally {
      if (mounted.current) setRunning(false);
    }
  }, [running]);

  // Tap a row to run only that check.
  const runOne = useCallback(async (index) => {
    if (running) return;
    setRunning(true);
    const update = (row) => {
      if (mounted.current) setRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...row } : r)));
    };
    try {
      await runSelfTest({
        cases: [CASES[index]],
        api: API,
        resolveUri: resolveFixtureUri,
        onUpdate: (_, row) => update(row),
        log: report,
      });
    } catch (e) {
      update({ status: 'fail', problems: [(e && e.message) || String(e)] });
    } finally {
      if (mounted.current) setRunning(false);
    }
  }, [running]);

  const autorun = !!route?.params?.autorun;
  useEffect(() => {
    if (autorun) runAll();
    // Only on mount: re-running is manual.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const allPassed = summary && !summary.error && summary.passed === summary.total;

  return (
    <Screen>
      <ScreenHeader
        title="On-device self-test"
        icon="hardware-chip-outline"
        tone="lavender"
        subtitle="Runs every AI model on this phone against known answers"
      />

      <Card tint={summary ? (allPassed ? 'mint' : 'rose') : 'lavender'}>
        <AppText variant="title">
          {summary
            ? `${summary.passed} of ${summary.total} cases passed`
            : `${CASES.length} test case${CASES.length === 1 ? '' : 's'} ready`}
        </AppText>
        <AppText variant="small" color="textSecondary" style={{ marginTop: space.xs }}>
          {available
            ? `On-device AI module found. ${describeReferences(EXPECTED)}`
            : 'On-device AI is not available in this build (Expo Go or web), so every case will fail.'}
        </AppText>
        {summary?.seconds != null ? (
          <AppText variant="caption" color="textMuted" style={{ marginTop: space.xs }}>
            Finished in {summary.seconds} s
            {summary.serverSame && summary.serverSame.compared
              ? ` · server parity ${summary.serverSame.same}/${summary.serverSame.compared}`
              : ''}{' '}
          </AppText>
        ) : null}
        {summary?.error ? (
          <AppText variant="caption" color="error" style={{ marginTop: space.xs }}>
            {summary.error}
          </AppText>
        ) : null}
        <Button
          title={running ? 'Running…' : summary ? 'Run again' : 'Run all'}
          icon="play"
          onPress={runAll}
          loading={running}
          disabled={!CASES.length}
          style={{ marginTop: space.md }}
          fullWidth
        />
      </Card>

      {rows.map((row, index) => {
        const badge = STATUS_BADGE[row.status] || STATUS_BADGE.pending;
        return (
          <Card key={row.id} padding={space.md} onPress={() => runOne(index)}>
            <View style={styles.rowHeader}>
              <Text style={[type.title, styles.rowTitle, { color: theme.text }]} numberOfLines={1}>
                {KIND_ICON[row.kind] || '•'} {row.id}
              </Text>
              <Badge label={badge.label} status={badge.status} size="sm" />
            </View>
            <AppText variant="caption" color="textSecondary">
              {row.kind}
              {row.species ? ` · ${row.species}` : ''}
              {row.ms != null ? ` · ${row.ms} ms` : ''}
              {row.server ? ` · ${row.server.same ? '✓' : '≠'} ${row.server.detail}` : ''}{' '}
            </AppText>
            {row.summary ? (
              <AppText variant="small" style={{ marginTop: space.xs }}>
                {row.summary}
              </AppText>
            ) : null}
            {row.status === 'fail'
              ? row.problems.slice(0, 4).map((p) => (
                <AppText key={p} variant="caption" color="error" style={{ marginTop: space.xxs }}>
                  {p}
                </AppText>
              ))
              : null}
            {row.warnings && row.warnings.length
              ? row.warnings.slice(0, 3).map((w) => (
                <AppText key={`w-${w}`} variant="caption" color="textMuted" style={{ marginTop: space.xxs }}>
                  Note: {w}
                </AppText>
              ))
              : null}
          </Card>
        );
      })}
    </Screen>
  );
}

const styles = StyleSheet.create({
  rowHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rowTitle: { flex: 1 },
});
