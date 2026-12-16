import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, Image, Alert, Pressable,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { FadeOutUp } from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { adoptionApi } from '../api/index';
import {
  Screen, ScreenHeader, SegmentedTabs, Card, Button, Badge, Input, Chip, Avatar, EmptyState, ErrorState,
  Skeleton, SkeletonList, PawIcon, PawSpinner, Mascot, AnimatedPressable, usePressScale, enter, layoutMove,
} from '../ui';
import {
  SPECIES_OPTIONS, SIZE_OPTIONS, GENDER_OPTIONS, LISTING_STATUS_LABELS, REQUEST_STATUS_LABELS,
  formatAge, formatDate, speciesEmoji, capitalize,
} from '../utils/adoption';
import { errorMessage, useMountedRef } from '../utils/screenHelpers';
import { useCachedQuery } from '../hooks/useCachedQuery';
import { serializeKey } from '../utils/queryCache';
import { invalidateAdoptionQueries, qk, TTL } from '../utils/queryKeys';
const EMPTY_LIST = [];

// True once the query's current key has come back fresh from the server while
// this screen is open. Until then an empty list keeps the skeleton (a stale
// copy from storage may be about to be replaced); after that, focus /
// invalidation refetches run in the background and an empty result stays on
// the empty state instead of flipping back to the skeleton.
function useSettledKey(q, key, ttl) {
  const settled = useRef(new Set());
  const keyStr = key == null ? null : serializeKey(key);
  if (keyStr == null) return false;
  if (q.hasData && !q.isPreviousData && !q.fetching && Date.now() - q.updatedAt < ttl) {
    settled.current.add(keyStr);
  }
  return settled.current.has(keyStr);
}

const PAGE_SIZE = 10;
const POST_ROLES = ['user', 'ngo', 'admin'];
const EMPTY_FILTERS = { species: 'all', size: 'all', gender: 'all' };
// Request statuses the theme has no colour for get a neutral one.
const REQUEST_BADGE_STATUS = { withdrawn: 'closed' };

const subtitleOf = (l) => [l.breed || l.species, formatAge(l.age_years), l.gender && l.gender !== 'unknown' ? capitalize(l.gender) : null]
  .filter(Boolean).join(' · ');

// ── Local primitives ─────────────────────────────────────────────────────────

// Square pet photo, or the species emoji on a stable pastel.
function Thumb({ uri, species, name, size = 72 }) {
  const { theme, radius, pastelFor } = useTheme();
  const p = theme.pastel[pastelFor(name || species)];
  return uri ? (
    <Image source={{ uri }} style={{ width: size, height: size, borderRadius: radius.md }} accessibilityIgnoresInvertColors />
  ) : (
    <View style={[styles.center, { width: size, height: size, borderRadius: radius.md, backgroundColor: p.bg }]}>
      <Text style={{ fontSize: size / 2.4 }}>{speciesEmoji(species)}</Text>
    </View>
  );
}

