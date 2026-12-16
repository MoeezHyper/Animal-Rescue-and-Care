import React, { useState, useCallback, useRef, useEffect } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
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

// Pressable row with a springy press (used in the "Vaccines due" card).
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

export default function VaccinationManagementScreen({ navigation, route }) {
  const { theme, type, radius, space } = useTheme();
  const { user, role } = useAuth();
  const params = route?.params || {};

  const [petId, setPetId] = useState(params.petId || '');
  const [pets, setPets] = useState([]);
  const [tab, setTab] = useState(params.initialTab === 'history' ? 'history' : 'schedule');
  const [upcoming, setUpcoming] = useState([]);
  const [schedule, setSchedule] = useState(null);
  const [history, setHistory] = useState([]);
  // Opened with a petId → the focus effect loads it right away, so start in
  // the loading state (avoids a flash of the empty schedule before the skeleton).
  const [petLoading, setPetLoading] = useState(Boolean(params.petId));
  const [petError, setPetError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [petsLoaded, setPetsLoaded] = useState(false);
  const [petsError, setPetsError] = useState(null);
  const mounted = useMountedRef();
  const petIdRef = useRef(petId);
  petIdRef.current = petId;
  // Tabs mount on first view and then stay mounted (hidden when inactive), so
  // their entrance / count-up / pulse animations run once, not on every switch.
  const visitedTabs = useRef(new Set());
  visitedTabs.current.add(tab);

  const selectedPet = pets.find((p) => p.id === petId);
  const petName = selectedPet?.name || schedule?.pet?.name || params.petName || 'this pet';
  const petSpecies = selectedPet?.species || schedule?.pet?.species || '';

  // ── Due list across all of the user's pets (+ resync local reminders) ──
  const loadUpcoming = async ({ force = false } = {}) => {
    try {
      const cached = await getCachedVaccinations();
      if (mounted.current && Array.isArray(cached)) setUpcoming(cached);
      // Fresh (< 3 min, dropped whenever a record is added / edited / deleted)
      // → skip the request on a plain re-focus; reminders were synced when it
      // was fetched. Pull-to-refresh always refetches.
      if (Array.isArray(cached) && !force) return;
      const res = await vaccinationApi.getUpcoming();
      const fresh = res.data.vaccinations || [];
      setCachedVaccinations(fresh);
      syncVaccineReminders(fresh, user?.id);
      if (mounted.current) setUpcoming(fresh);
    } catch (e) {
      // Best-effort banner: keep the cached / previous list.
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
      setSchedule(sRes.data);
      setHistory(hRes.data.vaccinations || []);
    } catch (e) {
      if (mounted.current && petIdRef.current === id) setPetError(errorMessage(e, 'Could not load vaccinations.'));
    } finally {
      if (mounted.current && petIdRef.current === id) setPetLoading(false);
    }
  };

  const loadPets = async () => {
    try {
      const res = await petApi.getAll();
      if (!mounted.current) return;
      const list = res.data.pets || [];
      setPets(list);
      setPetsError(null);
      if (!petIdRef.current && list.length) {
        setPetId(list[0].id);
        petIdRef.current = list[0].id;
        loadPet(list[0].id);
      }
    } catch (e) {
      if (mounted.current) setPetsError(errorMessage(e, 'Could not load your pets.'));
    } finally {
      if (mounted.current) setPetsLoaded(true);
    }
  };

  useFocusEffect(
    useCallback(() => {
      loadUpcoming();
      loadPets();
      if (petIdRef.current) loadPet(petIdRef.current);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
  );

  const selectPet = (id) => {
    if (!id || id === petId) return;
    setPetId(id);
    petIdRef.current = id;
    visitedTabs.current = new Set(); // new pet → new content, animate it in once
    setSchedule(null);
    setHistory([]);
    loadPet(id);
  };

  // Re-opened with a different pet (e.g. from the dashboard "Vaccines due" card).
  useEffect(() => {
    if (params.petId && params.petId !== petIdRef.current) selectPet(params.petId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.petId]);

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([loadUpcoming({ force: true }), petIdRef.current ? loadPet(petIdRef.current) : loadPets()]);
    if (mounted.current) setRefreshing(false);
  };

  const openForm = (extra = {}) =>
    navigation.navigate('VaccinationRecordForm', { petId, petName, petSpecies, ...extra });

  // ── Schedule card ──
  const renderScheduleItem = (item, i) => {
    const tone = vaccineTone(theme, item.status);
    const isOther = String(item.vaccine_key).startsWith('other:');
    const overdue = item.status === 'overdue';
    const kind = isOther ? 'Other' : item.core ? 'Core' : 'Optional';
    return (
      <Card
        key={item.vaccine_key}
        index={i}
        style={overdue ? { borderColor: tone.fg, borderWidth: 1.5 } : null}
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
            value={item.last_given ? formatYmd(item.last_given) : '—'}
            meta={item.doses_given > 0 ? `${item.doses_given} dose${item.doses_given === 1 ? '' : 's'} recorded` : null}
          />
          <DateTile
            label="Next due"
            value={item.next_due_date ? formatYmd(item.next_due_date) : item.status === 'not_started' && item.core ? 'Start now' : '—'}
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

        <Button
          title="Record a dose"
          icon="add"
          variant={overdue ? 'primary' : 'soft'}
          size="sm"
          onPress={() => openForm({ vaccineName: item.vaccine_name })}
          accessibilityLabel={`Record a dose of ${item.vaccine_name}`}
          style={styles.recordBtn}
        />
      </Card>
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
              {[rec.vet?.name ? `Dr. ${rec.vet.name}` : null, rec.clinic_name].filter(Boolean).join(' · ')}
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
  // "On track" = given and not due within 14 days ('up_to_date' or 'upcoming'),
  // or a first dose that is scheduled for later. The progress counts core
  // vaccines only (optional ones never given shouldn't look like a gap); it
  // falls back to every item when the species has no standard schedule.
  const items = schedule?.items || [];
  const isOtherItem = (it) => String(it.vaccine_key).startsWith('other:');
  const isOnTrack = (it) => it.status === 'up_to_date' || it.status === 'upcoming';
  const coreItems = items.filter((it) => it.core && !isOtherItem(it));
  const coreBased = coreItems.length > 0;
  const progressItems = coreBased ? coreItems : items;
  const onTrack = progressItems.filter(isOnTrack).length;
  const needAttention = items.filter(
    (it) => it.status === 'overdue' || it.status === 'due_soon' || (it.status === 'not_started' && it.core && !isOtherItem(it))
  ).length;
  const allGood = items.length > 0 && needAttention === 0;
  const progressText = `${onTrack} of ${progressItems.length} ${coreBased ? 'core vaccines' : 'vaccines'} on track`;
  const summary = schedule?.summary;
  const notStarted = summary?.not_started || 0;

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
                <Text style={[type.title, { color: theme.text }]}>{petName}'s protection</Text>
                <Text style={[type.small, { color: theme.textSecondary }]}>
                  {allGood
                    ? 'All caught up! No vaccines due 🎉'
                    : `${progressText}${needAttention ? ` · ${needAttention} need${needAttention === 1 ? 's' : ''} attention` : ''}`}
                </Text>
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
      {summary ? (
        <>
          <View style={styles.statsRow}>
            <StatCard value={summary.overdue || 0} label="Overdue" icon="alert-circle" tone="rose" countUp index={1} />
            <StatCard value={summary.due_soon || 0} label="Due soon" icon="time" tone="butter" countUp index={2} />
            <StatCard
              value={(summary.up_to_date || 0) + (summary.upcoming || 0)}
              label="On track"
              icon="shield-checkmark"
              tone="mint"
              countUp
              index={3}
            />
          </View>
          {notStarted > 0 ? (
            <Text style={[type.caption, styles.statsNote, { color: theme.textMuted }]}>
              + {notStarted} not started yet (no doses recorded)
            </Text>
          ) : null}
        </>
      ) : null}
    </>
  );

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh}>
      <ScreenHeader
        title="Vaccinations"
        emoji="💉"
        tone="butter"
        subtitle="Shots, schedules and certificates in one cosy place"
      />

      {/* Vets don't get vaccine reminders; everyone else does. */}
      <RemindersOffNote enabled={role !== 'vet'} channelId="vaccinations" />

      {/* Due across all pets */}
      {upcoming.length > 0 && (
        <FadeInView delay={60}>
          <Card style={[styles.dueCard, { borderColor: theme.pastel.butter.border }]}>
            <View style={styles.dueHeader}>
              <View style={[styles.dueIcon, { backgroundColor: theme.pastel.butter.bg, borderRadius: radius.md }]}>
                <Ionicons name="notifications" size={18} color={theme.pastel.butter.fg} />
              </View>
              <Text style={[type.title, styles.flex, { color: theme.text }]}>Vaccines due ({upcoming.length})</Text>
            </View>
            {upcoming.slice(0, 5).map((v, idx) => {
              const pet = pets.find((p) => p.id === v.pet_id);
              return (
                <PressRow
                  key={v.id || `${v.pet_id}-${v.vaccine_key || v.vaccine_name}`}
                  onPress={() => selectPet(v.pet_id)}
                  accessibilityLabel={`Show ${v.pet_name}'s vaccinations`}
                  style={[
                    styles.dueRow,
                    idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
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
                      {v.next_due_date ? `${formatYmd(v.next_due_date)} · ${dueLabel(v.days_until)}` : 'No record yet — start now'}
                    </Text>
                  </View>
                  <VaccineStatusBadge status={v.status} size="sm" showIcon={false} />
                </PressRow>
              );
            })}
            {upcoming.length > 5 && (
              <Text style={[type.caption, { color: theme.textSecondary, marginTop: 6, textAlign: 'center' }]}>
                + {upcoming.length - 5} more
              </Text>
            )}
          </Card>
        </FadeInView>
      )}

      <View style={{ marginTop: space.sm }}>
        <PetPicker value={petId} onChange={selectPet} label="Pet" />
      </View>
      {petId && !selectedPet && params.petName ? (
        <Text style={[type.small, { color: theme.textSecondary, marginTop: -6, marginBottom: 10 }]}>
          Showing: 🐾 {params.petName}
        </Text>
      ) : null}

      {!petId && petsLoaded && petsError ? (
        <ErrorState message={petsError} onRetry={loadPets} />
      ) : null}

      {!petId && petsLoaded && !petsError && pets.length === 0 ? (
        <EmptyState
          mascot="cat"
          title="No pets yet"
          message="Add your first furry friend to start tracking their vaccines."
        />
      ) : null}

      {petId ? (
        <>
          <Button
            title="Add Vaccination Record"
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
          ) : petError ? (
            <ErrorState message={petError} onRetry={() => loadPet(petId)} retrying={petLoading} />
          ) : (
            <>
              {visitedTabs.current.has('schedule') ? (
                <View style={tab !== 'schedule' ? styles.hidden : null}>
                  {schedule?.message ? (
                    <View style={[styles.infoBanner, { backgroundColor: theme.infoSoft, borderRadius: radius.md }]}>
                      <Ionicons name="information-circle" size={18} color={theme.info} />
                      <Text style={[type.small, styles.flex, { color: theme.text }]}>{schedule.message}</Text>
                    </View>
                  ) : null}

                  {renderOverview()}

                  {items.length === 0 ? (
                    <EmptyState
                      mascot="cat"
                      compact
                      title="No vaccines to show yet."
                      message={`Once ${petName}'s details are in, their schedule will appear here.`}
                    />
                  ) : (
                    <>
                      <SectionTitle title="Schedule" subtitle="Tap “Record a dose” after each visit" icon="calendar-outline" />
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
                      message={`No vaccination records for ${petName} yet.`}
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
  dueHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6 },
  dueIcon: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  dueRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, paddingHorizontal: 6 },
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
  recordBtn: { marginTop: 14, alignSelf: 'flex-start' },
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
