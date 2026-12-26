import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, Alert, Image, KeyboardAvoidingView, InteractionManager } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { PetFace } from '../ui/PetFace';
import Animated, {
  Easing, FadeIn, cancelAnimation, interpolate, useAnimatedStyle, useSharedValue, withRepeat, withTiming,
} from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../context/ThemeContext';
import { ocrApi, petApi, runDeviceFirst } from '../api/index';
import {
  Screen, ScreenHeader, SegmentedTabs, Button, Card, Input, Badge, Chip, IconButton, EmptyState, ErrorState,
  PawSpinner, SkeletonList, Skeleton, AnimatedPressable, usePressScale, hexToRgba, enter, fadeIn, useLoopActive,
  useToast,
} from '../ui';
import { PetPicker } from '../components/PetPicker';
import {
  RECORD_TYPES, OCR_STATUS, recordEmoji, formatDate, groupByMonth, recordDate, isIsoDate,
} from '../utils/medicalRecords';
import { KEYBOARD_BEHAVIOR, errorMessage, useMountedRef } from '../utils/screenHelpers';
import { getQueryData } from '../utils/queryCache';
import { qk, TTL } from '../utils/queryKeys';
import { useCachedQuery } from '../hooks/useCachedQuery';
import { possessive } from './ai/checks';
import { backgroundSaver, scanSync, toPendingRecord, usePendingScans } from '../services/scanSync';
import { useOnDevicePrewarm } from '../hooks/useOnDeviceAi';
import { getRegion } from '../services/region';

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

// Record type → pastel for its icon bubble.
const TYPE_TONE = {
  checkup: 'sky',
  vaccination: 'butter',
  'lab report': 'lavender',
  prescription: 'peach',
  surgery: 'rose',
  other: 'mint',
};
const toneForType = (t) => TYPE_TONE[String(t || '').toLowerCase()] || 'sky';

