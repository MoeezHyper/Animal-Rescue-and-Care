// Shared helpers for Module 8 - Street Animal Reporting
import { Alert, Linking } from 'react-native';
import * as Location from 'expo-location';
import { getRegion } from '../services/region';

export const STATUS_STEPS = ['pending', 'in_progress', 'resolved', 'closed'];
export const STATUS_LABELS = {
  pending: 'Pending',
  in_progress: 'In progress',
  resolved: 'Resolved',
  closed: 'Closed',
};
export const STATUS_EMOJI = { pending: '⏳', in_progress: '🚑', resolved: '✅', closed: '📁' };

export const URGENCY_OPTIONS = [
  { value: 'low', label: 'Low', emoji: '🟢' },
  { value: 'medium', label: 'Medium', emoji: '🟡' },
  { value: 'high', label: 'High', emoji: '🟠' },
  { value: 'critical', label: 'Critical', emoji: '🔴' },
];

export const SPECIES_OPTIONS = [
  { value: 'Dog', emoji: '🐕' },
  { value: 'Cat', emoji: '🐈' },
  { value: 'Bird', emoji: '🐦' },
  { value: 'Other', emoji: '🐾' },
];

// Must mirror TRANSITIONS in backend/controllers/reportController.js
export const TRANSITIONS = {
  pending: ['in_progress', 'closed'],
  in_progress: ['resolved'],
  resolved: ['closed', 'in_progress'],
  closed: [],
};
export const noteRequired = (from, to) =>
  (from === 'pending' && to === 'closed') || (from === 'resolved' && to === 'in_progress');

// Action names for each status change (text only; the option row draws its own icon).
export const transitionLabel = (from, to) => {
  if (from === 'pending' && to === 'in_progress') return 'Start rescue';
  if (from === 'pending' && to === 'closed') return 'Close as invalid or duplicate';
  if (from === 'in_progress' && to === 'resolved') return 'Mark resolved';
  if (from === 'resolved' && to === 'closed') return 'Close case';
  if (from === 'resolved' && to === 'in_progress') return 'Reopen case';
  return STATUS_LABELS[to] || to;
};

// "Start rescue" is not offered while a case still waits for a rescuer:
// NGO workers accept the case instead, admins assign it to someone.
export const hideStartFor = (report, role) => !!report && report.status === 'pending'
  && (role === 'admin' || (role === 'ngo' && !report.assigned_to));

// What a report is about, used as its title: "Dog · Injured leg".
export const reportSubject = (r) =>
  `${r?.species || 'Animal'}${r?.animal_condition ? ` · ${r.animal_condition}` : ''}`;

export const hasCoords = (r) =>
  r && r.latitude != null && r.longitude != null &&
  Number.isFinite(Number(r.latitude)) && Number.isFinite(Number(r.longitude));

export const mapsUrl = (lat, lng) =>
  `https://www.google.com/maps/search/?api=1&query=${Number(lat)},${Number(lng)}`;

export const openInMaps = async (report) => {
  let url;
  if (hasCoords(report)) url = mapsUrl(report.latitude, report.longitude);
  else if (report?.address) url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(report.address)}`;
  else return Alert.alert('No location', 'This report has no location attached.');
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert('Could not open maps', url);
  }
};

export const formatDateTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export const timeAgo = (iso) => {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
};

const KM_PER_MILE = 1.609344;
const FEET_PER_MILE = 5280;

const currentUnits = () => {
  try {
    return getRegion()?.units === 'mi' ? 'mi' : 'km';
  } catch {
    return 'km';
  }
};

/** "350 m away" / "2.4 km away", or in miles countries "500 ft away" / "2.1 mi away". */
export const formatDistance = (km, units = currentUnits()) => {
  if (km == null) return null;
  if (units === 'mi') {
    const mi = km / KM_PER_MILE;
    if (mi < 0.1) return `${Math.round((mi * FEET_PER_MILE) / 10) * 10} ft away`;
    return `${mi.toFixed(mi < 10 ? 1 : 0)} mi away`;
  }
  return km < 1 ? `${Math.round(km * 1000)} m away` : `${km.toFixed(km < 10 ? 1 : 0)} km away`;
};

/** GPS accuracy in metres as "50 m", or "160 ft" in miles countries. */
export const formatAccuracy = (metres, units = currentUnits()) => {
  const m = Math.max(0, Number(metres) || 0);
  if (units === 'mi') return `${Math.round((m * 3.28084) / 10) * 10} ft`;
  return `${Math.round(m)} m`;
};

const withTimeout = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Location timed out')), ms)),
  ]);

const PERMISSION_WAIT_MS = 45000;

/**
 * Gets the device position. Asks for permission when needed.
 * Resolves { coords, approximate } or throws an Error with `.code`:
 *   'denied'   - permission refused (err.canAskAgain tells whether to send the user to Settings)
 *   'disabled' - location services are off
 *   'unavailable' - no fix and no last known position
 */
export const getDeviceLocation = async ({ timeoutMs = 12000 } = {}) => {
  const enabled = await Location.hasServicesEnabledAsync().catch(() => true);
  if (!enabled) {
    const err = new Error('Location services are turned off. Turn them on and try again.');
    err.code = 'disabled';
    throw err;
  }
  // The prompt waits for the user, but iOS can leave the request unanswered.
  // The limit stops the screen from searching forever.
  const perm = await withTimeout(Location.requestForegroundPermissionsAsync(), PERMISSION_WAIT_MS).catch(() => {
    const err = new Error('Could not get your location. Type the address, or try again.');
    err.code = 'unavailable';
    throw err;
  });
  if (perm.status !== 'granted') {
    const err = new Error('Location permission was denied.');
    err.code = 'denied';
    err.canAskAgain = perm.canAskAgain;
    throw err;
  }
  try {
    const pos = await withTimeout(
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      timeoutMs,
    );
    return { coords: pos.coords, approximate: false };
  } catch (e) {
    const last = await Location.getLastKnownPositionAsync({ maxAge: 30 * 60 * 1000 }).catch(() => null);
    if (last?.coords) return { coords: last.coords, approximate: true };
    const err = new Error('Could not get your location. Move to an open area and try again.');
    err.code = 'unavailable';
    throw err;
  }
};

const addressLine = (a) => {
  if (!a) return '';
  if (a.formattedAddress) return a.formattedAddress;
  const street = [a.streetNumber, a.street].filter(Boolean).join(' ') || a.name;
  const parts = [street, a.district, a.city || a.subregion, a.region, a.country].filter(Boolean);
  return [...new Set(parts)].join(', ');
};

/**
 * Reverse-geocodes coordinates: { address, countryCode }. address is one readable
 * line ('' on failure); countryCode is the two-letter country ('GB') or null.
 */
export const reverseGeocodeDetails = async (latitude, longitude) => {
  try {
    const results = await Location.reverseGeocodeAsync({ latitude, longitude });
    const a = results?.[0];
    const code = String(a?.isoCountryCode || '').trim().toUpperCase();
    return { address: addressLine(a), countryCode: /^[A-Z]{2}$/.test(code) ? code : null };
  } catch {
    return { address: '', countryCode: null };
  }
};

// Reverse-geocodes coordinates into a single readable line ('' on failure).
export const reverseGeocode = async (latitude, longitude) =>
  (await reverseGeocodeDetails(latitude, longitude)).address;

export const showPermissionAlert = (title, message) =>
  Alert.alert(title, message, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Open Settings', onPress: () => Linking.openSettings().catch(() => {}) },
  ]);
