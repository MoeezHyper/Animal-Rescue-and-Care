import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, Image, Share, Alert, Linking, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, {
  Easing, Extrapolation, FadeIn, FadeOut, LinearTransition, ReduceMotion,
  interpolate, interpolateColor, useAnimatedStyle, useSharedValue, withDelay, withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { reportApi } from '../api/index';
import {
  Screen, BackButton, Button, Card, Badge, EmptyState, ErrorState, PawIcon, Skeleton, SkeletonCard,
  FadeInView, useToast, AnimatedPressable, usePressScale, timingConfig, fadeIn,
} from '../ui';
import ReportActionModal from '../components/ReportActionModal';
import AssignRescuerSheet from '../components/AssignRescuerSheet';
import {
  STATUS_STEPS, STATUS_LABELS, hasCoords, hideStartFor, openInMaps, formatDateTime,
} from '../utils/streetReports';
import { errorMessage, useMountedRef, useSingleFlight } from '../utils/screenHelpers';
import { invalidateReportQueries, qk, TTL } from '../utils/queryKeys';
import { useCachedQuery } from '../hooks/useCachedQuery';

const STEP_ICON = {
  pending: 'time',
  in_progress: 'medkit',
  resolved: 'checkmark',
  closed: 'archive',
};

const STATUS_BLURB = {
  pending: 'Waiting for a rescuer to pick up this case.',
  in_progress: 'A rescuer is working on this case.',
  resolved: 'The animal has been helped.',
  closed: 'This case is closed.',
};

// Expand/collapse motion: the group card and each section resize with a short
// eased layout transition; the body fades in once the space has opened up and
// fades out quickly on collapse (clipped by the section). All skipped with the
// OS Reduce Motion setting.
const SECTION_LAYOUT = LinearTransition.duration(260).easing(Easing.out(Easing.cubic)).reduceMotion(ReduceMotion.System);
const BODY_IN = FadeIn.duration(220).delay(90).reduceMotion(ReduceMotion.System);
const BODY_OUT = FadeOut.duration(120).reduceMotion(ReduceMotion.System);

// "House 4, Street 12, F-7/2, Islamabad, Islamabad Capital Territory 44000, Pakistan"
// → "F-7/2, Islamabad": drop postcodes and repeats, trim the trailing country and
// region (only when there are enough parts to spare), keep the last two parts.
function shortArea(address) {
  if (!address) return '';
  const seen = new Set();
  const parts = String(address)
    .split(',')
    .map((p) => p.trim().replace(/\s+\d{4,6}$/, ''))
    .filter((p) => {
      if (!p || /^\d[\d\s-]*$/.test(p)) return false;
      const k = p.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  if (parts.length >= 3) parts.pop(); // country
  if (parts.length >= 4) parts.pop(); // region / province
  return parts.slice(-2).join(', ');
}

function areaCity(address) {
  const area = shortArea(address);
  if (!area) return '';
  const parts = area.split(',').map((p) => p.trim());
  // A bare "City, Country" address is kept whole by shortArea - the city is the first part.
  if (parts.length === 2 && area === String(address).trim()) return parts[0];
  return parts[parts.length - 1];
}

// First clause of the free-text condition ("Injured leg, bleeding" → "Injured leg").
function shortCondition(text) {
  if (!text) return '';
  const first = String(text).split(/[,.;\n]/)[0].trim();
  return first.length > 32 ? `${first.slice(0, 31).trimEnd()}…` : first;
}

// One dot of the stepper. Its fill colour cross-fades as the shared progress
// value reaches it (no scale pop: structural UI never overshoots), so the
// stepper animates on mount and whenever the status changes. With Reduce
// Motion the progress timing jumps straight to its end value.
function StepDot({ progress, index, status, done }) {
  const { theme } = useTheme();
  const off = theme.surface;
  const offBorder = theme.borderStrong;
  const on = theme.primary;
  const style = useAnimatedStyle(() => {
    const t = interpolate(progress.value, [index - 0.45, index], [0, 1], Extrapolation.CLAMP);
    return {
      backgroundColor: interpolateColor(t, [0, 1], [off, on]),
      borderColor: interpolateColor(t, [0, 1], [offBorder, on]),
    };
  });
  return (
    <Animated.View style={[styles.stepDot, style]}>
      <Ionicons name={STEP_ICON[status] || 'ellipse'} size={12} color={done ? theme.onPrimary : theme.textMuted} />
    </Animated.View>
  );
}

// Connector between step index-1 and index; fills left → right.
function StepLine({ progress, index }) {
  const { theme } = useTheme();
  const fill = useAnimatedStyle(() => ({
    width: `${interpolate(progress.value, [index - 1, index], [0, 100], Extrapolation.CLAMP)}%`,
  }));
  return (
    <View style={[styles.stepLine, { backgroundColor: theme.border }]}>
      <Animated.View style={[styles.stepLineFill, { backgroundColor: theme.primary }, fill]} />
    </View>
  );
}

// Stepper: closed straight from pending skips the middle steps.
function StatusStepper({ report }) {
  const { theme, type, motion } = useTheme();
  const timelineStatuses = new Set((report.timeline || []).map((t) => t.status).filter(Boolean));
  const skipped = report.status === 'closed' && !timelineStatuses.has('in_progress');
  const steps = skipped ? ['pending', 'closed'] : STATUS_STEPS;
  const current = steps.indexOf(report.status);
  const progress = useSharedValue(-0.6);

  useEffect(() => {
    progress.value = withDelay(
      motion.duration.base,
      withTiming(current, { duration: Math.min(700, 360 + Math.max(0, current) * 160), reduceMotion: ReduceMotion.System }),
    );
  }, [current, progress, motion.duration.base]);

  return (
    <View style={styles.stepper} accessibilityLabel={`Status: ${STATUS_LABELS[report.status] || report.status}`}>
      {steps.map((s, i) => {
        const done = i <= current;
        return (
          <React.Fragment key={s}>
            {i > 0 && <StepLine progress={progress} index={i} />}
            <View style={styles.step}>
              <StepDot progress={progress} index={i} status={s} done={done} />
              <Text
                style={[
                  type.caption,
                  styles.stepLabel,
                  { color: done ? theme.text : theme.textMuted },
                  i === current && [type.smallStrong, { color: theme.primary }],
                ]}
              >
                {skipped && s === 'closed' ? 'Closed (invalid)' : STATUS_LABELS[s]}{' '}
              </Text>
            </View>
          </React.Fragment>
        );
      })}
    </View>
  );
}

// Small labelled value with a pastel icon bubble.
function InfoRow({ icon, label, value, tone = 'mint', children }) {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[tone] || theme.pastel.mint;
  return (
    <View style={styles.infoRow}>
      <View style={[styles.infoIcon, { backgroundColor: p.bg, borderRadius: radius.sm }]}>
        <Ionicons name={icon} size={16} color={p.fg} />
      </View>
      <View style={styles.flex}>
        <Text style={[type.caption, { color: theme.textSecondary }]}>{label}</Text>
        {children || <Text style={[type.body, { color: theme.text }]} selectable>{value}</Text>}
      </View>
    </View>
  );
}

// One line of the summary card: small icon + a single truncated line.
function FactLine({ icon, children, strong }) {
  const { theme, type } = useTheme();
  return (
    <View style={styles.factLine}>
      {icon === 'paw'
        ? <PawIcon size={14} color={theme.textMuted} />
        : <Ionicons name={icon} size={14} color={strong ? theme.primary : theme.textMuted} />}
      <Text
        numberOfLines={1}
        style={[strong ? type.smallStrong : type.small, styles.flex, { color: strong ? theme.text : theme.textSecondary }]}
      >
        {children}
      </Text>
    </View>
  );
}

// Tappable section header + body, collapsed unless defaultExpanded. The header
// carries a short hint on the right and a chevron that rotates as the section
// opens. A new openSignal value (a counter) opens it, e.g. after a save.
function Collapsible({ icon, title, hint, first = false, defaultExpanded = false, openSignal = 0, children }) {
  const { theme, type, radius } = useTheme();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const turn = useSharedValue(defaultExpanded ? 1 : 0);
  const { animatedStyle, handlers } = usePressScale(0.985, false, { opacityTo: 0.85 });

  useEffect(() => {
    if (openSignal) setExpanded(true);
  }, [openSignal]);

  useEffect(() => {
    turn.value = withTiming(expanded ? 1 : 0, timingConfig(240));
  }, [expanded, turn]);

  const chevronStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 180}deg` }] }));

  return (
    <Animated.View layout={SECTION_LAYOUT} style={styles.section}>
      {!first && <View style={[styles.sectionDivider, { backgroundColor: theme.border }]} />}
      <AnimatedPressable
        {...handlers}
        onPress={() => setExpanded((v) => !v)}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={hint ? `${title}, ${hint}` : title}
        accessibilityHint={expanded ? 'Hides these details' : 'Shows these details'}
        style={[styles.sectionHead, animatedStyle]}
      >
        <View style={[styles.sectionIcon, { backgroundColor: theme.primaryLight, borderRadius: radius.sm }]}>
          <Ionicons name={icon} size={16} color={theme.primary} />
        </View>
        {/* The title keeps its width; the hint takes what is left and truncates first. */}
        <Text style={[type.title, styles.sectionTitle, { color: theme.text }]} numberOfLines={1}>{title}</Text>
        <Text style={[type.small, styles.sectionHint, { color: theme.textMuted }]} numberOfLines={1}>
          {hint || ''}
        </Text>
        <Animated.View style={chevronStyle}>
          <Ionicons name="chevron-down" size={18} color={theme.textSecondary} />
        </Animated.View>
      </AnimatedPressable>
      {expanded && (
        <Animated.View entering={BODY_IN} exiting={BODY_OUT} style={styles.sectionBody}>
          {children}
        </Animated.View>
      )}
    </Animated.View>
  );
}

export default function ReportDetailScreen({ route, navigation }) {
  const { theme, type, radius, space, shadow, isDark } = useTheme();
  const { user, role } = useAuth();
  const toast = useToast();
  const { id, reportNumber } = route?.params || {};
  // A report handed over by the list shows at once; the full one (timeline,
  // notes) comes from the cache or the server.
  const seeded = route?.params?.report || null;
  const reportId = id || seeded?.id;
  // Cached per report: instant on return, refetched on focus when stale and
  // after any report change (invalidateReportQueries).
  const reportQ = useCachedQuery(
    reportId || reportNumber ? qk.report(reportId, reportNumber) : null,
    () => (reportId ? reportApi.getOne(reportId) : reportApi.track(reportNumber)).then((res) => res.data.report || null),
    { ttl: TTL.reports },
  );
  const report = reportQ.data || seeded;
  const loading = !report?.timeline && reportQ.loading;
  const { refreshing, refresh: onRefresh, setData: setReport, refetch: load } = reportQ;
  const loadError = reportQ.error;
  const notFound = loadError?.status === 404;
  const error = loadError
    ? (notFound ? 'Report not found' : errorMessage(loadError, 'Could not load this report.'))
    : null;
  const [modal, setModal] = useState(null); // 'status' | 'note' | null
  const [assigning, setAssigning] = useState(false); // admin rescuer picker
  const [timelineOpen, setTimelineOpen] = useState(0); // bumped after a save to open the Timeline
  const [accepting, setAccepting] = useState(false);
  const mounted = useMountedRef();
  const guard = useSingleFlight();

  const staff = role === 'ngo' || role === 'admin';
  const isReporter = report && user?.id && report.reporter_id === user.id;
  const canEditStatus = staff && report && (role === 'admin' || !report.assigned_to || report.assigned_to === user?.id);
  const canAccept = role === 'ngo' && report && !report.assigned_to && ['pending', 'in_progress'].includes(report.status);
  const canAssign = role === 'admin' && report && ['pending', 'in_progress'].includes(report.status);
  const canNote = report && (staff || isReporter);
  const writesAsReporter = !!isReporter && !staff;

  // After a save: show the new version and open the Timeline so the change is visible.
  const afterSave = (updated) => {
    if (updated) setReport(updated);
    else load();
    setTimelineOpen((n) => n + 1);
  };

  const retry = onRefresh;

  const share = () => Share.share({
    message: `Street animal report ${report.report_number}${report.species ? ` (${report.species})` : ''}, status: ${STATUS_LABELS[report.status]}.${hasCoords(report) ? `\nLocation: https://www.google.com/maps/search/?api=1&query=${report.latitude},${report.longitude}` : ''}`,
  }).catch(() => {});

  const accept = () => guard(async () => {
    setAccepting(true);
    try {
      const res = await reportApi.assign(report.id);
      invalidateReportQueries();
      if (mounted.current) {
        afterSave(res.data?.report || null);
        toast.success(`${report.report_number} accepted. Thank you for helping!`);
      }
    } catch (err) {
      Alert.alert('Could not accept case', errorMessage(err));
      // Someone may have taken it meanwhile: show the latest version.
      if (mounted.current) load();
    } finally {
      if (mounted.current) setAccepting(false);
    }
  });

  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Dashboard'));

  if (loading) {
    return (
      <Screen scroll={false}>
        <View style={styles.topRow}><BackButton onPress={goBack} /></View>
        <Skeleton height={14} width={90} style={{ marginBottom: space.sm }} />
        <Skeleton height={26} width="60%" style={{ marginBottom: space.lg }} />
        <Skeleton height={220} radius={radius.lg} style={{ marginBottom: space.sm }} />
        <SkeletonCard />
        <SkeletonCard />
      </Screen>
    );
  }

  if (!report) {
    const missing = notFound || !error;
    return (
      <Screen refreshing={refreshing} onRefresh={onRefresh}>
        <View style={styles.topRow}><BackButton onPress={goBack} /></View>
        <EmptyState
          mascot="oops"
          title={missing ? 'Report not found' : error}
          message={missing
            ? (reportNumber
              ? `No report with the ID ${reportNumber}. Check the ID and try again.`
              : 'It may have been removed. Pull to refresh or go back.')
            : 'Pull to refresh or try again in a moment.'}
          action={(
            <View style={styles.emptyActions}>
              <Button title="Try again" icon="refresh" size="sm" onPress={retry} />
              <Button title="Go back" icon="arrow-back" size="sm" variant="secondary" onPress={goBack} />
            </View>
          )}
        />
      </Screen>
    );
  }

  const timeline = report.timeline || [];
  const urgencyTone = report.urgency && theme.status[report.urgency];
  const assigneeName = report.assignee?.name;
  const hasAnimalInfo = !!(report.species || report.animal_condition || report.description);
  const facts = [report.species, shortCondition(report.animal_condition), shortArea(report.address)].filter(Boolean).join(' · ');
  const city = areaCity(report.address);

  // Staff / reporter actions - same conditions as before, always visible.
  const actions = [];
  if (canAccept) {
    actions.push(
      <Button key="accept" title="Accept case" icon="hand-left-outline" onPress={accept} loading={accepting} fullWidth />,
    );
  }
  if (canAssign) {
    actions.push(
      <Button key="assign" title="Assign rescuer" icon="people-outline" onPress={() => setAssigning(true)} fullWidth />,
    );
  }
  if (canEditStatus && report.status !== 'closed') {
    actions.push(
      <Button key="status" title="Change status" icon="swap-horizontal" variant={canAccept || canAssign ? 'secondary' : 'primary'} onPress={() => setModal('status')} fullWidth style={styles.actionBtn} />,
    );
  }
  if (canNote) {
    actions.push(
      <Button key="note" title="Add note" icon="create-outline" variant="secondary" onPress={() => setModal('note')} fullWidth style={styles.actionBtn} />,
    );
  }
  // Three buttons: the first gets its own full-width line, the other two share one.
  const leadAction = actions.length === 3 ? actions[0] : null;
  const rowActions = leadAction ? actions.slice(1) : actions;

  return (
    <View style={styles.flex}>
      <Screen refreshing={refreshing} onRefresh={onRefresh}>
        <View style={styles.topRow}>
          <BackButton onPress={goBack} />
          <Button title="Share" icon="share-social-outline" variant="soft" size="sm" onPress={share} />
        </View>

        <FadeInView>
          <Text style={[type.overline, { color: theme.textSecondary }]}>Report ID</Text>
          <View style={styles.idRow}>
            <Text style={[type.h1, styles.flex, { color: theme.text }]} selectable accessibilityRole="header">
              {report.report_number}
            </Text>
          </View>
          <Text style={[type.caption, { color: theme.textMuted, marginTop: space.xxs }]}>
            Reported {formatDateTime(report.created_at)}
            {report.updated_at && report.updated_at !== report.created_at ? ` · Updated ${formatDateTime(report.updated_at)}` : ''}
          </Text>
        </FadeInView>

        {!!error && <ErrorState compact message={error} onRetry={onRefresh} retrying={refreshing} />}

        <Animated.View entering={fadeIn(60, 240)} style={[styles.photoWrap, { borderRadius: radius.lg }]}>
          {report.image_url ? (
            <Image
              source={{ uri: report.image_url }}
              style={[styles.photo, { borderRadius: radius.lg, backgroundColor: theme.skeleton }]}
              resizeMode="cover"
              accessibilityLabel={`Photo of the reported ${report.species || 'animal'}`}
            />
          ) : (
            <View
              style={[
                styles.photo,
                styles.noPhoto,
                { borderRadius: radius.lg, backgroundColor: theme.surfaceAlt, borderColor: theme.borderStrong },
              ]}
            >
              <View style={[styles.noPhotoIcon, { backgroundColor: theme.surface }]}>
                <Ionicons name="camera-outline" size={28} color={theme.textMuted} />
              </View>
              <Text style={[type.small, { color: theme.textSecondary }]}>No photo attached{' '}</Text>
            </View>
          )}
          <View style={styles.photoBadges}>
            <Badge status={report.status} dot />
            {!!report.urgency && (
              <Badge
                status={report.urgency}
                icon={report.urgency === 'critical' || report.urgency === 'high' ? 'alert-circle' : undefined}
                label={`${String(report.urgency).toUpperCase()} URGENCY`}
              />
            )}
          </View>
        </Animated.View>

        {/* Summary: where the case stands, in one glance. */}
        <Card index={0}>
          <StatusStepper report={report} />
          <View style={[styles.summaryDivider, { backgroundColor: theme.border }]} />
          <Text style={[type.bodyStrong, { color: theme.text }]}>
            {STATUS_BLURB[report.status] || STATUS_LABELS[report.status] || report.status}
          </Text>
          {(!!facts || !!assigneeName) && (
            <View style={styles.facts}>
              {!!facts && <FactLine icon="paw">{facts}</FactLine>}
              {!!assigneeName && <FactLine icon="shield-checkmark" strong>Rescuer: {assigneeName}</FactLine>}
            </View>
          )}
        </Card>

        {actions.length > 0 && (
          <FadeInView index={1} style={styles.actions}>
            {leadAction && <View style={styles.actionFull}>{leadAction}</View>}
            <View style={styles.actionRow}>
              {rowActions.map((btn) => (
                <View key={btn.key} style={styles.flex}>{btn}</View>
              ))}
            </View>
          </FadeInView>
        )}

        {/* Details: collapsed by default, opened on demand. */}
        <FadeInView
          index={2}
          layout={SECTION_LAYOUT}
          style={[
            styles.group,
            {
              backgroundColor: theme.card,
              borderColor: theme.border,
              borderRadius: radius.lg,
              borderWidth: isDark ? 1 : StyleSheet.hairlineWidth,
            },
            shadow.md,
          ]}
        >
          <Collapsible first icon="paw" title="Animal details" hint={report.species || (hasAnimalInfo ? null : 'Not added')}>
            {!!report.species && <InfoRow icon="paw-outline" label="Species" value={report.species} tone="peach" />}
            {!!report.animal_condition && <InfoRow icon="bandage-outline" label="Condition" value={report.animal_condition} tone="peach" />}
            {!!report.description && <InfoRow icon="chatbubble-ellipses-outline" label="Description" value={report.description} tone="peach" />}
            {!hasAnimalInfo && (
              <Text style={[type.small, styles.bodyNote, { color: theme.textMuted }]}>No details were added.</Text>
            )}
          </Collapsible>

          <Collapsible icon="location" title="Location" hint={city || (hasCoords(report) ? 'Pinned' : 'Not set')}>
            <View style={[styles.mapTile, { backgroundColor: theme.pastel.sky.bg, borderColor: theme.pastel.sky.border, borderRadius: radius.md }]}>
              <View style={[styles.pin, { backgroundColor: theme.surface }]}>
                <Ionicons name="location" size={22} color={urgencyTone ? urgencyTone.fg : theme.pastel.sky.fg} />
              </View>
              <View style={styles.flex}>
                <Text style={[type.bodyStrong, { color: theme.text }]} selectable>
                  {report.address || 'Address not provided'}
                </Text>
                {hasCoords(report) && (
                  <Text style={[type.caption, styles.coords, { color: theme.textSecondary }]} selectable>
                    {`${Number(report.latitude).toFixed(6)}, ${Number(report.longitude).toFixed(6)}`}
                  </Text>
                )}
              </View>
            </View>
            <Button title="Open in Google Maps" icon="map-outline" variant="secondary" onPress={() => openInMaps(report)} style={{ marginTop: space.md }} />
          </Collapsible>

          <Collapsible icon="people" title="Rescue coordination" hint={assigneeName ? 'Assigned' : 'Unassigned'}>
            <InfoRow
              icon={assigneeName ? 'shield-checkmark-outline' : 'hourglass-outline'}
              label="Rescuer"
              value={assigneeName || 'Not yet assigned'}
              tone={assigneeName ? 'mint' : 'butter'}
            />
            {!!report.reporter && (staff || role === 'vet') && (
              <InfoRow icon="person-outline" label="Reporter" tone="mint">
                <Pressable
                  disabled={!report.reporter.email}
                  onPress={() => Linking.openURL(`mailto:${report.reporter.email}?subject=${encodeURIComponent(`Report ${report.report_number}`)}`).catch(() => {})}
                  accessibilityRole={report.reporter.email ? 'link' : undefined}
                  accessibilityLabel={report.reporter.email ? `Email ${report.reporter.name || 'reporter'}` : undefined}
                  style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
                >
                  <Text style={[type.body, { color: theme.text }]}>{report.reporter.name || 'Reporter'}</Text>
                  {!!report.reporter.email && (
                    <View style={styles.mailRow}>
                      <Ionicons name="mail-outline" size={14} color={theme.primary} />
                      <Text style={[type.smallStrong, styles.flex, { color: theme.primary }]}>{report.reporter.email}</Text>
                    </View>
                  )}
                </Pressable>
              </InfoRow>
            )}
          </Collapsible>

          <Collapsible
            icon="time"
            title="Timeline"
            defaultExpanded={timeline.length > 1 || !!isReporter}
            openSignal={timelineOpen}
            hint={timeline.length ? `${timeline.length} update${timeline.length === 1 ? '' : 's'}` : 'None yet'}
          >
            {timeline.length === 0 && (
              <View style={styles.emptyTimeline}>
                <PawIcon size={18} color={theme.textMuted} />
                <Text style={[type.small, { color: theme.textSecondary }]}>No updates yet.{' '}</Text>
              </View>
            )}
            {timeline.map((t, i) => {
              const tone = t.status ? theme.status[t.status] || { bg: theme.primaryLight, fg: theme.primary } : null;
              return (
                <FadeInView
                  key={t.id || `${t.created_at}-${i}`}
                  index={i}
                  from="fade"
                  delay={120}
                  style={styles.tlRow}
                >
                  <View style={styles.tlRail}>
                    <View
                      style={[
                        styles.tlDot,
                        tone
                          ? { backgroundColor: tone.bg, borderColor: tone.fg }
                          : { backgroundColor: theme.pastel.butter.bg, borderColor: theme.pastel.butter.fg },
                      ]}
                    >
                      <Ionicons
                        name={t.status ? STEP_ICON[t.status] || 'ellipse' : 'chatbubble-outline'}
                        size={11}
                        color={tone ? tone.fg : theme.pastel.butter.fg}
                      />
                    </View>
                    {i < timeline.length - 1 && <View style={[styles.tlLine, { backgroundColor: theme.border }]} />}
                  </View>
                  <View style={[styles.tlBody, i === timeline.length - 1 && styles.tlBodyLast]}>
                    <View style={styles.tlHead}>
                      {t.status ? <Badge status={t.status} size="sm" /> : <Badge label="NOTE" tone="butter" icon="create-outline" size="sm" />}
                      <Text style={[type.caption, styles.tlTime, { color: theme.textMuted }]}>{formatDateTime(t.created_at)}</Text>
                    </View>
                    {!!t.note && (
                      <View style={[styles.tlNote, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
                        <Text style={[type.small, { color: theme.text }]}>{t.note}</Text>
                      </View>
                    )}
                    {!!t.user?.name && (
                      <Text style={[type.caption, styles.tlBy, { color: theme.textSecondary }]}>
                        by {t.user.name}{t.user.role && t.user.role !== 'user' ? ` (${t.user.role.toUpperCase()})` : ''}
                      </Text>
                    )}
                  </View>
                </FadeInView>
              );
            })}
          </Collapsible>
        </FadeInView>
      </Screen>

      <ReportActionModal
        visible={!!modal}
        mode={modal || 'status'}
        report={report}
        hideStart={hideStartFor(report, role)}
        isReporter={writesAsReporter}
        onClose={() => setModal(null)}
        onDone={afterSave}
      />

      {role === 'admin' && (
        <AssignRescuerSheet
          visible={assigning}
          report={report}
          onClose={() => setAssigning(false)}
          onAssigned={afterSave}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 },
  emptyActions: { flexDirection: 'row', gap: 10, flexWrap: 'wrap', justifyContent: 'center' },
  idRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 },
  photoWrap: { marginTop: 16, marginBottom: 6 },
  photo: { width: '100%', height: 220 },
  noPhoto: { alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderStyle: 'dashed', gap: 8 },
  noPhotoIcon: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center' },
  photoBadges: { position: 'absolute', top: 12, left: 12, right: 12, flexDirection: 'row', flexWrap: 'wrap', gap: 6 },

  // compact stepper
  stepper: { flexDirection: 'row', alignItems: 'flex-start' },
  step: { alignItems: 'center', width: 66, flexShrink: 1 },
  stepDot: { width: 26, height: 26, borderRadius: 13, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  stepLine: { flex: 1, height: 3, borderRadius: 2, marginTop: 11.5, marginHorizontal: -12, overflow: 'hidden' },
  stepLineFill: { height: '100%', borderRadius: 2 },
  stepLabel: { marginTop: 6, textAlign: 'center' },

  // summary card
  summaryDivider: { height: StyleSheet.hairlineWidth * 2, marginVertical: 14 },
  facts: { gap: 6, marginTop: 10 },
  factLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },

  // action row
  actions: { gap: 10, marginTop: 8, marginBottom: 4 },
  actionFull: { alignSelf: 'stretch' },
  actionRow: { flexDirection: 'row', gap: 10 },
  actionBtn: { paddingHorizontal: 12 },

  // collapsible group
  group: { marginTop: 12, marginBottom: 6 },
  section: { overflow: 'hidden' },
  sectionDivider: { height: StyleSheet.hairlineWidth * 2, marginLeft: 58 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, minHeight: 58, paddingVertical: 12 },
  sectionIcon: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  sectionTitle: { flexShrink: 0, maxWidth: '62%' },
  sectionHint: { flex: 1, textAlign: 'right' },
  sectionBody: { paddingHorizontal: 16, paddingBottom: 14, paddingTop: 2 },
  bodyNote: { marginBottom: 4 },

  infoRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 12 },
  infoIcon: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  mailRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  mapTile: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderWidth: 1 },
  pin: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  coords: { marginTop: 2, fontVariant: ['tabular-nums'] },
  emptyTimeline: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingBottom: 2 },
  tlRow: { flexDirection: 'row' },
  tlRail: { width: 26, alignItems: 'center' },
  tlDot: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  tlLine: { width: 2, flex: 1, marginVertical: 3, borderRadius: 1 },
  tlBody: { flex: 1, paddingLeft: 8, paddingBottom: 16 },
  tlBodyLast: { paddingBottom: 2 },
  tlHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 22 },
  tlTime: { flex: 1, textAlign: 'right' },
  tlNote: { padding: 10, marginTop: 6 },
  tlBy: { marginTop: 4 },
});