const guessMime = (name = '', fallback = 'image/jpeg') => {
  const ext = String(name).split('.').pop().toLowerCase();
  return { pdf: 'application/pdf', png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg' }[ext] || fallback;
};

// Card heading with a pastel icon bubble.
function CardTitle({ icon, tone, title, subtitle }) {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.sky;
  return (
    <View style={styles.cardTitleRow}>
      <View style={[styles.cardTitleIcon, { backgroundColor: p.bg, borderRadius: radius.sm }]}>
        <Ionicons name={icon} size={18} color={p.fg} />
      </View>
      <View style={styles.flex}>
        <Text style={[type.title, { color: theme.text }]} accessibilityRole="header">{title}</Text>
        {subtitle ? <Text style={[type.caption, { color: theme.textSecondary }]}>{subtitle}</Text> : null}
      </View>
    </View>
  );
}

// Big pressable tile used for the three file sources.
function SourceTile({ icon, label, tone, onPress, disabled }) {
  const { theme, type, radius } = useTheme();
  const { animatedStyle, handlers } = usePressScale(0.96, disabled);
  const p = theme.pastel[tone] || theme.pastel.mint;
  return (
    <AnimatedPressable
      onPress={onPress}
      disabled={disabled}
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      style={[
        styles.sourceTile,
        { backgroundColor: p.bg, borderColor: p.border, borderRadius: radius.md, opacity: disabled ? 0.5 : 1 },
        animatedStyle,
      ]}
    >
      <View style={[styles.sourceIcon, { backgroundColor: theme.surface }]}>
        <Ionicons name={icon} size={20} color={p.fg} />
      </View>
      <Text style={[type.smallStrong, { color: p.fg }]} numberOfLines={1}>{label}{' '}</Text>
    </AnimatedPressable>
  );
}

// Copy per stage. Server path: uploading → extracting. On-device path: the
// phone reads the report ('device'), then the file + result are saved ('saving').
const STAGE_COPY = {
  uploading: { title: 'Uploading the report…', hint: 'Sending your file securely.' },
  extracting: { title: 'Reading the report…', hint: 'Reading the text and filling in the details. PDFs can take up to a minute.' },
  device: { title: 'Reading on this device…', hint: 'Reading the text and filling in the details on your phone.' },
  saving: { title: 'Saving the record…', hint: 'Sending your file and the details securely.' },
};

// Document preview with a scan beam sweeping over it while the report is
// being uploaded / read. (Looping is fine here: it is a loader.)
function ScanningCard({ stage, file }) {
  const { theme, type, radius, shadow } = useTheme();
  const sweep = useSharedValue(0);
  const H = 112;

  // Loops only while the screen is focused and Reduce Motion is off (battery).
  const loopActive = useLoopActive();

  useEffect(() => {
    if (!loopActive) {
      cancelAnimation(sweep);
      return undefined;
    }
    sweep.value = withRepeat(withTiming(1, { duration: 1500, easing: Easing.inOut(Easing.quad) }), -1, true);
    return () => cancelAnimation(sweep);
  }, [sweep, loopActive]);

  const beam = useAnimatedStyle(() => ({
    transform: [{ translateY: interpolate(sweep.value, [0, 1], [-18, H - 6]) }],
  }));

  const onDevice = stage === 'device' || stage === 'saving';
  const reading = stage === 'extracting';
  const steps = onDevice
    ? [
      { key: 'device', label: 'Read on this device', done: stage === 'saving', active: stage === 'device' },
      { key: 'saving', label: 'Save record', done: false, active: stage === 'saving' },
    ]
    : [
      { key: 'uploading', label: 'Upload', done: reading, active: !reading },
      { key: 'extracting', label: 'Read', done: false, active: reading },
    ];
  const copy = STAGE_COPY[stage] || STAGE_COPY.uploading;

  return (
    <Animated.View entering={enter()}>
      <Card style={{ borderColor: theme.primary, borderWidth: 1.5 }}>
        <View style={styles.scanRow}>
          <View style={[styles.scanDoc, { height: H, borderRadius: radius.sm, backgroundColor: theme.surface, borderColor: theme.border }]}>
            {file && !file.isPdf ? (
              <Image source={{ uri: file.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
            ) : (
              <View style={styles.scanLines}>
                <Ionicons name="document-text" size={22} color={theme.pastel.rose.fg} />
                <View style={[styles.docLine, { backgroundColor: theme.skeleton, width: '90%' }]} />
                <View style={[styles.docLine, { backgroundColor: theme.skeleton, width: '70%' }]} />
                <View style={[styles.docLine, { backgroundColor: theme.skeleton, width: '82%' }]} />
                <View style={[styles.docLine, { backgroundColor: theme.skeleton, width: '55%' }]} />
              </View>
            )}
            <Animated.View pointerEvents="none" style={[styles.beamWrap, beam]}>
              <LinearGradient
                colors={[hexToRgba(theme.primary, 0), hexToRgba(theme.primary, 0.28)]}
                style={styles.beamTrail}
              />
              <View style={[styles.beamLine, { backgroundColor: theme.primary }, shadow.glow(theme.primary)]} />
            </Animated.View>
          </View>
          <View style={styles.flex}>
            <Text style={[type.title, { color: theme.text }]}>{copy.title}</Text>
            <Text style={[type.small, { color: theme.textSecondary, marginTop: 2 }]}>{copy.hint}</Text>
            {onDevice && (
              <Badge label="On-device" tone="sky" icon="phone-portrait-outline" size="sm" style={styles.deviceBadge} />
            )}
            <View style={styles.stageList}>
              {steps.map((s) => (
                <View key={s.key} style={styles.stageRow}>
                  {s.done ? (
                    <Animated.View entering={fadeIn(0, 140)} style={[styles.stageDot, { backgroundColor: theme.primary }]}>
                      <Ionicons name="checkmark" size={11} color={theme.onPrimary} />
                    </Animated.View>
                  ) : s.active ? (
                    <View style={[styles.stageDot, { backgroundColor: theme.primaryLight }]}>
                      <PawSpinner size={11} color={theme.primary} />
                    </View>
                  ) : (
                    <View style={[styles.stageDot, { borderWidth: 1.5, borderColor: theme.borderStrong }]} />
                  )}
                  <Text style={[type.caption, styles.flex, { color: s.active || s.done ? theme.text : theme.textMuted }]}>{s.label}</Text>
                </View>
              ))}
            </View>
          </View>
        </View>
      </Card>
    </Animated.View>
  );
}

export default function OCRMedicalRecordsScreen({ navigation, route }) {
  const { theme, type, radius, space } = useTheme();
  const params = route?.params || {};
  const lockedPetId = params.petId || '';

  const toast = useToast();
  // History first everywhere: saved records are what people come back for.
  const [tab, setTab] = useState(params.initialTab || 'history');

  // ── Upload state ──
  const [file, setFile] = useState(null);
  // While the Upload tab is open: warm up the text recogniser, and read a picked file ahead of the tap.
  // dateOrder: 'mdy' where dates are written month first (US), else 'dmy'.
  useOnDevicePrewarm({
    feature: 'document', uri: file?.uri, mimeType: file?.type, dateOrder: getRegion().dateOrder, enabled: tab === 'upload',
  });
  // pet_id null = not chosen yet ('' = No pet). record_type '' = not chosen yet.
  // Both are the user's choice: nothing is picked for them.
  const [meta, setMeta] = useState({ pet_id: lockedPetId || null, record_type: '', vet_name: '', visit_date: '' });
  const [stage, setStage] = useState(null); // null | 'uploading' | 'extracting'
  const stageTimer = useRef(null);

  // ── History state ──
  const [filterPet, setFilterPet] = useState(lockedPetId);
  const [records, setRecords] = useState([]);
  const [loadingList, setLoadingList] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [listError, setListError] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const mounted = useMountedRef();
  const uploading = useRef(false);
  const listReq = useRef(0);
  // Filter whose records are on screen: refocusing reloads in place.
  const shownFilter = useRef(null);

  // Same cached pet list as the picker: tells us whether there are pets to ask about.
  const { data: petsData, error: petsError } = useCachedQuery(
    qk.pets(),
    () => petApi.getAll().then((res) => res?.data?.pets || []),
    { ttl: TTL.pets },
  );
  const myPets = petsData || [];
  const noPets = !lockedPetId && Array.isArray(petsData) && petsData.length === 0 && !petsError;
  // Pets never loaded (e.g. offline on first open): saving without a pet is still allowed.
  const petsUnavailable = !lockedPetId && !Array.isArray(petsData) && !!petsError;
  const petNameFor = (id) =>
    (lockedPetId && id === lockedPetId && params.petName) || myPets.find((pt) => pt.id === id)?.name || null;

  useEffect(() => () => clearTimeout(stageTimer.current), []);

  // Entrance once: the keyed tab view remounts on every Upload/History switch,
  // so only the first visit to each tab plays the card stagger. The flag stays
  // fixed while a tab is shown, because toggling Card's `animated` on a
  // mounted Card swaps its wrapper and would remount it (dropping input focus).
  const visitedTabs = useRef(new Set());
  const tabAnim = useRef({ tab, animate: true });
  if (tabAnim.current.tab !== tab) tabAnim.current = { tab, animate: !visitedTabs.current.has(tab) };
  const animateCards = tabAnim.current.animate;
  useEffect(() => { visitedTabs.current.add(tab); }, [tab]);

  // silent: reload in place (a background save just finished).
  const loadRecords = useCallback(async (isRefresh = false, silent = false) => {
    const id = ++listReq.current; // a newer request (e.g. filter changed) wins
    if (isRefresh) setRefreshing(true); else if (!silent) setLoadingList(true);
    if (!silent) setListError(null);
    try {
      const res = await ocrApi.list(filterPet ? { pet_id: filterPet } : undefined);
      if (mounted.current && id === listReq.current) {
        setRecords(res.data.records || []);
        shownFilter.current = filterPet;
      }
    } catch (err) {
      if (mounted.current && id === listReq.current) setListError(errorMessage(err, 'Could not load records.'));
    } finally {
      if (mounted.current && id === listReq.current) {
        setLoadingList(false);
        setRefreshing(false);
      }
    }
  }, [filterPet, mounted]);

  // Reload whenever the history tab is shown (e.g. after editing/deleting in
  // detail). Records already on screen refresh in place, after the Back
  // transition, so going back never flashes a loader.
  useFocusEffect(useCallback(() => {
    if (tab !== 'history') return undefined;
    const silent = shownFilter.current === filterPet;
    const task = InteractionManager.runAfterInteractions(() => loadRecords(false, silent));
    return () => task.cancel();
  }, [tab, loadRecords, filterPet]));

  // Reports saved in the background: listed at the top as "Waiting to sync"
  // until their upload completes, then reloaded as normal records.
  const pendingEntries = usePendingScans({ kind: 'ocr', petId: filterPet || undefined });
  const pendingRecords = useMemo(() => pendingEntries.map(toPendingRecord), [pendingEntries]);
  useEffect(() => scanSync.subscribe((event) => {
    if (event.type === 'saved' && event.entry?.kind === 'ocr' && mounted.current && tab === 'history') loadRecords(false, true);
  }), [tab, loadRecords, mounted]);

  // ── File selection ──
  const acceptAsset = (asset, kind) => {
    const name = asset.fileName || asset.name || `${kind}-${Date.now()}.${kind === 'pdf' ? 'pdf' : 'jpg'}`;
    let type = asset.mimeType || guessMime(name, kind === 'pdf' ? 'application/pdf' : 'image/jpeg');
    if (type === 'image/jpg') type = 'image/jpeg';
    if (type !== 'application/pdf' && !ALLOWED_IMAGE_TYPES.includes(type)) {
      Alert.alert('Unsupported file', 'Please choose a JPEG, PNG or WEBP image, or a PDF document.');
      return;
    }
    const size = asset.fileSize || asset.size;
    if (size && size > MAX_FILE_BYTES) {
      Alert.alert('File too large', 'Please choose a file smaller than 20 MB.');
      return;
    }
    setFile({ uri: asset.uri, name, type, size, isPdf: type === 'application/pdf' });
  };

  const imageOptions = {
    mediaTypes: ['images'],
    quality: 0.85,
    // iOS: hand us a JPEG instead of HEIC.
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode?.Compatible,
  };

  const takePhoto = async () => {
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) return Alert.alert('Permission needed', 'Camera access is required to photograph a report.');
      const res = await ImagePicker.launchCameraAsync(imageOptions);
      if (!res.canceled && res.assets?.[0]) acceptAsset(res.assets[0], 'photo');
    } catch (err) {
      Alert.alert('Camera unavailable', err?.message || 'Could not open the camera.');
    }
    return undefined;
  };

  const pickImage = async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return Alert.alert('Permission needed', 'Photo library access is required to choose a report.');
      const res = await ImagePicker.launchImageLibraryAsync(imageOptions);
      if (!res.canceled && res.assets?.[0]) acceptAsset(res.assets[0], 'image');
    } catch (err) {
      Alert.alert('Gallery unavailable', err?.message || 'Could not open the photo library.');
    }
    return undefined;
  };

  const pickDocument = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
        copyToCacheDirectory: true,
      });
      if (!res.canceled && res.assets?.[0]) acceptAsset(res.assets[0], res.assets[0].mimeType === 'application/pdf' ? 'pdf' : 'image');
    } catch (err) {
      Alert.alert('Could not open files', err?.message || 'Please try again.');
    }
  };

  // ── Upload ──
  const upload = async () => {
    if (uploading.current) return undefined; // double-tap guard
    if (!file) return Alert.alert('Add the vet report', 'Take a photo or choose an image or PDF first.');
    if (!petChosen) return Alert.alert('One more thing', 'Choose a pet first.');
    if (!meta.record_type) return Alert.alert('One more thing', 'Choose the record type.');
    if (meta.visit_date && !isIsoDate(meta.visit_date)) {
      return Alert.alert('Check the visit date', 'Use YYYY-MM-DD, for example 2026-03-14. Or leave it blank and we read it from the report.');
    }
    uploading.current = true;
    setStage('uploading');
    // Server path: show "Upload" then "Read & structure" after a moment.
    const showStage = (next) => {
      clearTimeout(stageTimer.current);
      if (!mounted.current) return;
      if (next === 'server') {
        setStage('uploading');
        stageTimer.current = setTimeout(() => setStage('extracting'), 2500);
      } else {
        setStage(next === 'device' ? 'device' : 'saving');
      }
    };
    try {
      // Read the report on the phone when possible: the extracted details show
      // at once and the file + text (device_ocr) are uploaded in the background,
      // so the record is saved and prefilled exactly as before. Otherwise the
      // server reads it as usual.
      const fields = {};
      Object.entries(meta).forEach(([k, v]) => { if (v) fields[k] = v; });
      const petName = meta.pet_id
        ? (lockedPetId && meta.pet_id === lockedPetId && params.petName)
          || (getQueryData(qk.pets()) || []).find((p) => p.id === meta.pet_id)?.name
          || null
        : null;
      // After saving, History is what Back lands on, showing every record so
      // the new one is in the list.
      const showSavedInHistory = () => {
        setTab('history');
        setFilterPet(lockedPetId || '');
      };
      const { response: res, save } = await runDeviceFirst({
        runOnDevice: (ondevice) => ondevice.extractDocument(file.uri, file.type, { dateOrder: getRegion().dateOrder }),
        buildForm: () => {
          const formData = new FormData();
          formData.append('document', { uri: file.uri, type: file.type, name: file.name });
          Object.entries(fields).forEach(([k, v]) => formData.append(k, v));
          return formData;
        },
        upload: ocrApi.upload,
        field: 'device_ocr',
        sendUserErrors: true,
        onStage: showStage,
        background: backgroundSaver({
          endpoint: 'ocr/upload',
          kind: 'ocr',
          fileField: 'document',
          file: { uri: file.uri, type: file.type, name: file.name, size: file.size },
          fields,
          resultField: 'device_ocr',
          meta: { petName },
        }),
      });
      if (save) {
        // Shown at once from the phone's result; MedicalRecordDetail swaps in
        // the saved record (and enables editing) when the upload completes.
        const entry = scanSync.get(save.id);
        if (!mounted.current) return undefined;
        setFile(null);
        setMeta((m) => ({ ...m, vet_name: '', visit_date: '' }));
        // The detail page says whether the text could be read.
        showSavedInHistory();
        navigation.navigate('MedicalRecordDetail', {
          pendingScanId: save.id,
          record: entry ? toPendingRecord(entry) : undefined,
          justUploaded: true,
        });
        return undefined;
      }
      const { record } = res.data;
      // The user left the screen while uploading: the record is saved, don't pull them back.
      if (!mounted.current) return undefined;
      setFile(null);
      setMeta((m) => ({ ...m, vet_name: '', visit_date: '' }));
      // The detail page says whether the text could be read.
      showSavedInHistory();
      navigation.navigate('MedicalRecordDetail', { recordId: record.id, record, justUploaded: true });
    } catch (err) {
      Alert.alert("Couldn't save the record", errorMessage(err, 'Check your connection and try again.'));
    } finally {
      uploading.current = false;
      clearTimeout(stageTimer.current);
      if (mounted.current) setStage(null);
    }
    return undefined;
  };

  const confirmDelete = (record) => {
    if (deletingId) return;
    Alert.alert('Delete this record?', `${record.record_type || 'This record'} and its vet report will be deleted for good.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          setDeletingId(record.id);
          try {
            await ocrApi.deleteRecord(record.id);
            if (mounted.current) setRecords((rs) => rs.filter((r) => r.id !== record.id));
            toast.success('Record deleted');
          } catch (err) {
            Alert.alert("Couldn't delete the record", errorMessage(err));
          } finally {
            if (mounted.current) setDeletingId(null);
          }
        },
      },
    ]);
  };

  const busy = Boolean(stage);
  // No pets: nothing to ask, the record is saved without a pet.
  const petChosen = Boolean(lockedPetId) || meta.pet_id != null || noPets || petsUnavailable;
  const saveHint = !petChosen
    ? 'Choose a pet first'
    : !file
      ? 'Add the vet report'
      : !meta.record_type
        ? 'Choose the record type'
        : null;

  // ── Render helpers ──
  const renderUpload = () => (
    <>
      {lockedPetId ? null : (
        <Card index={0} animated={animateCards}>
          {noPets ? (
            <View style={styles.noPetRow}>
              <Ionicons name="information-circle-outline" size={16} color={theme.textSecondary} />
              <Text style={[type.small, styles.flex, { color: theme.textSecondary }]}>
                Not linked to a pet. Add a pet to keep records together.
              </Text>
            </View>
          ) : (
            <PetPicker
              label="Which pet is this report for?"
              noDefault
              optional
              noneLabel="No pet"
              value={meta.pet_id}
              onChange={(id) => setMeta((m) => ({ ...m, pet_id: id }))}
            />
          )}
          {petsUnavailable && meta.pet_id == null ? (
            <View style={[styles.noPetRow, { marginTop: 8 }]}>
              <Ionicons name="information-circle-outline" size={16} color={theme.textSecondary} />
              <Text style={[type.small, styles.flex, { color: theme.textSecondary }]}>
                You can save it without a pet for now.
              </Text>
            </View>
          ) : null}
        </Card>
      )}

      <Card index={1} animated={animateCards}>
        <CardTitle icon="document-text-outline" tone="sky" title="Vet report" subtitle="Image or PDF, up to 20 MB" />
        {file ? (
          <Animated.View
            key={file.uri}
            entering={FadeIn.duration(260)}
            style={[styles.filePreview, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}
          >
            {file.isPdf ? (
              <View style={[styles.thumb, styles.pdfThumb, { backgroundColor: theme.pastel.rose.bg, borderRadius: radius.sm }]}>
                <Ionicons name="document" size={28} color={theme.pastel.rose.fg} />
                <Text style={[type.caption, { color: theme.pastel.rose.fg }]}>PDF{' '}</Text>
              </View>
            ) : (
              <Image source={{ uri: file.uri }} style={[styles.thumb, { borderColor: theme.border, borderRadius: radius.sm }]} />
            )}
            <View style={styles.flex}>
              <Text style={[type.bodyStrong, { color: theme.text }]} numberOfLines={2}>{file.name}</Text>
              <Text style={[type.caption, { color: theme.textSecondary, marginTop: 2 }]}>
                {file.isPdf ? 'PDF document' : 'Image'}{file.size ? ` · ${(file.size / 1024 / 1024).toFixed(1)} MB` : ''}
              </Text>
              <View style={styles.readyRow}>
                <Ionicons name="checkmark-circle" size={14} color={theme.primary} />
                <Text style={[type.caption, { color: theme.primary }]}>Ready{' '}</Text>
              </View>
            </View>
            {!busy && (
              <IconButton name="close" variant="danger" size="sm" accessibilityLabel="Remove selected file" onPress={() => setFile(null)} />
            )}
          </Animated.View>
        ) : (
          <View style={[styles.dropZone, { borderColor: theme.borderStrong, borderRadius: radius.md, backgroundColor: theme.surfaceAlt }]}>
            <View style={[styles.dropIcon, { backgroundColor: theme.pastel.sky.bg }]}>
              <Ionicons name="scan-outline" size={30} color={theme.pastel.sky.fg} />
            </View>
            <Text style={[type.body, styles.center, { color: theme.textSecondary }]}>
              Photograph a printed report or pick an image / PDF
            </Text>
          </View>
        )}
        <View style={styles.sourceRow}>
          <SourceTile icon="camera-outline" label="Camera" tone="mint" onPress={takePhoto} disabled={busy} />
          <SourceTile icon="images-outline" label="Gallery" tone="sky" onPress={pickImage} disabled={busy} />
          <SourceTile icon="document-attach-outline" label="PDF/File" tone="lavender" onPress={pickDocument} disabled={busy} />
        </View>
        <View style={[styles.tip, { backgroundColor: theme.pastel.butter.bg, borderRadius: radius.sm }]}>
          <Ionicons name="bulb-outline" size={16} color={theme.pastel.butter.fg} />
          <Text style={[type.caption, styles.flex, { color: theme.pastel.butter.fg }]}>
            Tip: lay the page flat, fill the frame and avoid shadows so the text reads well.
          </Text>
        </View>
      </Card>

      <Card index={2} animated={animateCards}>
        <CardTitle icon="create-outline" tone="mint" title="Record details" subtitle="Vet name and date are read from the report if left blank" />
        {lockedPetId ? (
          <View style={[styles.lockedPet, { backgroundColor: theme.pastel.mint.bg, borderRadius: radius.pill }]}>
            <Ionicons name="paw" size={14} color={theme.pastel.mint.fg} />
            <Text style={[type.smallStrong, { color: theme.pastel.mint.fg }]} numberOfLines={1}>
              Pet: {params.petName || 'Selected pet'}{' '}
            </Text>
          </View>
        ) : null}
        <Text style={[type.smallStrong, styles.fieldLabel, { color: theme.textSecondary }]}>Record type</Text>
        <View style={styles.chips}>
          {RECORD_TYPES.map((t) => (
            <Chip
              key={t.key}
              label={`${t.emoji} ${t.key}`}
              size="sm"
              selected={meta.record_type === t.key}
              onPress={() => setMeta((m) => ({ ...m, record_type: t.key }))}
              accessibilityLabel={t.key}
            />
          ))}
        </View>
        <Input label="Vet name (optional)" placeholder="Read from the report if blank" leftIcon="person-outline" value={meta.vet_name} onChangeText={(v) => setMeta((m) => ({ ...m, vet_name: v }))} autoCapitalize="words" />
        <Input label="Visit date (optional)" placeholder="YYYY-MM-DD, read from the report if blank" leftIcon="calendar-outline" value={meta.visit_date} onChangeText={(v) => setMeta((m) => ({ ...m, visit_date: v.trim() }))} style={styles.lastInput} />
      </Card>

      {busy && <ScanningCard stage={stage} file={file} />}

      <Button
        title="Save record"
        icon="scan"
        onPress={upload}
        loading={busy}
        disabled={Boolean(saveHint)}
        fullWidth
        style={{ marginTop: space.sm, marginBottom: saveHint && !busy ? space.xs : space.lg }}
      />
      {saveHint && !busy ? (
        <Text style={[type.caption, styles.center, { color: theme.textSecondary, marginBottom: space.lg }]}>{saveHint}</Text>
      ) : null}
    </>
  );

  const renderRecord = (record, index) => {
    const status = OCR_STATUS[record.ocr_status] || OCR_STATUS.completed;
    const p = theme.pastel[toneForType(record.record_type)];
    return (
      <Card
        key={record.id}
        index={index}
        animated={animateCards}
        onPress={() => navigation.navigate('MedicalRecordDetail', { recordId: record.id, record })}
        onLongPress={() => confirmDelete(record)}
        accessibilityLabel={`Open ${record.record_type || 'medical record'} from ${formatDate(recordDate(record))}`}
        accessibilityHint="Long-press to delete"
      >
        <View style={styles.recordHeader}>
          <View style={[styles.recordIcon, { backgroundColor: p.bg, borderRadius: radius.md }]}>
            <Text style={styles.recordEmoji}>{recordEmoji(record.record_type)}</Text>
          </View>
          <View style={styles.flex}>
            <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>{record.record_type || 'Medical record'}</Text>
            <View style={styles.recordMeta}>
              <Ionicons name="calendar-outline" size={12} color={theme.textMuted} />
              <Text style={[type.caption, { color: theme.textSecondary, flexShrink: 0 }]} numberOfLines={1}>
                {formatDate(recordDate(record))}{!record.visit_date ? ' (uploaded)' : ''}
                {record.pet?.name ? '  ·' : '  ·  No pet'}
              </Text>
              {record.pet?.name ? (
                <>
                  <PetFace species={record.pet.species} size={14} />
                  <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>{record.pet.name}</Text>
                </>
              ) : null}
            </View>
            {record.vet_name ? (
              <View style={styles.recordMeta}>
                <Ionicons name="medkit-outline" size={12} color={theme.textMuted} />
                <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>{record.vet_name}</Text>
              </View>
            ) : null}
          </View>
          {deletingId === record.id ? (
            <View style={styles.deleting}><PawSpinner size={18} color={theme.error} /></View>
          ) : (
            <IconButton
              name="trash-outline"
              variant="danger"
              size="sm"
              accessibilityLabel={`Delete ${record.record_type || 'medical record'}`}
              onPress={() => confirmDelete(record)}
            />
          )}
        </View>
        {record.summary ? (
          <Text style={[type.small, styles.recordSummary, { color: theme.text }]} numberOfLines={3}>{record.summary}</Text>
        ) : null}
        {record.ocr_status !== 'completed' && <Badge label={status.label} status={status.status} size="sm" style={{ marginTop: space.sm }} />}
      </Card>
    );
  };

  const confirmDiscard = (record) => {
    Alert.alert('Discard this record?', "This vet report hasn't been saved yet. It will be removed from this phone and won't be added to your records.", [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => scanSync.discard(record.scanId) },
    ]);
  };

  // A report read on this phone that is still being uploaded.
  const renderPendingRecord = (record, index) => {
    const p = theme.pastel[toneForType(record.record_type)];
    const state = record.syncState;
    const label = state === 'failed' ? 'NOT SAVED' : state === 'offline' || state === 'auth' ? 'WAITING FOR CONNECTION' : 'SAVING…';
    return (
      <Card
        key={`pending-${record.scanId}`}
        index={index}
        animated={animateCards}
        onPress={() => navigation.navigate('MedicalRecordDetail', { pendingScanId: record.scanId, record })}
        accessibilityLabel={`Open ${record.record_type || 'medical record'}, waiting to save`}
      >
        <View style={styles.recordHeader}>
          <View style={[styles.recordIcon, { backgroundColor: p.bg, borderRadius: radius.md }]}>
            <Text style={styles.recordEmoji}>{recordEmoji(record.record_type)}</Text>
          </View>
          <View style={styles.flex}>
            <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>{record.record_type || 'Medical record'}</Text>
            <View style={styles.recordMeta}>
              <Ionicons name="calendar-outline" size={12} color={theme.textMuted} />
              <Text style={[type.caption, { color: theme.textSecondary, flexShrink: 0 }]} numberOfLines={1}>
                {formatDate(recordDate(record))}{!record.visit_date ? ' (added)' : ''}
                {record.pet?.name ? '  ·' : record.pet_id ? '' : '  ·  No pet'}
              </Text>
              {record.pet?.name ? (
                <>
                  <PetFace species={record.pet.species} size={14} />
                  <Text style={[type.caption, styles.flex, { color: theme.textSecondary }]} numberOfLines={1}>{record.pet.name}</Text>
                </>
              ) : null}
            </View>
          </View>
          {state !== 'saving' ? (
            <IconButton
              name="trash-outline"
              variant="danger"
              size="sm"
              accessibilityLabel={`Discard unsaved ${record.record_type || 'medical record'}`}
              onPress={() => confirmDiscard(record)}
            />
          ) : null}
        </View>
        {record.summary ? (
          <Text style={[type.small, styles.recordSummary, { color: theme.text }]} numberOfLines={3}>{record.summary}</Text>
        ) : null}
        <Badge
          label={label}
          status={state === 'failed' ? 'failed' : 'pending'}
          icon={state === 'failed' ? 'alert-circle-outline' : 'cloud-upload-outline'}
          size="sm"
          style={{ marginTop: space.sm }}
        />
      </Card>
    );
  };

  const renderHistory = () => {
    const groups = groupByMonth(records);
    let n = pendingRecords.length; // running index across groups, for the entrance stagger
    return (
      <>
        {!lockedPetId && (
          <Card>
            <PetPicker label="Filter by pet" optional noneLabel="All records" value={filterPet} onChange={setFilterPet} />
          </Card>
        )}
        {loadingList && !refreshing ? (
          <View>
            <Skeleton width={160} height={12} style={{ marginVertical: space.sm }} />
            <SkeletonList count={3} />
          </View>
        ) : null}
        {pendingRecords.length > 0 && !(loadingList && !refreshing) ? (
          <View>
            <View style={styles.groupHeader}>
              <View style={[styles.timelineDot, { backgroundColor: theme.warning, borderColor: theme.warningSoft }]} />
              <Text style={[type.title, { color: theme.text }]}>Waiting to save{' '}</Text>
              <Badge inRow label={String(pendingRecords.length)} size="sm" />
            </View>
            <View style={[styles.timeline, { borderLeftColor: theme.border }]}>
              {pendingRecords.map((r, i) => renderPendingRecord(r, i))}
            </View>
          </View>
        ) : null}
        {loadingList && !refreshing ? null : listError ? (
          <ErrorState message={listError} onRetry={() => loadRecords()} />
        ) : records.length === 0 && pendingRecords.length > 0 ? null : records.length === 0 ? (
          <EmptyState
            mascot="paw"
            tone="sky"
            title={filterPet && petNameFor(filterPet) ? `No records for ${petNameFor(filterPet)} yet.` : 'No medical records yet.'}
            message="Upload a vet report and we'll turn it into a tidy record."
            action={{
              label: 'Upload a report',
              icon: 'add',
              onPress: () => {
                // Filtered to a pet: that pet is the answer to "Which pet?".
                if (filterPet && !lockedPetId) setMeta((m) => (m.pet_id == null ? { ...m, pet_id: filterPet } : m));
                setTab('upload');
              },
            }}
          />
        ) : (
          <>
            <Text style={[type.caption, styles.countText, { color: theme.textSecondary }]}>
              {records.length} record{records.length === 1 ? '' : 's'} · tap to view, long-press to delete
            </Text>
            {groups.map((g) => (
              <View key={g.title}>
                <View style={styles.groupHeader}>
                  <View style={[styles.timelineDot, { backgroundColor: theme.primary, borderColor: theme.primaryLight }]} />
                  <Text style={[type.title, { color: theme.text }]}>{g.title}{' '}</Text>
                  <Badge inRow label={String(g.data.length)} size="sm" />
                </View>
                <View style={[styles.timeline, { borderLeftColor: theme.border }]}>
                  {g.data.map((r) => renderRecord(r, n++))}
                </View>
              </View>
            ))}
          </>
        )}
      </>
    );
  };

  return (
    <KeyboardAvoidingView style={[styles.flex, { backgroundColor: theme.background }]} behavior={KEYBOARD_BEHAVIOR}>
      <Screen
        keyboard={false}
        refreshing={refreshing}
        onRefresh={tab === 'history' ? () => loadRecords(true) : undefined}
      >
        <ScreenHeader
          title={lockedPetId ? `${possessive(params.petName)} medical records` : 'Medical records'}
          subtitle="Vet reports, read and saved for you"
        />

        <SegmentedTabs
          options={[{ key: 'upload', label: 'Upload' }, { key: 'history', label: 'History' }]}
          value={tab}
          onChange={setTab}
          style={{ marginBottom: space.sm }}
        />

        <Animated.View key={tab} entering={FadeIn.duration(220)}>
          {tab === 'upload' ? renderUpload() : renderHistory()}
        </Animated.View>
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { textAlign: 'center' },
  cardTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 },
  cardTitleIcon: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  dropZone: { alignItems: 'center', gap: 10, paddingVertical: 22, paddingHorizontal: 16, borderWidth: 1.5, borderStyle: 'dashed' },
  dropIcon: { width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center' },
  filePreview: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10 },
  thumb: { width: 60, height: 78, borderWidth: 1 },
  pdfThumb: { alignItems: 'center', justifyContent: 'center', borderWidth: 0, gap: 2 },
  readyRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 6 },
  sourceRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  sourceTile: { flex: 1, alignItems: 'center', gap: 6, paddingVertical: 12, paddingHorizontal: 4, borderWidth: 1 },
  sourceIcon: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  tip: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, marginTop: 12 },
  noPetRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  lockedPet: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingVertical: 6, paddingHorizontal: 12, marginBottom: 12 },
  fieldLabel: { marginBottom: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  lastInput: { marginBottom: 0 },
  scanRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  scanDoc: { width: 84, borderWidth: 1, overflow: 'hidden' },
  scanLines: { flex: 1, padding: 10, gap: 7 },
  deviceBadge: { alignSelf: 'flex-start', marginTop: 6 },
  docLine: { height: 6, borderRadius: 3 },
  beamWrap: { position: 'absolute', left: 0, right: 0, top: 0, height: 24 },
  beamTrail: { flex: 1 },
  beamLine: { height: 3, borderRadius: 2 },
  stageList: { gap: 6, marginTop: 10 },
  stageRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stageDot: { width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  countText: { marginVertical: 8 },
  groupHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 14, marginBottom: 4 },
  timelineDot: { width: 14, height: 14, borderRadius: 7, borderWidth: 3 },
  timeline: { borderLeftWidth: 2, marginLeft: 6, paddingLeft: 12 },
  recordHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  recordIcon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  recordEmoji: { fontSize: 22 },
  recordMeta: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  deleting: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  recordSummary: { marginTop: 10 },
});
