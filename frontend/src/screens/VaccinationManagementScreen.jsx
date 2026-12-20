import React, { useState, useCallback, useRef, useEffect } from 'react';
import { View, Text, StyleSheet, InteractionManager } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { vaccinationApi, petApi } from '../api/index';
import {
  Screen, ScreenHeader, Card, Button, Badge, SegmentedTabs, SectionTitle, StatCard, ProgressBar,
  EmptyState, ErrorState, SkeletonList, Skeleton, Avatar, PawIcon, AnimatedListItem, FadeInView,
  AnimatedPressable, usePressScale,
} from '../ui';
import { PetPicker } from '../components/PetPicker';
import { RemindersOffNote } from '../components/RemindersOffNote';
import { VaccineStatusBadge, vaccineTone } from '../components/VaccineStatusBadge';
import { getCachedVaccinations, setCachedVaccinations } from '../utils/petHealthCache';
import { syncVaccineReminders } from '../utils/vaccineReminders';
import { formatYmd, dueLabel } from '../utils/vaccineFormat';
import { errorMessage, useMountedRef } from '../utils/screenHelpers';
import { possessive } from './ai/checks';
import { withDr } from "../utils/vetName";

// ── Local primitives ─────────────────────────────────────────────────────

// Soft ring that pulses out of an icon bubble twice, then rests
// (draws the eye to overdue vaccines without an endless loop).
function AttentionPulse({ color, size }) {
  const reduceMotion = useReducedMotion();
  const t = useSharedValue(0);
  useEffect(() => {
    if (reduceMotion) return;
    t.value = withDelay(500, withRepeat(withTiming(1, { duration: 1300, easing: Easing.out(Easing.quad) }), 2, false));
  }, [reduceMotion, t]);
  const ring = useAnimatedStyle(() => ({
    opacity: t.value === 0 ? 0 : 0.5 * (1 - t.value),
    transform: [{ scale: 1 + t.value * 0.7 }],
  }));
  if (reduceMotion) return null;
  return (
    <Animated.View
      pointerEvents="none"
      style={[{ position: 'absolute', width: size, height: size, borderRadius: size / 2, borderWidth: 2, borderColor: color }, ring]}
    />
  );
}

function StatusBubble({ tone, pulse, size = 42 }) {
  return (
    <View style={[styles.bubbleWrap, { width: size, height: size }]}>
      {pulse ? <AttentionPulse color={tone.fg} size={size} /> : null}
      <View style={[styles.bubble, { width: size, height: size, borderRadius: size / 2, backgroundColor: tone.bg }]}>
        <Ionicons name={tone.icon} size={Math.round(size * 0.5)} color={tone.fg} />
      </View>
    </View>
  );
}

// Pressable row with a springy press (used in the "Due and coming up" card).
function PressRow({ onPress, children, style, accessibilityLabel }) {
  const { animatedStyle, handlers } = usePressScale(0.97);
  return (
    <AnimatedPressable
      onPress={onPress}
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={[style, animatedStyle]}
    >
      {children}
    </AnimatedPressable>
  );
}

