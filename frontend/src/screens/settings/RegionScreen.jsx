// Profile > Region: the country (rules, units, examples) and the currency
// amounts are shown in. Both start on Automatic (from the phone) and can be
// changed separately. The time zone always follows the phone.
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { useRegion } from '../../hooks/useRegion';
import RegionPickerSheet from '../../components/RegionPickerSheet';
import { Screen, ScreenHeader, Card, ListRow, Divider, SectionTitle, FadeInView } from '../../ui';
import { countryName, currencyName, flagEmoji } from '../../utils/regionData';
import { gmtLabel, zoneLabel } from '../../utils/timeZone';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '2026-12-18' -> '18 Dec 2026' */
const formatDay = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return null;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
};

export default function RegionScreen() {
  const { theme, type } = useTheme();
  const region = useRegion();
  const [picker, setPicker] = useState(null); // 'country' | 'currency' | null

  const countryText = region.countryAuto
    ? `Automatic (${countryName(region.country)})`
    : `${flagEmoji(region.country)} ${countryName(region.country)}`.trim();
  const currencyText = region.currencyAuto
    ? `Automatic (${region.currency}, ${currencyName(region.currency)})`
    : `${region.currency}, ${currencyName(region.currency)}`;
  const zoneText = region.timeZone
    ? `Follows your phone: ${zoneLabel(region.timeZone)} (${gmtLabel(region.timeZone)})`
    : 'Follows your phone';
  const showRates = region.currency !== 'PKR';
  const rateDay = formatDay(region.rateDate);
  const ratesText = rateDay ? `Approximate, updated ${rateDay}` : 'Approximate';
  const ratesBy = region.rateSource === 'open.er-api.com' ? 'Rates by ExchangeRate-API' : null;

  return (
    <View style={styles.root}>
      <Screen pattern>
        <ScreenHeader title="Region" subtitle="Country and currency" />

        <FadeInView index={0}>
          <Card padding={4}>
            <ListRow
              icon="flag-outline"
              tone="mint"
              title="Country"
              subtitle={countryText}
              chevron
              accessibilityLabel={`Country. ${countryText}`}
              onPress={() => setPicker('country')}
            />
            <Divider inset />
            <ListRow
              icon="cash-outline"
              tone="butter"
              title="Currency"
              subtitle={currencyText}
              chevron
              accessibilityLabel={`Currency. ${currencyText}`}
              onPress={() => setPicker('currency')}
            />
          </Card>
        </FadeInView>

        <SectionTitle title="Good to know" />
        <FadeInView index={1}>
          <Card padding={4}>
            <ListRow
              icon="navigate-outline"
              tone="sky"
              title="Distances"
              subtitle={region.units === 'mi' ? 'Miles' : 'Kilometres'}
            />
            <Divider inset />
            <ListRow icon="time-outline" tone="lavender" title="Time zone" subtitle={zoneText} />
            {showRates ? (
              <>
                <Divider inset />
                <ListRow
                  icon="swap-horizontal-outline"
                  tone="peach"
                  title="Exchange rates"
                  subtitle={ratesBy ? `${ratesText}. ${ratesBy}` : ratesText}
                />
              </>
            ) : null}
          </Card>
        </FadeInView>

        <Text style={[type.caption, styles.note, { color: theme.textMuted }]}>
          Donations are charged in Pakistani rupees. Other currencies are estimates.
        </Text>
      </Screen>

      <RegionPickerSheet visible={picker !== null} kind={picker || 'country'} onClose={() => setPicker(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  note: { marginTop: 14, marginHorizontal: 4 },
});
