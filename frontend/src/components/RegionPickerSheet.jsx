// Settings > Region: searchable list of countries or currencies. The first row
// is "Automatic" (follows the phone); tapping a row saves at once and closes.
// Rendered as the last child of RegionScreen's root view (SheetOverlay, like
// ServerAddressSheet).
import React, { useContext, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomTabBarHeightContext } from '@react-navigation/bottom-tabs';
import { useTheme } from '../context/ThemeContext';
import { IconButton, Input, useToast } from '../ui';
import { SheetOverlay } from './ReportActionModal';
import { useRegion } from '../hooks/useRegion';
import {
  COUNTRY_LIST,
  CURRENCY_LIST,
  countryName,
  countrySearchText,
  currencyName,
  flagEmoji,
} from '../utils/regionData';

const AUTO = '__auto__';

const COPY = {
  country: { title: 'Country', subtitle: 'Used for rules, units and examples', search: 'Search countries', icon: 'flag-outline', tone: 'mint' },
  currency: { title: 'Currency', subtitle: 'How amounts are shown to you', search: 'Search currencies', icon: 'cash-outline', tone: 'butter' },
};

export default function RegionPickerSheet({ visible, kind = 'country', onClose }) {
  const { theme, type, radius, space } = useTheme();
  const insets = useSafeAreaInsets();
  const tabBarHeight = useContext(BottomTabBarHeightContext);
  const { height } = useWindowDimensions();
  const toast = useToast();
  const region = useRegion();
  const [query, setQuery] = useState('');
  const copy = COPY[kind] || COPY.country;
  const p = theme.pastel[copy.tone] || theme.pastel.mint;

  useEffect(() => {
    if (visible) setQuery('');
  }, [visible, kind]);

  const isCountry = kind === 'country';
  const selected = isCountry
    ? (region.countryAuto ? AUTO : region.country)
    : (region.currencyAuto ? AUTO : region.currency);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const auto = isCountry
      ? { key: AUTO, title: 'Automatic', subtitle: countryName(region.detectedCountry) }
      : { key: AUTO, title: 'Automatic', subtitle: `${region.autoCurrency}, ${currencyName(region.autoCurrency)}` };
    const items = isCountry
      ? COUNTRY_LIST
        .filter((c) => !q || countrySearchText(c.code).includes(q))
        .map((c) => ({ key: c.code, title: c.name, flag: flagEmoji(c.code) }))
      : CURRENCY_LIST
        .filter((c) => !q || `${c.code} ${c.name}`.toLowerCase().includes(q))
        .map((c) => ({ key: c.code, title: `${c.code}, ${c.name}` }));
    return q ? items : [auto, ...items];
  }, [query, isCountry, region.detectedCountry, region.autoCurrency]);

  const pick = async (key) => {
    onClose?.();
    if (key === selected) return;
    const value = key === AUTO ? null : key;
    try {
      if (isCountry) await region.setCountry(value);
      else await region.setCurrency(value);
      toast.success('Region updated');
    } catch (_e) {
      toast.error("Couldn't save that. Please try again.");
    }
  };

  const renderItem = ({ item }) => {
    const on = item.key === selected;
    return (
      <Pressable
        onPress={() => pick(item.key)}
        accessibilityRole="button"
        accessibilityState={{ selected: on }}
        accessibilityLabel={item.subtitle ? `${item.title}, ${item.subtitle}` : item.title}
        style={({ pressed }) => [
          styles.row,
          { borderTopColor: theme.border, borderRadius: radius.md },
          on && { backgroundColor: theme.primaryLight },
          pressed && !on && { backgroundColor: theme.background },
        ]}
      >
        {item.flag ? <Text style={styles.flag}>{item.flag}</Text> : null}
        <View style={styles.flex}>
          <Text style={[on ? type.bodyStrong : type.body, { color: on ? theme.primary : theme.text }]} numberOfLines={1}>
            {item.title}
          </Text>
          {item.subtitle ? (
            <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={1}>
              {item.subtitle}
            </Text>
          ) : null}
        </View>
        {on ? <Ionicons name="checkmark" size={18} color={theme.primary} /> : null}
      </Pressable>
    );
  };

  return (
    <SheetOverlay visible={visible} onRequestClose={onClose}>
      <View
        style={[
          styles.sheet,
          {
            backgroundColor: theme.card,
            borderColor: theme.border,
            borderTopLeftRadius: radius.xl,
            borderTopRightRadius: radius.xl,
            paddingBottom: space.lg + (tabBarHeight === undefined ? insets.bottom : 0),
          },
        ]}
      >
        <View style={[styles.handle, { backgroundColor: theme.borderStrong }]} />
        <View style={styles.headerRow}>
          <View style={[styles.bubble, { backgroundColor: p.bg }]}>
            <Ionicons name={copy.icon} size={20} color={p.fg} />
          </View>
          <View style={styles.flex}>
            <Text style={[type.h3, { color: theme.text }]} accessibilityRole="header">{copy.title}</Text>
            <Text style={[type.small, { color: theme.textSecondary }]}>{copy.subtitle}</Text>
          </View>
          <IconButton name="close" variant="surface" size="sm" onPress={onClose} accessibilityLabel="Close" />
        </View>

        <Input
          placeholder={copy.search}
          value={query}
          onChangeText={setQuery}
          leftIcon="search-outline"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          style={styles.search}
          accessibilityLabel={copy.search}
        />

        <FlatList
          data={rows}
          keyExtractor={(item) => item.key}
          renderItem={renderItem}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={20}
          style={{ maxHeight: Math.max(240, height * 0.5) }}
          ListEmptyComponent={
            <Text style={[type.small, styles.empty, { color: theme.textMuted }]}>Nothing found. Try another name.</Text>
          }
        />
      </View>
    </SheetOverlay>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  sheet: { paddingHorizontal: 20, paddingTop: 10, borderWidth: 1, borderBottomWidth: 0, flexShrink: 1 },
  handle: { width: 40, height: 5, borderRadius: 3, alignSelf: 'center', marginBottom: 14 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  bubble: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  search: { marginTop: 14, marginBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 11 },
  flag: { fontSize: 22 },
  empty: { textAlign: 'center', paddingVertical: 24 },
});
