import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, Image, Alert, Pressable, useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { LinearGradient } from 'expo-linear-gradient';
import { setStatusBarStyle } from 'expo-status-bar';
import { useTheme } from '../../context/ThemeContext';
import { adoptionApi } from '../../api/index';
import {
  Screen, BackButton, Card, Button, Badge, Avatar, EmptyState, ErrorState, Skeleton, SkeletonText,
  Mascot, PawIcon, PawPattern, SuccessBurst, FadeInView, fadeIn, timingConfig, useToast,
} from '../../ui';
import { possessive } from '../ai/checks';
import {
  LISTING_STATUS_LABELS, REQUEST_STATUS_LABELS, formatAge, formatDate, SpeciesGlyph, capitalize, roleLabel, callPhone,
  meetingCaption, withdrawMessage, pendingApplicationsError,
} from '../../utils/adoption';
import { errorMessage, useMountedRef, useSingleFlight } from '../../utils/screenHelpers';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import { invalidateAdoptionQueries, qk, TTL } from '../../utils/queryKeys';

const HERO_HEIGHT = 300;
const CARD_OVERLAP = 32; // the name card covers this much of the photo
// Request statuses the theme has no colour for get a neutral one.
const REQUEST_BADGE_STATUS = { withdrawn: 'closed' };

// ── Local primitives ─────────────────────────────────────────────────────────

// Carousel page dot that stretches when active.
function Dot({ active, onPress, label }) {
  const { theme } = useTheme();
  const w = useSharedValue(active ? 20 : 8);
  useEffect(() => { w.value = withTiming(active ? 20 : 8, timingConfig(200)); }, [active, w]);
  const style = useAnimatedStyle(() => ({ width: w.value }));
  return (
    <Pressable onPress={onPress} hitSlop={8} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active }}>
      <Animated.View style={[styles.dot, { backgroundColor: active ? theme.primary : theme.borderStrong }, style]} />
    </Pressable>
  );
}

// Icon bubble + title at the top of a card.
function CardTitle({ icon, title, tone = 'mint', right }) {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[tone];
  return (
    <View style={styles.cardTitle}>
      <View style={[styles.titleBubble, { backgroundColor: p.bg, borderRadius: radius.sm }]}>
        <Ionicons name={icon} size={17} color={p.fg} />
      </View>
      <Text style={[type.title, styles.flex1, { color: theme.text }]} numberOfLines={1}>{title}</Text>
      {right ? <View>{right}</View> : null}
    </View>
  );
}

function MetaLine({ icon, children }) {
  const { theme, type } = useTheme();
  return (
    <View style={styles.metaLine}>
      <Ionicons name={icon} size={15} color={theme.textMuted} />
      <Text style={[type.small, styles.flex1, { color: theme.textSecondary }]}>{children}</Text>
    </View>
  );
}

// Yes / no health line.
function HealthRow({ ok, label, icon }) {
  const { theme, type, radius } = useTheme();
  return (
    <View style={styles.healthRow}>
      <View style={[styles.healthIcon, { backgroundColor: ok ? theme.successSoft : theme.surfaceAlt, borderRadius: radius.sm }]}>
        <Ionicons name={ok ? icon : 'remove'} size={16} color={ok ? theme.success : theme.textMuted} />
      </View>
      <Text style={[type.bodyStrong, styles.flex1, { color: theme.text }]}>{label}</Text>
      <Text style={[type.smallStrong, { color: ok ? theme.success : theme.textSecondary }]}>{ok ? 'Yes' : 'No / unknown'}{' '}</Text>
    </View>
  );
}

// Listings whose approval has already been celebrated this session.
const CELEBRATED_LISTINGS = new Set();

// One-time burst for an approved applicant, started after its card has entered.
function ApprovedCelebration({ listingId }) {
  const [play, setPlay] = useState(false);
  useEffect(() => {
    if (CELEBRATED_LISTINGS.has(listingId)) return undefined;
    const t = setTimeout(() => setPlay(true), 450);
    return () => clearTimeout(t);
  }, [listingId]);
  return <SuccessBurst play={play} size={200} onDone={() => CELEBRATED_LISTINGS.add(listingId)} />;
}

function DetailSkeleton({ onBack }) {
  const { radius, space } = useTheme();
  return (
    <Screen>
      <BackButton onPress={onBack} style={{ marginBottom: space.lg }} />
      <View accessibilityLabel="Loading pet" accessibilityRole="progressbar">
        <Skeleton height={240} radius={radius.xl} />
        <Skeleton width="55%" height={24} style={{ marginTop: space.xl }} />
        <Skeleton width="35%" height={14} style={{ marginTop: space.sm }} />
        <View style={styles.factsGrid}>
          {[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} width="31%" height={64} radius={radius.md} />)}
        </View>
        <SkeletonText lines={4} />
      </View>
    </Screen>
  );
}

