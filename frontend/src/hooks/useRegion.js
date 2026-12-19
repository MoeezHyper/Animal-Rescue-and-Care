// The user's region (Settings > Region), live. Screens that print money or
// region-dependent text call it so they re-render after a change.
//   const { country, currency, units, isPakistan, formatMoney, toPkr } = useRegion();
import { useMemo, useSyncExternalStore } from 'react';
import { getRegion, setCountry, setCurrency, subscribeRegion } from '../services/region';
import { formatMoney, fromPkr, toPkr } from '../utils/money';

export function useRegion() {
  const region = useSyncExternalStore(subscribeRegion, getRegion, getRegion);
  return useMemo(
    () => ({
      ...region,
      setCountry,
      setCurrency,
      // Bound to this render's region, so a change re-renders the caller.
      formatMoney: (pkr, opts) => formatMoney(pkr, { currency: region.currency, ...opts }),
      formatMoneyShort: (pkr, opts) => formatMoney(pkr, { currency: region.currency, ...opts, short: true }),
      toPkr: (amount) => toPkr(amount, region.currency),
      fromPkr: (pkr) => fromPkr(pkr, region.currency),
    }),
    [region],
  );
}

export default useRegion;
