import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, Image, Alert, Pressable,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../../context/ThemeContext';
import { adoptionApi } from '../../api/index';
import {
  Screen, ScreenHeader, Card, Button, Badge, Chip, Input, Avatar, EmptyState, ErrorState, SkeletonList,
  Mascot, SuccessBurst,
} from '../../ui';
import { SheetOverlay } from '../../components/ReportActionModal';
import {
  HOME_TYPE_OPTIONS, LISTING_STATUS_LABELS, REQUEST_STATUS_LABELS, formatDate, callPhone, speciesEmoji,
} from '../../utils/adoption';
import { errorMessage, useMountedRef, useSingleFlight } from '../../utils/screenHelpers';
import { invalidateAdoptionQueries } from '../../utils/queryKeys';

// Request statuses the theme has no colour for get a neutral one.
const REQUEST_BADGE_STATUS = { withdrawn: 'closed' };

// ── Local primitives ─────────────────────────────────────────────────────────

// Icon + label + value line on an applicant card. Hidden when there's no value.
function Detail({ icon, label, value, onPress }) {
  const { theme, type, radius } = useTheme();
  if (!value) return null;
  const body = (
    <>
      <View style={[styles.detailIcon, { backgroundColor: onPress ? theme.primaryLight : theme.surfaceAlt, borderRadius: radius.xs }]}>
        <Ionicons name={icon} size={14} color={onPress ? theme.primary : theme.icon} />
      </View>
      <Text style={[type.small, styles.detailLabel, { color: theme.textMuted }]}>{label}</Text>
      <Text style={[type.smallStrong, styles.flex1, { color: onPress ? theme.primary : theme.text }]}>{value}</Text>
      {onPress ? <Ionicons name="call" size={14} color={theme.primary} /> : null}
    </>
  );
  if (!onPress) return <View style={styles.detailRow}>{body}</View>;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Call ${value}`}
      style={({ pressed }) => [styles.detailRow, { opacity: pressed ? 0.6 : 1 }]}
    >
      {body}
    </Pressable>
  );
}

const FILTERS = ['all', 'pending', 'approved', 'rejected', 'withdrawn'];

export default function ManageAdoptionRequestsScreen({ navigation, route }) {
  const { theme, type, radius, space } = useTheme();
  const { listingId, petName } = route.params || {};
  const [listing, setListing] = useState(null);
  const [requests, setRequests] = useState([]);
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [decision, setDecision] = useState(null); // { request, status }
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useMountedRef();
  const guard = useSingleFlight();
  const reqId = useRef(0);
  const [burst, setBurst] = useState(0);
  const pendingAlert = useRef(null); // shown once the approve celebration finishes

  // If the screen goes away before the celebration ends (its timer is cleared
  // on unmount), still show the result — it's the only place auto_rejected is reported.
  useEffect(() => () => {
    const a = pendingAlert.current;
    pendingAlert.current = null;
    if (a) Alert.alert(a[0], a[1]);
  }, []);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    try {
      const res = await adoptionApi.getRequests(listingId);
      if (!mounted.current || id !== reqId.current) return;
      setListing(res.data.listing || null);
      setRequests(res.data.requests || []);
      setError('');
    } catch (e) {
      if (mounted.current && id === reqId.current) setError(errorMessage(e, 'Could not load applications.'));
    } finally {
      if (mounted.current && id === reqId.current) setLoading(false);
    }
  }, [listingId, mounted]);

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    if (mounted.current) setRefreshing(false);
  };

  const retry = () => { setLoading(true); setError(''); load(); };

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const name = listing?.pet_name || petName || 'this pet';
  const pendingCount = requests.filter((r) => r.status === 'pending').length;
  const shown = filter === 'all' ? requests : requests.filter((r) => r.status === filter);
  const canDecide = listing && listing.status !== 'adopted';

  const openDecision = (request, status) => { setNote(''); setDecision({ request, status }); };

  const doDecide = (current) => guard(async () => {
    if (!current) return;
    const { request, status } = current;
    setSaving(true);
    try {
      const res = await adoptionApi.updateRequest(request.id, status, note.trim() || undefined);
      invalidateAdoptionQueries();
      if (!mounted.current) return;
      setDecision(null);
      if (status === 'approved') {
        const n = res.data?.auto_rejected || 0;
        pendingAlert.current = ['🎉 Adoption approved', `${name} is now marked as adopted by ${request.requester?.name || 'the applicant'}.${n ? ` ${n} other pending application${n === 1 ? ' was' : 's were'} declined automatically.` : ''}`];
        setBurst((b) => b + 1);
      }
      await load();
    } catch (err) {
      Alert.alert('Could not update', errorMessage(err));
    } finally {
      if (mounted.current) setSaving(false);
    }
  });

  // Approving is irreversible — confirm before sending.
  const confirmDecision = () => {
    const current = decision;
    if (!current || saving) return;
    if (current.status !== 'approved') {
      doDecide(current);
      return;
    }
    const others = pendingCount - 1;
    Alert.alert(
      'Approve this adoption?',
      `${name} will be marked as adopted by ${current.request.requester?.name || 'this applicant'}.` +
        (others > 0 ? ` The other ${others} pending application${others === 1 ? '' : 's'} will be declined automatically.` : ''),
      [{ text: 'Cancel', style: 'cancel' }, { text: 'Approve', onPress: () => doDecide(current) }],
    );
  };

  const closeDecision = () => { if (!saving) setDecision(null); };

  const showPendingAlert = () => {
    const a = pendingAlert.current;
    pendingAlert.current = null;
    if (a && mounted.current) Alert.alert(a[0], a[1]);
  };

  const toggleMeeting = () => guard(async () => {
    if (!listing) return;
    setToggling(true);
    try {
      await adoptionApi.updateListing(listing.id, { status: listing.status === 'available' ? 'pending' : 'available' });
      invalidateAdoptionQueries();
      await load();
    } catch (err) {
      Alert.alert('Could not update', errorMessage(err));
    } finally {
      if (mounted.current) setToggling(false);
    }
  });

  const homeLabel = (v) => HOME_TYPE_OPTIONS.find((h) => h.value === v)?.label;
  const approving = decision?.status === 'approved';

  return (
    <View style={[styles.flex1, { backgroundColor: theme.background }]}>
      <Screen refreshing={refreshing} onRefresh={onRefresh}>
        <ScreenHeader
          title="Applications"
          emoji="📨"
          tone="rose"
          subtitle={`for ${name}${pendingCount ? ` · ${pendingCount} awaiting review` : ''}`}
        />

        {listing && (canDecide ? (
          <Card index={0}>
            <View style={styles.listingRow}>
              {listing.images?.[0] ? (
                <Image source={{ uri: listing.images[0] }} style={[styles.listingThumb, { borderRadius: radius.md }]} accessibilityIgnoresInvertColors />
              ) : (
                <View style={[styles.listingThumb, styles.center, { backgroundColor: theme.primaryLight, borderRadius: radius.md }]}>
                  <Text style={{ fontSize: 24 }}>{speciesEmoji(listing.species)}</Text>
                </View>
              )}
              <View style={styles.flex1}>
                <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>{name}</Text>
                <Badge status={listing.status} label={LISTING_STATUS_LABELS[listing.status]} size="sm" dot style={{ marginTop: 4 }} />
              </View>
            </View>
            {/* Own row so the name and status pill keep their width on narrow phones. */}
            <Button
              title={listing.status === 'available' ? 'Meeting arranged' : 'Reopen'}
              icon={listing.status === 'available' ? 'people-outline' : 'refresh'}
              size="sm"
              variant="secondary"
              loading={toggling}
              onPress={toggleMeeting}
              fullWidth
              style={{ marginTop: space.md }}
            />
          </Card>
        ) : (
          <Card index={0} tint="lavender">
            <View style={styles.listingRow}>
              <Mascot name="heart" size={56} />
              <View style={styles.flex1}>
                <Text style={[type.title, { color: theme.pastel.lavender.fg }]}>🎉 Adopted</Text>
                <Text style={[type.small, { color: theme.text }]}>{name} has found a forever home. Thank you for helping!</Text>
              </View>
            </View>
          </Card>
        ))}

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipRow}
          style={{ flexGrow: 0, marginHorizontal: -space.screen }}
        >
          {FILTERS.map((f) => {
            const n = f === 'all' ? requests.length : requests.filter((r) => r.status === f).length;
            return (
              <Chip
                key={f}
                size="sm"
                label={`${f === 'all' ? 'All' : REQUEST_STATUS_LABELS[f].charAt(0) + REQUEST_STATUS_LABELS[f].slice(1).toLowerCase()} (${n})`}
                selected={filter === f}
                onPress={() => setFilter(f)}
              />
            );
          })}
        </ScrollView>

        {loading ? (
          <SkeletonList count={3} />
        ) : error ? (
          <ErrorState message={error} onRetry={retry} />
        ) : shown.length === 0 ? (
          requests.length ? (
            <EmptyState emoji="🔍" tone="sky" compact title="No applications with this status" message="Try another filter above." />
          ) : (
            <EmptyState
              mascot="heart"
              tone="rose"
              title="No applications yet"
              message={`The right human for ${name} is out there — new applications will appear here.`}
            />
          )
        ) : shown.map((r, i) => (
          <Card key={r.id} index={i + 1}>
            <View style={styles.applicantRow}>
              <Avatar uri={r.requester?.avatar_url} name={r.requester?.name || 'Applicant'} size={48} />
              <View style={styles.flex1}>
                <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>{r.requester?.name || 'Applicant'}</Text>
                <Text style={[type.caption, { color: theme.textMuted }]}>Applied {formatDate(r.created_at)}</Text>
              </View>
              <Badge status={REQUEST_BADGE_STATUS[r.status] || r.status} label={REQUEST_STATUS_LABELS[r.status]} size="sm" />
            </View>

            <View style={[styles.message, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
              <Ionicons name="chatbubble-ellipses" size={16} color={theme.pastel.rose.fg} style={styles.quoteIcon} />
              <Text style={[type.body, styles.flex1, { color: theme.text }]}>“{r.message}”</Text>
            </View>

            <Detail icon="mail-outline" label="Email" value={r.requester?.email} />
            <Detail icon="call-outline" label="Phone" value={r.phone} onPress={r.phone ? () => callPhone(r.phone) : null} />
            <Detail icon="location-outline" label="Address" value={r.address} />
            <Detail icon="home-outline" label="Home" value={homeLabel(r.home_type)} />
            <Detail icon="paw-outline" label="Other pets" value={r.has_other_pets ? 'Yes' : 'No'} />
            <Detail icon="happy-outline" label="Children" value={r.has_children ? 'Yes' : 'No'} />
            {!!r.experience && (
              <View style={[styles.noteBox, { backgroundColor: theme.pastel.sky.bg, borderRadius: radius.md }]}>
                <Ionicons name="school-outline" size={15} color={theme.pastel.sky.fg} style={{ marginTop: 2 }} />
                <Text style={[type.small, styles.flex1, { color: theme.text }]}>{r.experience}</Text>
              </View>
            )}
            {!!r.decision_note && (
              <View style={[styles.noteBox, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
                <Ionicons name="create-outline" size={15} color={theme.textSecondary} style={{ marginTop: 2 }} />
                <Text style={[type.small, styles.flex1, { color: theme.textSecondary }]}>Note: {r.decision_note}</Text>
              </View>
            )}

            {r.status === 'pending' && canDecide && (
              <View style={[styles.actions, { borderTopColor: theme.border }]}>
                <Button title="Approve" icon="checkmark-circle" size="sm" onPress={() => openDecision(r, 'approved')} style={styles.flex1} />
                <Button
                  title="Reject"
                  icon={<Ionicons name="close-circle-outline" size={15} color={theme.error} />}
                  size="sm"
                  variant="secondary"
                  textStyle={{ color: theme.error }}
                  onPress={() => openDecision(r, 'rejected')}
                  style={styles.flex1}
                />
              </View>
            )}
          </Card>
        ))}
      </Screen>

      {/* Approve celebration (the confirmation alert follows when it ends). */}
      <SuccessBurst play={burst} size={280} onDone={showPendingAlert} />

      {/* Decision sheet with optional note — an in-screen overlay, not an RN Modal
          (dev builds forward hardware-keyboard keys typed in a Modal to the reload shortcut). */}
      <SheetOverlay visible={!!decision} onRequestClose={closeDecision}>
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: theme.card,
              borderColor: theme.border,
              borderTopLeftRadius: radius.xl,
              borderTopRightRadius: radius.xl,
              // Tab-stack screen: the tab bar below already covers the bottom safe area.
              paddingBottom: space.xl,
            },
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: theme.borderStrong }]} />
          <View style={styles.sheetHead}>
            <View style={[styles.sheetIcon, { backgroundColor: approving ? theme.successSoft : theme.errorSoft }]}>
              <Ionicons name={approving ? 'heart' : 'close'} size={22} color={approving ? theme.success : theme.error} />
            </View>
            <View style={styles.flex1}>
              <Text style={[type.h3, { color: theme.text }]}>
                {approving ? 'Approve application' : 'Reject application'}
              </Text>
              <Text style={[type.small, { color: theme.textSecondary }]}>
                {decision?.request?.requester?.name || 'Applicant'} will see your note.
              </Text>
            </View>
          </View>
          {approving && (
            <View style={[styles.noteBox, { backgroundColor: theme.pastel.butter.bg, borderRadius: radius.md, marginTop: 0, marginBottom: space.md }]}>
              <Ionicons name="information-circle-outline" size={16} color={theme.pastel.butter.fg} style={{ marginTop: 1 }} />
              <Text style={[type.caption, styles.flex1, { color: theme.pastel.butter.fg }]}>
                Approving marks {name} as adopted and can't be undone.
              </Text>
            </View>
          )}
          <Input
            label="Note (optional)"
            value={note}
            onChangeText={setNote}
            placeholder={approving ? 'e.g. Welcome! Call me to plan the pick-up.' : 'e.g. We are looking for a home with a garden.'}
            multiline
            numberOfLines={3}
            maxLength={500}
            autoCapitalize="sentences"
            hint={`${note.length}/500`}
          />
          <View style={styles.sheetActions}>
            <Button title="Cancel" variant="secondary" onPress={closeDecision} disabled={saving} style={styles.flex1} />
            <Button
              title={approving ? 'Approve' : 'Reject'}
              icon={approving ? 'checkmark-circle' : 'close-circle'}
              variant={approving ? 'primary' : 'danger'}
              loading={saving}
              onPress={confirmDecision}
              style={styles.flex1}
            />
          </View>
        </View>
      </SheetOverlay>
    </View>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  listingRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  listingThumb: { width: 52, height: 52 },
  chipRow: { gap: 8, paddingVertical: 10, paddingHorizontal: 20 },
  applicantRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  message: { flexDirection: 'row', gap: 8, padding: 12, marginVertical: 12 },
  quoteIcon: { marginTop: 3 },
  detailRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 },
  detailIcon: { width: 26, height: 26, alignItems: 'center', justifyContent: 'center' },
  detailLabel: { width: 76 },
  noteBox: { flexDirection: 'row', gap: 8, padding: 10, marginTop: 10 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 14, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  sheet: { paddingHorizontal: 20, paddingTop: 10, borderWidth: 1, borderBottomWidth: 0 },
  grabber: { width: 40, height: 5, borderRadius: 3, alignSelf: 'center', marginBottom: 14 },
  sheetHead: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 },
  sheetIcon: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  sheetActions: { flexDirection: 'row', gap: 10, marginTop: 4 },
});