export default function AdoptionListingDetailScreen({ navigation, route }) {
  const { theme, type, radius, space, pastelFor, shadow, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const id = route.params?.id;
  const [photo, setPhoto] = useState(0);
  const [pastPhoto, setPastPhoto] = useState(false);
  const [busy, setBusy] = useState(false);
  const carousel = useRef(null);
  const mounted = useMountedRef();
  const guard = useSingleFlight();
  const toast = useToast();
  const photoWidth = width;

  // Cached per listing; refetched when stale on focus and after any adoption
  // change (apply, withdraw, status update, edit).
  const { data, error: loadError, loading: firstLoad, refreshing, refresh, refetch } = useCachedQuery(
    id ? qk.adoptionListing(id) : null,
    () => adoptionApi.getListing(id).then((res) => res.data.listing || null),
    { ttl: TTL.adoptions },
  );
  const notFound = !id || loadError?.status === 404;
  const listing = notFound ? null : data || null;
  const loading = !!id && firstLoad;
  const error = notFound
    ? 'This listing is no longer available.'
    : loadError ? errorMessage(loadError, 'Could not load this listing.') : '';
  const load = refetch;

  const onRefresh = refresh;
  const retry = refresh;

  const goToPhoto = (i) => {
    setPhoto(i);
    carousel.current?.scrollTo({ x: i * photoWidth, animated: true });
  };

  const withdraw = () => {
    Alert.alert('Withdraw application?', withdrawMessage(listing.pet_name), [
      { text: 'Keep it', style: 'cancel' },
      {
        text: 'Withdraw', style: 'destructive', onPress: () => guard(async () => {
          setBusy(true);
          try { await adoptionApi.withdrawRequest(listing.my_request.id); invalidateAdoptionQueries(); await load(); }
          catch (err) { Alert.alert('Could not withdraw', errorMessage(err)); }
          finally { if (mounted.current) setBusy(false); }
        }),
      },
    ]);
  };

  const setStatus = (status) => guard(async () => {
    setBusy(true);
    try { await adoptionApi.updateListing(listing.id, { status }); invalidateAdoptionQueries(); await load(); }
    catch (err) { Alert.alert('Could not update', errorMessage(err)); }
    finally { if (mounted.current) setBusy(false); }
  });

  // Open applications must be answered before a listing can go (the server
  // refuses with 409 too). Same words as the server's message.
  const showPendingBlock = (message) => {
    Alert.alert("Can't remove it yet", message, [
      { text: 'Not now', style: 'cancel' },
      {
        text: 'Review applications',
        onPress: () => navigation.navigate('ManageAdoptionRequests', { listingId: listing.id, petName: listing.pet_name }),
      },
    ]);
  };

  const remove = () => {
    const pendingCount = Number(listing.request_counts?.pending) || 0;
    if (listing.is_mine && pendingCount > 0) {
      showPendingBlock(pendingCount === 1
        ? 'This listing has 1 pending application. Approve or decline it first.'
        : `This listing has ${pendingCount} pending applications. Approve or decline them first.`);
      return;
    }
    Alert.alert('Remove listing?', `${possessive(listing.pet_name)} listing will be deleted.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove', style: 'destructive', onPress: () => guard(async () => {
          setBusy(true);
          try {
            await adoptionApi.deleteListing(listing.id);
            invalidateAdoptionQueries();
            toast.success(`${possessive(listing.pet_name)} listing removed`);
            if (mounted.current) navigation.goBack();
          } catch (err) {
            if (mounted.current) setBusy(false);
            const pending = pendingApplicationsError(err);
            if (pending) {
              // The counts on screen were stale: refresh them, then explain.
              invalidateAdoptionQueries();
              load().catch(() => {});
              if (mounted.current) showPendingBlock(pending.message);
              return;
            }
            Alert.alert('Could not remove', errorMessage(err));
          }
        }),
      },
    ]);
  };

  // A photo runs under the status bar: light icons over the dark top fade
  // while this screen is in front, then back to the theme's style. Once the photo
  // has scrolled away the light page is under them, so the theme's style again.
  const hasPhoto = !loading && (listing?.images?.length || 0) > 0;
  useFocusEffect(
    useCallback(() => {
      if (!hasPhoto) return undefined;
      const own = isDark ? 'light' : 'dark';
      setStatusBarStyle(pastPhoto ? own : 'light', true);
      return () => setStatusBarStyle(own);
    }, [hasPhoto, isDark, pastPhoto]),
  );

  if (loading) return <DetailSkeleton onBack={() => navigation.goBack()} />;

  const images = listing?.images || [];
  const my = listing?.my_request;

  if (!listing) {
    return (
      <Screen>
        <BackButton onPress={() => navigation.goBack()} style={{ marginBottom: space.lg }} />
        {notFound || !id ? (
          <EmptyState
            mascot="heart"
            tone="rose"
            title="No longer available"
            message={error || 'Listing not found'}
            action={(
              <Button
                title="Browse pets"
                icon="paw-outline"
                size="sm"
                onPress={() => navigation.navigate('AdoptTab', { screen: 'AdoptionHome' })}
              />
            )}
          />
        ) : (
          <ErrorState message={error || 'Listing not found'} onRetry={retry} />
        )}
      </Screen>
    );
  }

  const heroPastel = theme.pastel[pastelFor(listing.pet_name || listing.id)];
  const heroHeight = HERO_HEIGHT + insets.top;

  const facts = [
    { label: 'Species', value: listing.species, species: listing.species },
    { label: 'Breed', value: listing.breed, icon: 'ribbon-outline' },
    { label: 'Age', value: formatAge(listing.age_years), icon: 'calendar-outline' },
    {
      label: 'Gender',
      value: capitalize(listing.gender),
      icon: listing.gender === 'female' ? 'female' : listing.gender === 'male' ? 'male' : 'help-circle-outline',
    },
    { label: 'Size', value: capitalize(listing.size), icon: 'resize-outline' },
    { label: 'Color', value: listing.color, icon: 'color-palette-outline' },
  ];

  const applyButton = listing.can_apply ? (
    <Button
      title={my ? 'Apply again' : 'Apply to adopt'}
      icon="heart"
      size="lg"
      fullWidth
      onPress={() => navigation.navigate('ApplyForAdoption', { listing })}
    />
  ) : undefined;

  return (
    <Screen
      padded={false}
      edges={[]}
      footer={applyButton}
      refreshing={refreshing}
      onRefresh={onRefresh}
      // edges={[]} draws the photo under the status bar; keep the paw below it.
      refreshOffset={insets.top}
      // The card reaches the middle of the status bar here.
      scrollProps={{ passY: heroHeight - CARD_OVERLAP - insets.top / 2, onPass: setPastPhoto }}
      contentContainerStyle={{ paddingTop: 0, paddingBottom: applyButton ? space.lg : space.xxxl }}
    >
      {/* Hero photos */}
      <Animated.View entering={fadeIn(0, 240)} style={{ height: heroHeight }}>
        {images.length > 0 ? (
          <ScrollView
            ref={carousel}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={(e) => setPhoto(Math.round(e.nativeEvent.contentOffset.x / photoWidth))}
            style={{ width: photoWidth, height: heroHeight }}
          >
            {images.map((uri, i) => (
              <Image
                key={`${i}-${uri}`}
                source={{ uri }}
                style={{ width: photoWidth, height: heroHeight }}
                resizeMode="cover"
                accessibilityLabel={`Photo ${i + 1} of ${listing.pet_name}`}
              />
            ))}
          </ScrollView>
        ) : (
          <View style={[styles.noPhoto, { height: heroHeight, backgroundColor: heroPastel.bg, paddingTop: insets.top }]}>
            <PawPattern color={heroPastel.fg} opacity={0.08} />
            <SpeciesGlyph species={listing.species} size={96} />
          </View>
        )}

        {images.length > 0 ? (
          <LinearGradient
            pointerEvents="none"
            colors={['rgba(0,0,0,0.45)', 'rgba(0,0,0,0)']}
            style={[styles.topFade, { height: insets.top + 72 }]}
          />
        ) : null}

        <View style={[styles.heroTop, { top: insets.top + space.sm }]}>
          <BackButton onPress={() => navigation.goBack()} style={shadow.sm} />
          {images.length > 1 && (
            <View style={[styles.photoCount, { backgroundColor: theme.surface, borderRadius: radius.pill }, shadow.sm]}>
              <Ionicons name="images-outline" size={13} color={theme.text} />
              <Text style={[type.caption, { color: theme.text }]}>{photo + 1}/{images.length}{' '}</Text>
            </View>
          )}
        </View>

        {images.length > 1 && (
          <View style={[styles.dots, { backgroundColor: theme.surface, borderRadius: radius.pill }]}>
            {images.map((uri, i) => (
              <Dot key={`${i}-${uri}`} active={i === photo} onPress={() => goToPhoto(i)} label={`Show photo ${i + 1}`} />
            ))}
          </View>
        )}
      </Animated.View>

      <View style={{ paddingHorizontal: space.screen }}>
        {/* Name card overlapping the hero */}
        <Card index={0} style={[styles.nameCard, { borderRadius: radius.xl }]} padding={space.xl}>
          <View style={styles.nameRow}>
            <Text style={[type.h1, styles.flex1, { color: theme.text }]} numberOfLines={2}>{listing.pet_name}</Text>
            {/* Decorative paw-and-heart glyph (not a button). */}
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <PawIcon size={26} color={theme.pastel.rose.fg} heart heartColor={theme.card} />
            </View>
          </View>
          <View style={styles.badgeRow}>
            <Badge status={listing.status} label={LISTING_STATUS_LABELS[listing.status]} dot />
            {!!listing.is_vaccinated && <Badge label="Vaccinated" tone="mint" icon="shield-checkmark" />}
          </View>
          {!!listing.location && <MetaLine icon="location-outline">{listing.location}</MetaLine>}
          <MetaLine icon="time-outline">Posted {formatDate(listing.created_at)}</MetaLine>
        </Card>

        {!!error && <ErrorState compact message={error} onRetry={onRefresh} />}

        {/* Applicant view */}
        {!listing.can_manage && my && (
          <Card index={1}>
            <CardTitle
              icon="mail-outline"
              title="Your application"
              tone="rose"
              right={<Badge status={REQUEST_BADGE_STATUS[my.status] || my.status} label={REQUEST_STATUS_LABELS[my.status]} size="sm" />}
            />
            <Text style={[type.caption, { color: theme.textMuted }]}>Sent {formatDate(my.created_at)}</Text>
            {my.status === 'approved' && (
              <View style={[styles.approvedBox, { backgroundColor: theme.successSoft, borderRadius: radius.md }]}>
                <Text style={[type.bodyStrong, { color: theme.success }]}>
                  Congratulations! Contact the poster below to arrange pick-up.
                </Text>
                <ApprovedCelebration listingId={listing.id} />
              </View>
            )}
            {!!my.decision_note && (
              <View style={[styles.hintBox, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
                <Ionicons name="chatbubble-ellipses-outline" size={15} color={theme.textSecondary} />
                <Text style={[type.small, styles.flex1, { color: theme.textSecondary }]}>{my.decision_note}</Text>
              </View>
            )}
            {my.status === 'pending' && (
              <Button title="Withdraw application" icon="arrow-undo-outline" variant="ghost" size="sm" loading={busy} onPress={withdraw} style={{ marginTop: space.md }} />
            )}
          </Card>
        )}

        {/* Profile facts */}
        <View style={styles.factsGrid}>
          {facts.map((f, i) => (
            <FadeInView key={f.label} index={i} from="fade" delay={80} style={styles.factCell}>
              <View style={[styles.fact, { backgroundColor: theme.card, borderColor: theme.border, borderRadius: radius.md }]}>
                <View style={[styles.factIcon, { backgroundColor: theme.primaryLight }]}>
                  {f.species ? <SpeciesGlyph species={f.species} size={14} /> : <Ionicons name={f.icon} size={14} color={theme.primary} />}
                </View>
                <Text style={[type.caption, { color: theme.textMuted }]}>{f.label}</Text>
                <Text style={[type.smallStrong, { color: theme.text }]} numberOfLines={2}>{f.value || '-'}</Text>
              </View>
            </FadeInView>
          ))}
        </View>

        <Card index={1}>
          <CardTitle icon="medkit-outline" title="Health" tone="mint" />
          <HealthRow ok={listing.is_vaccinated} label="Vaccinated" icon="shield-checkmark" />
          <HealthRow ok={listing.is_neutered} label="Neutered / spayed" icon="checkmark" />
          {!!listing.health_notes && (
            <Text style={[type.body, { color: theme.textSecondary, marginTop: space.sm }]}>{listing.health_notes}</Text>
          )}
        </Card>

        {!!listing.description && (
          <Card index={2}>
            <CardTitle icon="book-outline" title={`About ${listing.pet_name}`} tone="peach" />
            <Text style={[type.body, { color: theme.textSecondary }]}>{listing.description}</Text>
          </Card>
        )}

        <Card index={3}>
          <CardTitle icon={listing.poster?.role === 'ngo' ? 'business-outline' : 'person-outline'} title="Posted by" tone="sky" />
          <View style={styles.posterRow}>
            <Avatar name={listing.poster?.name || 'Unknown'} size={48} emoji={listing.poster?.role === 'ngo' ? '🏥' : undefined} />
            <View style={styles.flex1}>
              <Text style={[type.title, { color: theme.text }]}>{listing.poster?.name || 'Unknown'}</Text>
              <Text style={[type.small, { color: theme.textSecondary }]}>{roleLabel(listing.poster?.role)}</Text>
            </View>
          </View>
          {!!listing.poster?.email && <MetaLine icon="mail-outline">{listing.poster.email}</MetaLine>}
          {!!listing.contact_phone && (
            <Button
              title={listing.contact_phone}
              icon="call"
              variant="soft"
              size="sm"
              onPress={() => callPhone(listing.contact_phone)}
              accessibilityLabel={`Call ${listing.contact_phone}`}
              style={{ marginTop: space.md, alignSelf: 'flex-start' }}
            />
          )}
          {!listing.contact_phone && !listing.can_manage && (
            <View style={[styles.hintBox, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
              <Ionicons name="lock-closed-outline" size={14} color={theme.textMuted} />
              <Text style={[type.caption, styles.flex1, { color: theme.textSecondary }]}>
                Contact details are shared once your application is approved.
              </Text>
            </View>
          )}
        </Card>

        {/* Poster / admin controls */}
        {listing.can_manage && (
          <Card index={4}>
            <CardTitle icon="settings-outline" title="Manage listing" tone="lavender" />
            <Button
              title={`Applications (${listing.request_counts?.total || 0}${listing.request_counts?.pending ? ` · ${listing.request_counts.pending} to review` : ''})`}
              icon="mail-unread-outline"
              onPress={() => navigation.navigate('ManageAdoptionRequests', { listingId: listing.id, petName: listing.pet_name })}
              style={{ marginBottom: space.sm }}
            />
            {listing.status !== 'adopted' && (
              <>
                <Button
                  title="Edit listing"
                  icon="create-outline"
                  variant="secondary"
                  onPress={() => navigation.navigate('PostAdoption', { listing })}
                  style={{ marginBottom: space.sm }}
                />
                <Button
                  title={listing.status === 'available' ? 'Mark meeting arranged' : 'Mark available again'}
                  icon={listing.status === 'available' ? 'people-outline' : 'refresh'}
                  variant="secondary"
                  loading={busy}
                  onPress={() => setStatus(listing.status === 'available' ? 'pending' : 'available')}
                />
                <Text style={[type.caption, { color: theme.textMuted, marginTop: space.xs, marginBottom: space.sm }]}>
                  {meetingCaption(listing.status)}
                </Text>
                <Button title="Remove listing" icon="trash-outline" variant="danger" disabled={busy} onPress={() => !busy && remove()} />
              </>
            )}
            {listing.status === 'adopted' && (
              <View style={[styles.adoptedBox, { backgroundColor: theme.pastel.lavender.bg, borderRadius: radius.md }]}>
                <Mascot name="heart" size={52} animated={false} />
                <Text style={[type.bodyStrong, styles.flex1, { color: theme.pastel.lavender.fg }]}>
                  🎉 {listing.pet_name} has found a home.
                </Text>
              </View>
            )}
          </Card>
        )}

      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  noPhoto: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  noPhotoEmoji: { fontSize: 96 },
  topFade: { position: 'absolute', top: 0, left: 0, right: 0 },
  heroTop: { position: 'absolute', left: 16, right: 16, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  photoCount: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5 },
  dots: {
    position: 'absolute', bottom: 48, alignSelf: 'center', flexDirection: 'row', alignItems: 'center',
    gap: 6, paddingHorizontal: 10, paddingVertical: 7,
  },
  dot: { height: 8, borderRadius: 4 },
  nameCard: { marginTop: -CARD_OVERLAP },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10, marginBottom: 4 },
  metaLine: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 },
  factsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginVertical: 12 },
  factCell: { width: '31.5%' },
  fact: { borderWidth: 1, padding: 10, gap: 2, minHeight: 92 },
  factIcon: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  cardTitle: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 },
  titleBubble: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  healthRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 5 },
  healthIcon: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  posterRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  hintBox: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, padding: 10, marginTop: 12 },
  adoptedBox: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10 },
  approvedBox: { padding: 12, marginTop: 10 },
});