// Pressable area inside a card (the card itself also holds buttons).
function PressArea({ onPress, accessibilityLabel, style, children }) {
  const { animatedStyle, handlers } = usePressScale(0.98);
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

// Small icon + text line (location, poster…).
function MetaLine({ icon, children, color }) {
  const { theme, type } = useTheme();
  return (
    <View style={styles.metaLine}>
      <Ionicons name={icon} size={14} color={color || theme.textMuted} />
      <Text style={[type.small, styles.flex1, { color: color || theme.textSecondary }]} numberOfLines={1}>{children}</Text>
    </View>
  );
}

// Placeholder shaped like a browse photo card.
function ListingSkeleton() {
  const { theme, radius } = useTheme();
  return (
    <View style={[styles.skelCard, { backgroundColor: theme.card, borderColor: theme.border, borderRadius: radius.lg }]}>
      <Skeleton height={200} radius={0} />
      <View style={{ padding: 16, gap: 10 }}>
        <Skeleton width="50%" height={18} />
        <Skeleton width="75%" height={12} />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Skeleton width={84} height={22} radius={radius.pill} />
          <Skeleton width={84} height={22} radius={radius.pill} />
        </View>
      </View>
    </View>
  );
}

// Note box used on application cards.
function NoteBox({ icon, bg, fg, children, strong }) {
  const { type, radius } = useTheme();
  return (
    <View style={[styles.noteBox, { backgroundColor: bg, borderRadius: radius.md }]}>
      <Ionicons name={icon} size={16} color={fg} style={{ marginTop: 2 }} />
      <Text style={[strong ? type.smallStrong : type.small, styles.flex1, { color: fg }]}>{children}</Text>
    </View>
  );
}

export default function PetAdoptionScreen({ navigation, route }) {
  const { theme, type, radius, space, pastelFor } = useTheme();
  const { role } = useAuth();
  const canPost = POST_ROLES.includes(role);
  const canApply = POST_ROLES.includes(role);
  const initialTab = route?.params?.tab;
  const [tab, setTab] = useState(
    (initialTab === 'mine' && canPost) || (initialTab === 'applications' && canApply) ? initialTab : 'browse',
  ); // browse | mine | applications

  // Browse
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  // Pages after the first ("Load more"); the first page comes from the cache.
  const [more, setMore] = useState({ rows: [], total: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const moreReq = useRef(0);

  const [refreshing, setRefreshing] = useState(false);
  const [withdrawingId, setWithdrawingId] = useState(null);
  const mounted = useMountedRef();

  // Debounce the search box.
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 400);
    return () => clearTimeout(t);
  }, [search]);

  const browseParams = useMemo(() => {
    const params = { limit: PAGE_SIZE, offset: 0, sort: 'newest' };
    if (filters.species !== 'all') params.species = filters.species;
    if (filters.size !== 'all') params.size = filters.size;
    if (filters.gender !== 'all') params.gender = filters.gender;
    if (query) params.q = query;
    return params;
  }, [filters, query]);
  const isDefaultBrowse = !query && Object.values(filters).every((v) => v === 'all');

  // First page per search/filter combination. Each combination has its own
  // cache entry, so a slow response for an old search can't replace the
  // current one; the previous results stay visible while a new one loads.
  const browseQ = useCachedQuery(
    qk.adoptionBrowse(browseParams),
    () => adoptionApi.getListings(browseParams).then((res) => {
      const rows = res.data.listings || [];
      return { listings: rows, total: res.data.total ?? rows.length };
    }),
    { ttl: TTL.adoptions, persist: isDefaultBrowse, keepPreviousData: true },
  );
  const firstPage = browseQ.data;

  // New first page (refresh, new search, invalidation) → drop extra pages,
  // and ignore a "Load more" still in flight for the old one.
  useEffect(() => {
    moreReq.current += 1;
    setMore({ rows: [], total: null });
    setLoadingMore(false);
  }, [firstPage]);

  const listings = useMemo(() => {
    const first = firstPage?.listings || [];
    if (!more.rows.length) return first;
    const seen = new Set(first.map((l) => l.id));
    return [...first, ...more.rows.filter((r) => !seen.has(r.id) && seen.add(r.id))];
  }, [firstPage, more.rows]);
  const total = more.total ?? firstPage?.total ?? 0;
  const loading = browseQ.loading || browseQ.fetching;
  // Per search/filter combination (see useSettledKey).
  const browseSettled = useSettledKey(browseQ, qk.adoptionBrowse(browseParams), TTL.adoptions);
  const showBrowseSkeleton = listings.length === 0 && !browseQ.error && !browseSettled;
  const error = browseQ.error ? errorMessage(browseQ.error, 'Could not load pets.') : '';

  const loadMore = async () => {
    if (loadingMore || !firstPage) return;
    const reqId = ++moreReq.current;
    setLoadingMore(true);
    try {
      const res = await adoptionApi.getListings({ ...browseParams, offset: listings.length });
      if (!mounted.current || reqId !== moreReq.current) return;
      const rows = res.data.listings || [];
      setMore((prev) => ({ rows: [...prev.rows, ...rows], total: res.data.total ?? null }));
    } catch (e) {
      if (mounted.current && reqId === moreReq.current) {
        Alert.alert('Could not load more', errorMessage(e, 'Please try again.'));
      }
    } finally {
      if (mounted.current && reqId === moreReq.current) setLoadingMore(false);
    }
  };

  // Mine / applications — fetched only while their tab is open (as before),
  // shown from the cache instantly when the tab is reopened.
  const mineQ = useCachedQuery(
    canPost ? qk.myAdoptionListings() : null,
    () => adoptionApi.getMyListings().then((res) => res.data.listings || []),
    { ttl: TTL.adoptions, enabled: tab === 'mine' },
  );
  const appsQ = useCachedQuery(
    canApply ? qk.myAdoptionRequests() : null,
    () => adoptionApi.getMyRequests().then((res) => res.data.requests || []),
    { ttl: TTL.adoptions, enabled: tab === 'applications' },
  );
  const mine = mineQ.data || EMPTY_LIST;
  const apps = appsQ.data || EMPTY_LIST;
  // Same rule as Browse: a background refetch of an empty list keeps the empty
  // state instead of flashing the skeleton (see useSettledKey).
  const mineSettled = useSettledKey(mineQ, canPost && tab === 'mine' ? qk.myAdoptionListings() : null, TTL.adoptions);
  const appsSettled = useSettledKey(appsQ, canApply && tab === 'applications' ? qk.myAdoptionRequests() : null, TTL.adoptions);
  const loadingMine = canPost && !mineQ.error && !mineSettled;
  const loadingApps = canApply && !appsQ.error && !appsSettled;
  // A failed refresh keeps the previous list; the error shows with a retry.
  const mineError = mineQ.error ? errorMessage(mineQ.error, 'Could not load your listings.') : '';
  const appsError = appsQ.error ? errorMessage(appsQ.error, 'Could not load your applications.') : '';
  const loadMine = mineQ.refetch;
  const loadApps = appsQ.refetch;

  const onRefresh = async () => {
    setRefreshing(true);
    if (tab === 'mine') await mineQ.refetch();
    else if (tab === 'applications') await appsQ.refetch();
    else await browseQ.refetch();
    if (mounted.current) setRefreshing(false);
  };

  const setFilter = (k, v) => setFilters((f) => ({ ...f, [k]: f[k] === v ? 'all' : v }));
  const activeFilterCount = Object.values(filters).filter((v) => v !== 'all').length;

  const openDetail = (id) => navigation.navigate('AdoptionDetail', { id });

  const withdraw = (app) => {
    if (withdrawingId) return;
    Alert.alert('Withdraw application?', `Your application for ${app.listing?.pet_name || 'this pet'} will be cancelled.`, [
      { text: 'Keep it', style: 'cancel' },
      {
        text: 'Withdraw', style: 'destructive', onPress: async () => {
          setWithdrawingId(app.id);
          try {
            await adoptionApi.withdrawRequest(app.id);
            invalidateAdoptionQueries();
            await loadApps();
          } catch (err) {
            Alert.alert('Could not withdraw', errorMessage(err));
          } finally {
            if (mounted.current) setWithdrawingId(null);
          }
        },
      },
    ]);
  };

  // ── Renderers ──────────────────────────────────────────────────────────────
  const renderBrowseCard = (l, i) => {
    const rose = theme.pastel.rose;
    const age = formatAge(l.age_years);
    return (
      <Card
        key={l.id}
        index={i}
        padding={0}
        onPress={() => openDetail(l.id)}
        accessibilityLabel={`Open ${l.pet_name}, ${subtitleOf(l)}`}
        style={styles.listingCard}
      >
        <View style={[styles.photoWrap, { borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg }]}>
          {l.images?.[0] ? (
            <Image source={{ uri: l.images[0] }} style={styles.petImage} resizeMode="cover" accessibilityIgnoresInvertColors />
          ) : (
            <View style={[styles.petImage, styles.center, { backgroundColor: theme.pastel[pastelFor(l.pet_name || l.id)].bg }]}>
              <Text style={{ fontSize: 64 }}>{speciesEmoji(l.species)}</Text>
            </View>
          )}
          <View style={styles.photoTopRow}>
            <Badge status={l.status} label={LISTING_STATUS_LABELS[l.status]} />
            {l.images?.length > 1 && (
              <View style={[styles.photoCount, { backgroundColor: theme.surface, borderRadius: radius.pill }]}>
                <Ionicons name="images-outline" size={12} color={theme.text} />
                <Text style={[type.caption, { color: theme.text }]}>{l.images.length}{' '}</Text>
              </View>
            )}
          </View>
        </View>

        <View style={styles.petInfo}>
          <View style={styles.nameRow}>
            <Text style={[type.h3, styles.flex1, { color: theme.text }]} numberOfLines={1}>
              {l.pet_name} <Text style={type.title}>{speciesEmoji(l.species)}</Text>
            </Text>
            {/* Decorative paw-and-heart glyph (not a button). */}
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <PawIcon size={18} color={rose.fg} heart heartColor={theme.card} />
            </View>
          </View>

          <View style={styles.tagsRow}>
            {!!(l.breed || l.species) && <Badge label={l.breed || l.species} tone="sky" icon="paw" size="sm" />}
            {!!age && <Badge label={age} tone="butter" icon="calendar-outline" size="sm" />}
            {!!l.gender && l.gender !== 'unknown' && (
              <Badge label={capitalize(l.gender)} tone="lavender" icon={l.gender === 'female' ? 'female' : 'male'} size="sm" />
            )}
            {!!l.size && <Badge label={capitalize(l.size)} tone="peach" icon="resize-outline" size="sm" />}
          </View>

          {!!l.location && <MetaLine icon="location-outline">{l.location}</MetaLine>}
          {!!l.description && (
            <Text style={[type.small, { color: theme.textSecondary, marginTop: 6 }]} numberOfLines={2}>{l.description}</Text>
          )}

          {(!!l.is_vaccinated || !!l.is_neutered) && (
            <View style={[styles.tagsRow, { marginTop: 10 }]}>
              {!!l.is_vaccinated && <Badge label="Vaccinated" tone="mint" icon="shield-checkmark" size="sm" />}
              {!!l.is_neutered && <Badge label="Neutered" tone="mint" icon="checkmark-circle" size="sm" />}
            </View>
          )}

          {!!l.poster?.name && (
            <View style={[styles.posterRow, { borderTopColor: theme.border }]}>
              <Avatar name={l.poster.name} size={26} emoji={l.poster.role === 'ngo' ? '🏥' : undefined} />
              <Text style={[type.caption, styles.flex1, { color: theme.textSecondary }]} numberOfLines={1}>
                {l.poster.name} · {formatDate(l.created_at)}
              </Text>
              <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
            </View>
          )}
        </View>
      </Card>
    );
  };

  const renderBrowse = () => (
    <>
      <Input
        placeholder="Search by name, breed or city…"
        value={search}
        onChangeText={setSearch}
        autoCapitalize="none"
        leftIcon="search"
        rightIcon={search ? (
          <Pressable onPress={() => setSearch('')} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear search">
            <Ionicons name="close-circle" size={18} color={theme.textMuted} />
          </Pressable>
        ) : null}
        returnKeyType="search"
        style={{ marginBottom: space.sm }}
      />

      <View style={styles.filterBar}>
        <Pressable
          onPress={() => setShowFilters((s) => !s)}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityState={{ expanded: showFilters }}
          accessibilityLabel={`Filters${activeFilterCount ? `, ${activeFilterCount} active` : ''}`}
          style={({ pressed }) => [
            styles.filterToggle,
            {
              backgroundColor: showFilters || activeFilterCount ? theme.primaryLight : theme.surface,
              borderColor: showFilters || activeFilterCount ? theme.primary : theme.border,
              borderRadius: radius.pill,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <Ionicons name="options-outline" size={16} color={theme.primary} />
          <Text style={[type.smallStrong, { color: theme.primary }]}>
            Filters{activeFilterCount ? ` (${activeFilterCount})` : ''}{' '}
          </Text>
          <Ionicons name={showFilters ? 'chevron-up' : 'chevron-down'} size={14} color={theme.primary} />
        </Pressable>
        {activeFilterCount > 0 && (
          <Pressable onPress={() => setFilters(EMPTY_FILTERS)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Clear filters">
            <Text style={[type.smallStrong, { color: theme.textSecondary }]}>Clear{' '}</Text>
          </Pressable>
        )}
      </View>

      {/* Species chips are always visible — the most common filter. */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chipRow}
        style={{ flexGrow: 0, marginHorizontal: -space.screen }}
      >
        <Chip label="All" selected={filters.species === 'all'} onPress={() => setFilters((f) => ({ ...f, species: 'all' }))} />
        {/* No 'Other' chip: such listings store the typed species (e.g. 'Hamster'), so an
            exact species filter can't match them. Search finds them instead. */}
        {SPECIES_OPTIONS.filter((s) => s.value !== 'Other').map((s) => (
          <Chip key={s.value} label={`${s.emoji} ${s.value}`} selected={filters.species === s.value} onPress={() => setFilter('species', s.value)} />
        ))}
      </ScrollView>

      {showFilters && (
        <Animated.View entering={enter()} exiting={FadeOutUp.duration(160)}>
          <Card elevated={false} style={{ backgroundColor: theme.surfaceAlt, marginTop: 0, marginBottom: space.md }}>
            <Text style={[type.overline, { color: theme.textSecondary, marginBottom: space.sm }]}>Size</Text>
            <View style={styles.chipWrap}>
              {SIZE_OPTIONS.map((s) => (
                <Chip key={s.value} size="sm" label={s.label} selected={filters.size === s.value} onPress={() => setFilter('size', s.value)} />
              ))}
            </View>
            <Text style={[type.overline, { color: theme.textSecondary, marginTop: space.md, marginBottom: space.sm }]}>Gender</Text>
            <View style={styles.chipWrap}>
              {GENDER_OPTIONS.filter((g) => g.value !== 'unknown').map((g) => (
                <Chip key={g.value} size="sm" label={`${g.emoji} ${g.label}`} selected={filters.gender === g.value} onPress={() => setFilter('gender', g.value)} />
              ))}
            </View>
          </Card>
        </Animated.View>
      )}

      <Animated.View layout={layoutMove}>
        {showBrowseSkeleton ? (
          <View accessibilityLabel="Loading pets" accessibilityRole="progressbar">
            <ListingSkeleton />
            <ListingSkeleton />
          </View>
        ) : error && listings.length === 0 ? (
          <ErrorState message={error} onRetry={browseQ.refetch} />
        ) : listings.length === 0 ? (
          query || activeFilterCount ? (
            <EmptyState
              emoji="🔍"
              tone="sky"
              title="No pets match your search"
              message="Try another name or breed, or loosen the filters a little."
            />
          ) : (
            <EmptyState
              mascot="heart"
              tone="rose"
              title="No pets available for adoption yet"
              message="New friends are posted all the time — check back soon!"
            />
          )
        ) : (
          <>
            <View style={styles.countRow}>
              {/* A search/filter/focus refresh keeps the list mounted; a small spinner shows it's updating. */}
              {loading && !refreshing && !loadingMore ? (
                <PawSpinner size={16} color={theme.primary} />
              ) : (
                <PawIcon size={16} color={theme.primary} heart heartColor={theme.background} />
              )}
              <Text style={[type.smallStrong, styles.flex1, { color: theme.textSecondary }]}>
                {total} pet{total === 1 ? '' : 's'} looking for a home
              </Text>
            </View>
            {listings.map(renderBrowseCard)}
            {listings.length < total && (
              <Button
                title="Load more"
                variant="secondary"
                icon="chevron-down"
                loading={loadingMore}
                onPress={loadMore}
                style={{ marginTop: space.sm }}
              />
            )}
          </>
        )}
      </Animated.View>
    </>
  );

  const renderMine = () => (
    <>
      <Card tint="rose" style={styles.postCta}>
        <View style={styles.postCtaRow}>
          <View style={styles.flex1}>
            <Text style={[type.title, { color: theme.pastel.rose.fg }]}>Rehoming a pet?</Text>
            <Text style={[type.small, { color: theme.text, marginTop: 2 }]}>
              A few photos and honest details help them find a loving home.
            </Text>
          </View>
          <Mascot name="heart" size={64} />
        </View>
        <Button
          title="Post a Pet for Adoption"
          icon="add-circle"
          onPress={() => navigation.navigate('PostAdoption')}
          fullWidth
          style={{ marginTop: space.md }}
        />
      </Card>

      {loadingMine && mine.length === 0 ? (
        <SkeletonList count={3} />
      ) : mineError && mine.length === 0 ? (
        <ErrorState message={mineError} onRetry={loadMine} />
      ) : mine.length === 0 ? (
        <EmptyState
          mascot="cat"
          compact
          title="You haven't posted any pets yet"
          message="Your listings will show up here, with every application they get."
        />
      ) : mine.map((l, i) => {
        const c = l.request_counts || {};
        return (
          <Card key={l.id} index={i}>
            <PressArea style={styles.row} onPress={() => openDetail(l.id)} accessibilityLabel={`Open ${l.pet_name}`}>
              <Thumb uri={l.images?.[0]} species={l.species} name={l.pet_name} />
              <View style={styles.rowBody}>
                <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>{l.pet_name}</Text>
                <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={1}>{subtitleOf(l)}</Text>
                <View style={[styles.tagsRow, { marginTop: 6 }]}>
                  <Badge status={l.status} label={LISTING_STATUS_LABELS[l.status]} size="sm" />
                  {!!c.pending && <Badge label={`${c.pending} to review`} tone="butter" icon="sparkles" size="sm" />}
                </View>
              </View>
            </PressArea>
            <View style={styles.statLine}>
              <Ionicons name="mail-outline" size={14} color={theme.textMuted} />
              <Text style={[type.caption, { color: theme.textSecondary }]}>
                {c.total || 0} application{c.total === 1 ? '' : 's'}
                {c.pending ? ` · ${c.pending} to review` : ''}{' '}
              </Text>
            </View>
            <View style={[styles.actionsRow, { borderTopColor: theme.border }]}>
              <Button
                title={c.pending ? `Review (${c.pending})` : 'Applications'}
                size="sm"
                icon={c.pending ? 'mail-unread-outline' : 'people-outline'}
                variant={c.pending ? 'primary' : 'secondary'}
                onPress={() => navigation.navigate('ManageAdoptionRequests', { listingId: l.id, petName: l.pet_name })}
                style={styles.flex1}
              />
              {l.status !== 'adopted' && (
                <Button
                  title="Edit"
                  size="sm"
                  icon="create-outline"
                  variant="secondary"
                  onPress={() => navigation.navigate('PostAdoption', { listing: l })}
                  style={styles.flex1}
                />
              )}
            </View>
          </Card>
        );
      })}
    </>
  );

  const renderApps = () => (
    loadingApps && apps.length === 0 ? (
      <SkeletonList count={3} />
    ) : appsError && apps.length === 0 ? (
      <ErrorState message={appsError} onRetry={loadApps} />
    ) : apps.length === 0 ? (
      <EmptyState
        mascot="heart"
        tone="rose"
        title="You haven't applied to adopt any pet yet"
        message="Somewhere out there, a furry friend is waiting for you."
        action={{ label: 'Browse pets', icon: 'search', onPress: () => setTab('browse') }}
      />
    ) : apps.map((a, i) => {
      const l = a.listing || {};
      return (
        <Card key={a.id} index={i}>
          <PressArea
            style={styles.row}
            onPress={() => l.id && openDetail(l.id)}
            accessibilityLabel={l.pet_name ? `Open ${l.pet_name}` : 'Removed listing'}
          >
            <Thumb uri={l.images?.[0]} species={l.species} name={l.pet_name} size={64} />
            <View style={styles.rowBody}>
              <Text style={[type.title, { color: theme.text }]} numberOfLines={1}>{l.pet_name || 'Removed listing'}</Text>
              {!!subtitleOf(l) && (
                <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={1}>{subtitleOf(l)}</Text>
              )}
              <View style={[styles.tagsRow, { marginTop: 6, alignItems: 'center' }]}>
                <Badge status={REQUEST_BADGE_STATUS[a.status] || a.status} label={REQUEST_STATUS_LABELS[a.status]} size="sm" dot />
                <Text style={[type.caption, { color: theme.textMuted }]}>Applied {formatDate(a.created_at)}{' '}</Text>
              </View>
            </View>
          </PressArea>
          {a.status === 'approved' && (
            <NoteBox icon="sparkles" bg={theme.successSoft} fg={theme.success} strong>
              🎉 Approved! Open the listing to see the poster's contact details.
            </NoteBox>
          )}
          {!!a.decision_note && (
            <NoteBox icon="chatbubble-ellipses-outline" bg={theme.surfaceAlt} fg={theme.textSecondary}>
              {a.decision_note}
            </NoteBox>
          )}
          {a.status === 'pending' && (
            <Button
              title="Withdraw application"
              size="sm"
              variant="ghost"
              icon="arrow-undo-outline"
              loading={withdrawingId === a.id}
              onPress={() => withdraw(a)}
              style={{ marginTop: space.md }}
            />
          )}
        </Card>
      );
    })
  );

  const TABS = [
    { key: 'browse', label: 'Browse' },
    ...(canPost ? [{ key: 'mine', label: 'My Listings' }] : []),
    ...(canApply ? [{ key: 'applications', label: 'Applied' }] : []),
  ];

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh} pattern>
      {/* Back only when pushed from a dashboard (Home stack), not at the Adopt tab root. */}
      <ScreenHeader
        title="Pet Adoption"
        emoji="🏡"
        tone="rose"
        subtitle="Find your perfect furry companion or rehome a pet"
        back={route?.name === 'Adoption' && navigation.canGoBack()}
      />

      {TABS.length > 1 && (
        <SegmentedTabs options={TABS} value={tab} onChange={setTab} style={{ marginTop: 0, marginBottom: space.lg }} />
      )}

      {tab === 'browse' && renderBrowse()}
      {tab === 'mine' && renderMine()}
      {tab === 'applications' && renderApps()}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  filterBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  filterToggle: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 7, paddingHorizontal: 12, borderWidth: 1.5 },
  chipRow: { gap: 8, paddingBottom: 14, paddingHorizontal: 20 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  countRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 },
  skelCard: { overflow: 'hidden', borderWidth: 1, marginVertical: 6 },
  listingCard: { marginVertical: 8 },
  photoWrap: { overflow: 'hidden' },
  petImage: { width: '100%', height: 200 },
  photoTopRow: { position: 'absolute', top: 12, left: 12, right: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  photoCount: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3 },
  petInfo: { padding: 16, paddingTop: 14 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  metaLine: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 8 },
  tagsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  posterRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  postCta: { marginBottom: 10 },
  postCtaRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center' },
  rowBody: { flex: 1, marginLeft: 12 },
  statLine: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 10 },
  actionsRow: { flexDirection: 'row', gap: 10, marginTop: 12, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  noteBox: { flexDirection: 'row', gap: 8, padding: 10, marginTop: 10 },
});