function DateTile({ label, value, valueColor, meta }) {
  const { theme, type, radius } = useTheme();
  return (
    <View style={[styles.dateTile, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
      <Text style={[type.caption, { color: theme.textMuted }]}>{label}</Text>
      <Text style={[type.bodyStrong, { color: valueColor || theme.text, marginTop: 2 }]}>{value}</Text>
      {meta ? <Text style={[type.caption, { color: theme.textSecondary, marginTop: 2 }]}>{meta}</Text> : null}
    </View>
  );
}

function InfoLine({ icon, children, color }) {
  const { theme, type } = useTheme();
  return (
    <View style={styles.infoLine}>
      <Ionicons name={icon} size={15} color={color || theme.textMuted} style={styles.infoIcon} />
      <Text style={[type.small, styles.flex, { color: theme.textSecondary }]}>{children}</Text>
    </View>
  );
}

function ScheduleSkeleton() {
  const { theme, radius } = useTheme();
  return (
    <View accessibilityLabel="Loading vaccinations" accessibilityRole="progressbar">
      <View style={[styles.skelHero, { backgroundColor: theme.card, borderColor: theme.border, borderRadius: radius.lg }]}>
        <Skeleton width="50%" height={16} />
        <Skeleton width="80%" height={11} style={{ marginTop: 10 }} />
        <Skeleton height={10} radius={5} style={{ marginTop: 16 }} />
      </View>
      <SkeletonList count={3} />
    </View>
  );
}

// ── Screen ───────────────────────────────────────────────────────────────

// Keep the old object when a refocus brings the same data (no needless re-render).
const sameJson = (a, b) => {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch (e) {
    return false;
  }
};
const keepIfSame = (next) => (prev) => (sameJson(prev, next) ? prev : next);

// Items of GET /vaccinations/upcoming: overdue, due soon and core vaccines not
// started need attention; "upcoming" ones are only coming up, never "due".
const needsAttention = (v) => v.status !== 'upcoming';

const isOtherItem = (it) => String(it.vaccine_key).startsWith('other:');
// Same split for the selected pet's schedule (it also holds up-to-date and
// optional vaccines, which never need attention).
const scheduleNeedsAttention = (it) =>
  it.status === 'overdue' || it.status === 'due_soon' || (it.status === 'not_started' && it.core && !isOtherItem(it));

// Schedule card for a vaccine key or a vaccine name (after saving a dose).
const findFocusItem = (items, focus) => {
  if (!focus) return null;
  const key = focus.key ? String(focus.key) : '';
  const name = focus.name ? String(focus.name).trim().toLowerCase() : '';
  const lower = (v) => String(v || '').trim().toLowerCase();
  return (
    (key && items.find((it) => it.vaccine_key === key))
    || (name && items.find((it) => lower(it.vaccine_name) === name || lower(it.full_name) === name || lower(it.vaccine_key) === name))
    || null
  );
};

export default function VaccinationManagementScreen({ navigation, route }) {
  const { theme, type, radius, space } = useTheme();
  const { user, role } = useAuth();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const params = route?.params || {};
  // A vet opens a client's pet from a visit (always a single-pet page): no
  // owner pet list, due list or reminder sync, and no owner-only links.
  const isVet = role === 'vet';
  const isVetRef = useRef(isVet);
  isVetRef.current = isVet;

  // Opened for one pet (pet profile, Home, a reminder): a single-pet page with
  // no picker. Without a petId the user picks one of their pets.
  const lockedPetId = params.petId || '';
  const lockedRef = useRef(lockedPetId);
  lockedRef.current = lockedPetId;
  const startPetId = params.petId || params.focusPetId || '';

  const [petId, setPetId] = useState(startPetId);
  const [pets, setPets] = useState([]);
  const [tab, setTab] = useState(params.initialTab === 'history' ? 'history' : 'schedule');
  const [upcoming, setUpcoming] = useState([]);
  const [schedule, setSchedule] = useState(null);
  const [history, setHistory] = useState([]);
  // Opened with a pet: its data loads right after the transition, so start in
  // the loading state (avoids a flash of the empty schedule before the skeleton).
  const [petLoading, setPetLoading] = useState(Boolean(startPetId));
  const [petError, setPetError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [petsLoaded, setPetsLoaded] = useState(false);
  const [petsError, setPetsError] = useState(null);
  // Scroll to one schedule card: { petId, key, name } until it is shown.
  const [pendingFocus, setPendingFocus] = useState(null);
  const [highlight, setHighlight] = useState(null);
  const mounted = useMountedRef();
  const petIdRef = useRef(petId);
  petIdRef.current = petId;
  const scrollRef = useRef(null);
  const scheduleY = useRef(null);
  const cardYs = useRef({});
  // Tabs mount on first view and then stay mounted (hidden when inactive), so
  // their entrance / count-up / pulse animations run once, not on every switch.
  const visitedTabs = useRef(new Set());
  visitedTabs.current.add(tab);

  const selectedPet = pets.find((p) => p.id === petId);
  const petName = selectedPet?.name || schedule?.pet?.name || params.petName || '';
  const petLabel = petName || 'this pet';
  const petSpecies = selectedPet?.species || schedule?.pet?.species || '';

  // ── Due list across all of the user's pets (+ resync local reminders) ──
  const loadUpcoming = async ({ force = false } = {}) => {
    if (isVetRef.current) return;
    try {
      const cached = await getCachedVaccinations();
      if (mounted.current && Array.isArray(cached)) setUpcoming(keepIfSame(cached));
      // Fresh (< 3 min, dropped whenever a record is added / edited / deleted)
      // → skip the request on a plain re-focus; reminders were synced when it
      // was fetched. Pull-to-refresh always refetches.
      if (Array.isArray(cached) && !force) return;
      const res = await vaccinationApi.getUpcoming();
      const fresh = res.data.vaccinations || [];
      setCachedVaccinations(fresh);
      syncVaccineReminders(fresh, user?.id);
      if (mounted.current) setUpcoming(keepIfSame(fresh));
    } catch (e) {
      // Best-effort card: keep the cached / previous list.
    }
  };

  // ── Schedule + history of the selected pet ──
  const loadPet = async (id) => {
    if (!id) return;
    setPetLoading(true);
    setPetError(null);
    try {
      const [sRes, hRes] = await Promise.all([vaccinationApi.getSchedule(id), vaccinationApi.getForPet(id)]);
      if (!mounted.current || petIdRef.current !== id) return; // user switched pets meanwhile
      setSchedule(keepIfSame(sRes.data));
      setHistory(keepIfSame(hRes.data.vaccinations || []));
    } catch (e) {
      if (mounted.current && petIdRef.current === id) setPetError(errorMessage(e, 'Could not load vaccinations.'));
    } finally {
      if (mounted.current && petIdRef.current === id) setPetLoading(false);
    }
  };

  const selectPet = (id) => {
    if (!id || id === petIdRef.current) return;
    setPetId(id);
    petIdRef.current = id;
    visitedTabs.current = new Set(); // new pet → new content, animate it in once
    cardYs.current = {};
    scheduleY.current = null;
    setSchedule(null);
    setHistory([]);
    loadPet(id);
  };

  const clearPet = () => {
    setPetId('');
    petIdRef.current = '';
    cardYs.current = {};
    scheduleY.current = null;
    setSchedule(null);
    setHistory([]);
    setPetError(null);
    setPetLoading(false);
  };

  const loadPets = async () => {
    if (isVetRef.current) return;
    try {
      const res = await petApi.getAll();
      if (!mounted.current) return;
      const list = res.data.pets || [];
      setPets(keepIfSame(list));
      setPetsError(null);
      if (lockedRef.current) return; // single-pet page: nothing to pick
      const current = petIdRef.current;
      if (current && !list.some((p) => p.id === current)) clearPet(); // removed meanwhile
      // One pet: nothing to choose, show theirs. Two or more: the user picks.
      if (!petIdRef.current && list.length === 1) selectPet(list[0].id);
    } catch (e) {
      if (mounted.current) setPetsError(errorMessage(e, 'Could not load your pets.'));
    } finally {
      if (mounted.current) setPetsLoaded(true);
    }
  };

  useFocusEffect(
    useCallback(() => {
      // Load after the transition so coming back does not stutter.
      const task = InteractionManager.runAfterInteractions(() => {
        loadUpcoming();
        loadPets();
        if (petIdRef.current) loadPet(petIdRef.current);
      });
      return () => task.cancel();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
  );

  // Re-opened for a different pet (e.g. from Home or a pet profile).
  useEffect(() => {
    if (params.petId && params.petId !== petIdRef.current) selectPet(params.petId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.petId]);

  // Show one vaccine: select its pet, open Schedule, then scroll to its card.
  const focusVaccine = (id, focus) => {
    if (!id) return;
    selectPet(id); // no-op when already selected
    setTab('schedule');
    setHighlight(null);
    setPendingFocus({ petId: id, key: focus.key || '', name: focus.name || '' });
  };

  // vaccineKey (Home, reminders) or focusVaccine (after saving a dose).
  useEffect(() => {
    const key = params.vaccineKey;
    const name = params.focusVaccine;
    if (!key && !name) return;
    focusVaccine(params.focusPetId || params.petId || petIdRef.current, { key: key || name, name: name || '' });
    navigation.setParams({ vaccineKey: undefined, focusVaccine: undefined, focusPetId: undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.vaccineKey, params.focusVaccine, params.focusPetId]);

  useEffect(() => {
    if (!pendingFocus || tab !== 'schedule' || !schedule || petIdRef.current !== pendingFocus.petId) return undefined;
    // Not in this schedule yet (e.g. a new vaccine): wait for the reload.
    const item = findFocusItem(schedule.items || [], pendingFocus);
    if (!item) return undefined;
    let tries = 0;
    let timer;
    const attempt = () => {
      const cardY = cardYs.current[item.vaccine_key];
      if (cardY == null || scheduleY.current == null) {
        tries += 1;
        if (tries < 10) timer = setTimeout(attempt, 120);
        return;
      }
      scrollRef.current?.scrollTo?.({
        y: Math.max(0, scheduleY.current + cardY - insets.top - space.md),
        animated: !reduceMotion,
      });
      setHighlight(item.vaccine_key);
      setPendingFocus(null);
    };
    timer = setTimeout(attempt, 180);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingFocus, tab, schedule]);

  // Give up quietly when the card never shows up.
  useEffect(() => {
    if (!pendingFocus) return undefined;
    const t = setTimeout(() => setPendingFocus(null), 8000);
    return () => clearTimeout(t);
  }, [pendingFocus]);

  // The outline on the focused card fades after a moment.
  useEffect(() => {
    if (!highlight) return undefined;
    const t = setTimeout(() => setHighlight(null), 2400);
    return () => clearTimeout(t);
  }, [highlight]);

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([loadUpcoming({ force: true }), loadPets(), petIdRef.current ? loadPet(petIdRef.current) : null]);
    if (mounted.current) setRefreshing(false);
  };

  const openForm = (extra = {}) =>
    navigation.navigate('VaccinationRecordForm', { petId, petName, petSpecies, ...extra });

  const addPet = () => navigation.navigate('AddPet', { backAfterSave: true });
  const findVet = () => navigation.navigate('VetList', { petId, petName, petSpecies });

  // ── Schedule card ──
  const renderScheduleItem = (item, i) => {
    const tone = vaccineTone(theme, item.status);
    const isOther = isOtherItem(item);
    const overdue = item.status === 'overdue';
    const focused = highlight === item.vaccine_key;
    const kind = isOther ? 'Other' : item.core ? 'Core' : 'Optional';
    return (
      <View
        key={item.vaccine_key}
        onLayout={(e) => {
          if (e.nativeEvent.layout.height > 0) cardYs.current[item.vaccine_key] = e.nativeEvent.layout.y;
        }}
      >
        <Card
          index={i}
          style={[
            overdue ? { borderColor: tone.fg, borderWidth: 1.5 } : null,
            focused ? { borderColor: theme.primary, borderWidth: 2 } : null,
          ]}
        >
          <View style={styles.cardTop}>
            <StatusBubble tone={tone} pulse={overdue} />
            <View style={styles.flex}>
              <Text style={[type.title, { color: theme.text }]}>{item.vaccine_name}</Text>
              {item.full_name && item.full_name !== item.vaccine_name ? (
                <Text style={[type.caption, { color: theme.textSecondary, marginTop: 1 }]}>{item.full_name}</Text>
              ) : null}
              <View style={styles.tagRow}>
                <Badge label={kind} tone={item.core && !isOther ? 'mint' : 'lavender'} size="sm" />
                <VaccineStatusBadge status={item.status} size="sm" />
              </View>
            </View>
          </View>

          <View style={styles.datesRow}>
            <DateTile
              label="Last given"
              value={item.last_given ? formatYmd(item.last_given) : '-'}
              meta={item.doses_given > 0 ? `${item.doses_given} dose${item.doses_given === 1 ? '' : 's'} recorded` : null}
            />
            <DateTile
              label="Next due"
              value={item.next_due_date ? formatYmd(item.next_due_date) : item.status === 'not_started' && item.core ? 'Not started' : '-'}
              valueColor={item.next_due_date ? tone.fg : undefined}
              meta={item.next_due_date ? `${dueLabel(item.days_until)}${item.next_due_source === 'schedule' ? ' · estimated' : ''}` : null}
            />
          </View>

          {item.dose_label || item.note || (!isOther && item.description) ? (
            <View style={styles.infoBlock}>
              {item.dose_label ? <InfoLine icon="arrow-forward-circle-outline" color={tone.fg}>Next: {item.dose_label}</InfoLine> : null}
              {item.note ? <InfoLine icon="information-circle-outline">{item.note}</InfoLine> : null}
              {!isOther && item.description ? <InfoLine icon="document-text-outline">{item.description}</InfoLine> : null}
            </View>
          ) : null}

          <View style={styles.cardActions}>
            <Button
              title="Record a dose"
              icon="add"
              variant={overdue ? 'primary' : 'soft'}
              size="sm"
              onPress={() => openForm({ vaccineName: item.vaccine_name })}
              accessibilityLabel={`Record a dose of ${item.vaccine_name} for ${petLabel}`}
            />
            {overdue && !isVet ? (
              <Button
                title="Find a vet"
                icon="search-outline"
                variant="secondary"
                size="sm"
                onPress={findVet}
                accessibilityLabel={`Find a vet for ${petLabel}`}
              />
            ) : null}
          </View>
        </Card>
      </View>
    );
  };

  // ── History timeline row ──
  const renderHistoryItem = (rec, i) => {
    const last = i === history.length - 1;
    return (
      <AnimatedListItem key={rec.id} index={i} style={styles.timelineRow}>
        <View style={styles.timelineRail}>
          <View style={[styles.railDot, { backgroundColor: theme.primaryLight, borderColor: theme.primary }]}>
            <Ionicons name="shield-checkmark" size={13} color={theme.primary} />
          </View>
          {!last ? <View style={[styles.railLine, { backgroundColor: theme.border }]} /> : null}
        </View>
        <Card
          style={styles.historyCard}
          onPress={() => navigation.navigate('VaccinationRecordDetail', { recordId: rec.id, record: rec, petName, petSpecies })}
          accessibilityLabel={`Open ${rec.vaccine_name} record from ${formatYmd(rec.administered_date)}`}
        >
          <View style={styles.histTop}>
            <Text style={[type.caption, styles.flex, { color: theme.textMuted }]}>{formatYmd(rec.administered_date)}</Text>
            {rec.certificate_url ? <Badge label="Certificate" icon="document-attach" tone="sky" size="sm" /> : null}
          </View>
          <View style={styles.histTitleRow}>
            <Text style={[type.title, styles.flex, { color: theme.text }]}>
              {rec.vaccine_name}{rec.dose_number ? `  · Dose ${rec.dose_number}` : ''}
            </Text>
            <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />
          </View>
          {rec.clinic_name || rec.vet?.name ? (
            <InfoLine icon="business-outline">
              {[rec.vet?.name ? withDr(rec.vet.name) : null, rec.clinic_name].filter(Boolean).join(' · ')}
            </InfoLine>
          ) : null}
          {rec.next_due_date ? (
            <InfoLine icon="calendar-outline">Next due: {formatYmd(rec.next_due_date)}</InfoLine>
          ) : null}
        </Card>
      </AnimatedListItem>
    );
  };

  // ── Protection overview (derived from the schedule items) ──
  // "On track" = given and not due soon ('up_to_date' or 'upcoming'); items
  // that need attention never count. The progress counts core vaccines only
  // (optional ones never given shouldn't look like a gap); it falls back to
  // every item when the species has no standard schedule.
  const items = schedule?.items || [];
  const isOnTrack = (it) => it.status === 'up_to_date' || it.status === 'upcoming';
  const coreItems = items.filter((it) => it.core && !isOtherItem(it));
  const coreBased = coreItems.length > 0;
  const progressItems = coreBased ? coreItems : items;
  const onTrack = progressItems.filter(isOnTrack).length;
  const needAttention = items.filter(scheduleNeedsAttention).length;
  const nextUp = items
    .filter((it) => it.status === 'upcoming' && it.next_due_date)
    .sort((a, b) => String(a.next_due_date).localeCompare(String(b.next_due_date)))[0];
  const allGood = items.length > 0 && needAttention === 0;
  const progressText = `${onTrack} of ${progressItems.length} ${coreBased ? 'core vaccines' : 'vaccines'} on track`;
  const heroText = needAttention
    ? `${progressText} · ${needAttention} need${needAttention === 1 ? 's' : ''} attention`
    : nextUp
      ? `Nothing overdue. Next: ${nextUp.vaccine_name} on ${formatYmd(nextUp.next_due_date)}`
      : 'All caught up';
  const countOf = (status) => items.filter((it) => it.status === status).length;
  const notStarted = countOf('not_started');

  const renderOverview = () => (
    <>
      {items.length > 0 ? (
        <FadeInView>
          <Card tint={allGood ? 'mint' : 'butter'} elevated={false} style={styles.heroCard}>
            <View style={styles.heroRow}>
              <View style={[styles.heroBubble, { backgroundColor: theme.surface }]}>
                <PawIcon size={26} color={theme.pastel[allGood ? 'mint' : 'butter'].fg} heart />
              </View>
              <View style={styles.flex}>
                <Text style={[type.title, { color: theme.text }]}>{possessive(petName)} protection</Text>
                <Text style={[type.small, { color: theme.textSecondary }]}>{heroText}</Text>
              </View>
            </View>
            <ProgressBar
              value={progressItems.length ? onTrack / progressItems.length : 0}
              tone={allGood ? 'mint' : 'butter'}
              height={10}
              showPaw
              style={{ marginTop: space.md }}
              accessibilityLabel={progressText}
            />
          </Card>
        </FadeInView>
      ) : null}
      {items.length > 0 ? (
        <>
          <View style={styles.statsRow}>
            <StatCard value={countOf('overdue')} label="Overdue" icon="alert-circle" tone="rose" countUp index={1} />
            <StatCard value={countOf('due_soon')} label="Due soon" icon="time" tone="butter" countUp index={2} />
            <StatCard
              value={items.filter(isOnTrack).length}
              label="On track"
              icon="shield-checkmark"
              tone="mint"
              countUp
              index={3}
            />
          </View>
          {notStarted > 0 ? (
            <Text style={[type.caption, styles.statsNote, { color: theme.textMuted }]}>
              + {notStarted} not started (no doses recorded)
            </Text>
          ) : null}
        </>
      ) : null}
    </>
  );

  // All-pets card: attention first, then the ones only coming up.
  const dueRows = [...upcoming.filter(needsAttention), ...upcoming.filter((v) => !needsAttention(v))];
  const shownDueRows = dueRows.slice(0, 5);
  const hasAttentionRows = shownDueRows.some(needsAttention);

  const noPets = !isVet && petsLoaded && !petsError && pets.length === 0 && !lockedPetId;
  const showPicker = !lockedPetId && !noPets;
  const mustPick = !lockedPetId && !petId && petsLoaded && !petsError && pets.length > 1;

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh} scrollRef={scrollRef}>
      <ScreenHeader
        title={lockedPetId ? `${possessive(petName)} vaccinations` : 'Vaccinations'}
        subtitle="Schedule, records and certificates"
      />

      {/* Vets don't get vaccine reminders; everyone else does. */}
      <RemindersOffNote enabled={role !== 'vet'} channelId="vaccinations" />

      {/* Due and coming up across all pets (the single-pet page has its own hero) */}
      {!lockedPetId && dueRows.length > 0 && (
        <FadeInView delay={60}>
          <Card style={[styles.dueCard, { borderColor: theme.pastel.butter.border }]}>
            <Text style={[type.title, styles.dueTitle, { color: theme.text }]}>Due and coming up ({dueRows.length})</Text>
            {shownDueRows.map((v, idx) => {
              const pet = pets.find((p) => p.id === v.pet_id);
              const firstComingUp = hasAttentionRows && !needsAttention(v) && needsAttention(shownDueRows[idx - 1] || {});
              return (
                <React.Fragment key={v.id || `${v.pet_id}-${v.vaccine_key || v.vaccine_name}`}>
                  {firstComingUp ? (
                    <Text style={[type.caption, styles.dueGroup, { color: theme.textMuted }]}>Coming up</Text>
                  ) : null}
                  <PressRow
                    onPress={() => focusVaccine(v.pet_id, { key: v.vaccine_key, name: v.vaccine_name })}
                    accessibilityLabel={`Show ${possessive(v.pet_name)} ${v.vaccine_name}`}
                    style={[
                      styles.dueRow,
                      idx > 0 && !firstComingUp && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
                      v.pet_id === petId && { backgroundColor: theme.surfaceAlt },
                      { borderRadius: radius.sm },
                    ]}
                  >
                    <Avatar name={v.pet_name} species={pet?.species} size={36} />
                    <View style={styles.flex}>
                      <Text style={[type.smallStrong, { color: theme.text }]} numberOfLines={1}>
                        {v.pet_name} · {v.vaccine_name}
                      </Text>
                      <Text style={[type.caption, { color: theme.textSecondary }]}>
                        {v.next_due_date ? `${formatYmd(v.next_due_date)} · ${dueLabel(v.days_until)}` : 'Not started'}
                      </Text>
                    </View>
                    <VaccineStatusBadge status={v.status} size="sm" showIcon={false} />
                  </PressRow>
                </React.Fragment>
              );
            })}
            {dueRows.length > 5 && (
              <Text style={[type.caption, { color: theme.textSecondary, marginTop: 6, textAlign: 'center' }]}>
                + {dueRows.length - 5} more
              </Text>
            )}
          </Card>
        </FadeInView>
      )}

      {showPicker ? (
        <View style={{ marginTop: space.sm }}>
          <PetPicker value={petId} onChange={selectPet} label="Pet" />
        </View>
      ) : null}

      {mustPick ? (
        <Text style={[type.small, styles.pickHint, { color: theme.textMuted }]}>Pick a pet to see their vaccines</Text>
      ) : null}

      {!petId && petsLoaded && petsError ? (
        <ErrorState message={petsError} onRetry={loadPets} />
      ) : null}

      {!petId && noPets ? (
        <EmptyState
          mascot="cat"
          title="No pets yet"
          message="Add your pet to start tracking their vaccines."
          action={<Button title="Add pet" icon="add" size="sm" onPress={addPet} />}
        />
      ) : null}

      {petId ? (
        <>
          <Button
            title={petName ? `Record a dose for ${petName}` : 'Record a dose'}
            icon="add-circle"
            onPress={() => openForm()}
            fullWidth
            style={{ marginBottom: space.sm }}
          />

          <SegmentedTabs
            options={[
              { key: 'schedule', label: 'Schedule' },
              { key: 'history', label: 'History', count: history.length ? history.length : undefined },
            ]}
            value={tab}
            onChange={setTab}
            style={{ marginBottom: space.md }}
          />

          {petLoading && !schedule ? (
            <ScheduleSkeleton />
          ) : petError && !schedule ? (
            <ErrorState message={petError} onRetry={() => loadPet(petId)} retrying={petLoading} />
          ) : (
            <>
              {petError ? <ErrorState compact message={petError} onRetry={() => loadPet(petId)} retrying={petLoading} /> : null}
              {visitedTabs.current.has('schedule') ? (
                <View
                  style={tab !== 'schedule' ? styles.hidden : null}
                  onLayout={(e) => {
                    if (e.nativeEvent.layout.height > 0) scheduleY.current = e.nativeEvent.layout.y;
                  }}
                >
                  {schedule?.message ? (
                    <View style={[styles.infoBanner, { backgroundColor: theme.infoSoft, borderRadius: radius.md }]}>
                      <Ionicons name="information-circle" size={18} color={theme.info} />
                      <Text style={[type.small, styles.flex, { color: theme.text }]}>{schedule.message}</Text>
                    </View>
                  ) : null}
                  {schedule?.supported && !schedule?.age_known && selectedPet && !isVet ? (
                    <Button
                      title={`Add ${possessive(petName)} age`}
                      icon="create-outline"
                      variant="soft"
                      size="sm"
                      onPress={() =>
                        navigation.navigate('PetDetail', {
                          petId,
                          petName,
                          petSpecies: selectedPet.species,
                          petBreed: selectedPet.breed,
                          petAvatar: selectedPet.avatar_url || null,
                          edit: true,
                        })
                      }
                      style={styles.ageBtn}
                    />
                  ) : null}

                  {renderOverview()}

                  {items.length === 0 ? (
                    <EmptyState
                      mascot="cat"
                      compact
                      title="Nothing on the schedule yet"
                      message={`No standard schedule for ${petLabel} yet. Use "Record a dose" to add vaccines you know about.`}
                    />
                  ) : (
                    <>
                      <SectionTitle title="Schedule" subtitle={'Tap "Record a dose" after each visit'} />
                      {items.map(renderScheduleItem)}
                    </>
                  )}

                  <View style={styles.disclaimer}>
                    <Ionicons name="shield-half-outline" size={14} color={theme.textMuted} />
                    <Text style={[type.caption, styles.flex, { color: theme.textMuted }]}>
                      Schedule based on WSAVA/AAHA guidelines. Your vet's advice always comes first.
                    </Text>
                  </View>
                </View>
              ) : null}
              {visitedTabs.current.has('history') ? (
                <View style={tab !== 'history' ? styles.hidden : null}>
                  {history.length === 0 ? (
                    <EmptyState
                      mascot="cat"
                      compact
                      tone="butter"
                      title="No records yet"
                      message={`No doses recorded for ${petLabel} yet.`}
                    />
                  ) : (
                    <View style={{ marginTop: space.xs }}>{history.map(renderHistoryItem)}</View>
                  )}
                </View>
              ) : null}
            </>
          )}
        </>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  bubbleWrap: { alignItems: 'center', justifyContent: 'center' },
  bubble: { alignItems: 'center', justifyContent: 'center' },
  dueCard: { borderWidth: 1, marginBottom: 6 },
  dueTitle: { marginBottom: 6 },
  dueGroup: { marginTop: 8, marginBottom: 2, paddingHorizontal: 6 },
  dueRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, paddingHorizontal: 6 },
  pickHint: { marginTop: -4, marginBottom: 10, marginLeft: 2 },
  ageBtn: { alignSelf: 'flex-start', marginTop: -2, marginBottom: 10 },
  heroCard: { marginTop: 0 },
  heroRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  heroBubble: { width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center' },
  statsRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
  statsNote: { textAlign: 'center', marginTop: 2, marginBottom: 2 },
  hidden: { display: 'none' },
  infoBanner: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, padding: 12, marginBottom: 8 },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  datesRow: { flexDirection: 'row', gap: 10, marginTop: 14 },
  dateTile: { flex: 1, paddingVertical: 10, paddingHorizontal: 12 },
  infoBlock: { marginTop: 10, gap: 4 },
  infoLine: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 2 },
  infoIcon: { marginTop: 2 },
  cardActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 14 },
  timelineRow: { flexDirection: 'row' },
  timelineRail: { width: 28, alignItems: 'center' },
  railDot: { width: 26, height: 26, borderRadius: 13, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', marginTop: 20 },
  railLine: { width: 2, flex: 1, marginTop: 4, marginBottom: -20, borderRadius: 1 },
  historyCard: { flex: 1, marginLeft: 8 },
  histTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  histTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, marginBottom: 2 },
  skelHero: { padding: 16, borderWidth: 1, marginVertical: 6 },
  disclaimer: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 16, paddingHorizontal: 4 },
});
