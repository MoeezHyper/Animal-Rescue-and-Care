// Design tokens for the whole app. Pure data + tiny helpers, no React.
// Screens should NOT import this file directly - use `useTheme()` from
// src/context/ThemeContext, which hands out the mode-aware versions.

// ─── Fonts ────────────────────────────────────────────────────────────────
// Keys double as the fontFamily names registered with expo-font.
export const FONT_FAMILIES = {
  regular: 'Nunito_400Regular',
  semibold: 'Nunito_600SemiBold',
  bold: 'Nunito_700Bold',
  extrabold: 'Nunito_800ExtraBold',
};

// Map a CSS-like fontWeight to the matching loaded Nunito face.
export const familyForWeight = (weight) => {
  const w = weight === 'bold' ? 700 : weight === 'normal' || weight == null ? 400 : Number(weight);
  if (!Number.isFinite(w) || w <= 400) return FONT_FAMILIES.regular;
  if (w <= 600) return FONT_FAMILIES.semibold;
  if (w <= 700) return FONT_FAMILIES.bold;
  return FONT_FAMILIES.extrabold;
};

// ─── Palette ──────────────────────────────────────────────────────────────
// Pastels are for category tiles, icon bubbles, stat cards and chips.
// `bg` = soft fill, `fg` = readable text/icon colour on that fill,
// `border` = optional hairline on the fill.
const PASTEL_LIGHT = {
  mint: { bg: '#DCFCE7', fg: '#15803D', border: '#BBF7D0' },
  peach: { bg: '#FFE7D9', fg: '#C2410C', border: '#FED7C3' },
  sky: { bg: '#DCEEFF', fg: '#1D63B8', border: '#C3E0FD' },
  lavender: { bg: '#EEE8FF', fg: '#6D28D9', border: '#DDD3FE' },
  butter: { bg: '#FEF3C7', fg: '#A15C07', border: '#FDE68A' },
  rose: { bg: '#FFE4E9', fg: '#BE123C', border: '#FECDD6' },
};

const PASTEL_DARK = {
  mint: { bg: '#123222', fg: '#86EFAC', border: '#1C4A31' },
  peach: { bg: '#3A2417', fg: '#FDBA8C', border: '#55341F' },
  sky: { bg: '#132B44', fg: '#93C5FD', border: '#1E3F62' },
  lavender: { bg: '#2A2145', fg: '#C4B5FD', border: '#3D3063' },
  butter: { bg: '#352B10', fg: '#FCD34D', border: '#4D3E17' },
  rose: { bg: '#3C1A24', fg: '#FDA4AF', border: '#582533' },
};

// Status colours for Badge / StatusPill (keys = backend status strings).
const STATUS_LIGHT = {
  pending: { bg: '#FEF3C7', fg: '#B45309' },
  in_progress: { bg: '#DBEAFE', fg: '#1D4ED8' },
  confirmed: { bg: '#DBEAFE', fg: '#1D4ED8' },
  resolved: { bg: '#DCFCE7', fg: '#166534' },
  completed: { bg: '#DCFCE7', fg: '#166534' },
  available: { bg: '#DCFCE7', fg: '#166534' },
  approved: { bg: '#DCFCE7', fg: '#166534' },
  adopted: { bg: '#EDE9FE', fg: '#6D28D9' },
  cancelled: { bg: '#FEE2E2', fg: '#B91C1C' },
  rejected: { bg: '#FEE2E2', fg: '#B91C1C' },
  failed: { bg: '#FEE2E2', fg: '#B91C1C' },
  closed: { bg: '#EEF1EC', fg: '#56635B' },
  low: { bg: '#EEF1EC', fg: '#4B5850' },
  medium: { bg: '#FEF3C7', fg: '#B45309' },
  high: { bg: '#FFEDD5', fg: '#C2410C' },
  critical: { bg: '#FEE2E2', fg: '#B91C1C' },
};

const STATUS_DARK = {
  pending: { bg: '#3A2E10', fg: '#FCD34D' },
  in_progress: { bg: '#172B4D', fg: '#93C5FD' },
  confirmed: { bg: '#172B4D', fg: '#93C5FD' },
  resolved: { bg: '#123222', fg: '#86EFAC' },
  completed: { bg: '#123222', fg: '#86EFAC' },
  available: { bg: '#123222', fg: '#86EFAC' },
  approved: { bg: '#123222', fg: '#86EFAC' },
  adopted: { bg: '#2A2145', fg: '#C4B5FD' },
  cancelled: { bg: '#3F1A1A', fg: '#FCA5A5' },
  rejected: { bg: '#3F1A1A', fg: '#FCA5A5' },
  failed: { bg: '#3F1A1A', fg: '#FCA5A5' },
  closed: { bg: '#25302A', fg: '#A3B1A8' },
  low: { bg: '#25302A', fg: '#A3B1A8' },
  medium: { bg: '#3A2E10', fg: '#FCD34D' },
  high: { bg: '#3D2614', fg: '#FDBA74' },
  critical: { bg: '#3F1A1A', fg: '#FCA5A5' },
};

// The first 14 keys are the ORIGINAL theme keys - every screen uses them, so
// never rename or remove them. Everything after is additive.
export const COLORS = {
  light: {
    background: '#F6F8F3',
    surface: '#FFFFFF',
    card: '#FFFFFF',
    primary: '#16A34A',
    primaryLight: '#E9F9EF',
    accent: '#2563EB',
    text: '#1C2A22',
    textSecondary: '#5D6B63',
    border: '#E3E9E1',
    success: '#16A34A',
    warning: '#D97706',
    error: '#DC2626',
    tabBar: '#FFFFFF',
    icon: '#6B7A71',

    primaryDark: '#15803D',
    primarySoft: '#D3F3DF',
    onPrimary: '#FFFFFF',
    onAccent: '#FFFFFF',
    onError: '#FFFFFF',
    textMuted: '#8A968F',
    surfaceAlt: '#F0F4EE',
    borderStrong: '#CBD5C9',
    info: '#2563EB',
    successSoft: '#DCFCE7',
    warningSoft: '#FEF3C7',
    errorSoft: '#FEE2E2',
    infoSoft: '#DBEAFE',
    overlay: 'rgba(16, 24, 20, 0.45)',
    shadow: '#1E3A2B',
    skeleton: '#E7ECE5',
    skeletonHighlight: '#F5F8F3',
    pattern: '#16A34A',
    tabBarActive: '#16A34A',
    tabBarInactive: '#8A968F',
    pastel: PASTEL_LIGHT,
    status: STATUS_LIGHT,
  },
  dark: {
    background: '#0E1611',
    surface: '#17211B',
    card: '#1A251E',
    primary: '#22C55E',
    primaryLight: '#11291A',
    accent: '#60A5FA',
    text: '#EDF5EF',
    textSecondary: '#A3B1A8',
    border: '#29372F',
    success: '#22C55E',
    warning: '#FBBF24',
    error: '#F87171',
    tabBar: '#17211B',
    icon: '#A3B1A8',

    primaryDark: '#16A34A',
    primarySoft: '#173A25',
    onPrimary: '#05210F',
    onAccent: '#08172E',
    onError: '#2A0808',
    textMuted: '#7D8C83',
    surfaceAlt: '#1F2B24',
    borderStrong: '#3A4A40',
    info: '#60A5FA',
    successSoft: '#123222',
    warningSoft: '#3A2E10',
    errorSoft: '#3F1A1A',
    infoSoft: '#172B4D',
    overlay: 'rgba(0, 0, 0, 0.6)',
    shadow: '#000000',
    skeleton: '#202C25',
    skeletonHighlight: '#2B3A31',
    pattern: '#22C55E',
    tabBarActive: '#22C55E',
    tabBarInactive: '#7D8C83',
    pastel: PASTEL_DARK,
    status: STATUS_DARK,
  },
};

export const PASTEL_NAMES = ['mint', 'peach', 'sky', 'lavender', 'butter', 'rose'];

// Stable pastel for any string (pet name, category id…).
export const pastelFor = (key) => {
  const s = String(key ?? '');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) | 0;
  return PASTEL_NAMES[Math.abs(h) % PASTEL_NAMES.length];
};

// ─── Spacing (4-pt grid) ────────────────────────────────────────────────
export const SPACE = {
  none: 0,
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
  huge: 48,
  screen: 20, // horizontal padding of every screen
};

// ─── Radii (generous + rounded) ─────────────────────────────────────────
export const RADIUS = {
  xs: 6,
  sm: 10,
  md: 14,
  lg: 18,
  xl: 24,
  xxl: 32,
  pill: 999,
};

// ─── Typography ─────────────────────────────────────────────────────────
// [fontSize, lineHeight, weight, extra]
const TYPE_SPEC = {
  display: [32, 38, '800', { letterSpacing: -0.4 }],
  h1: [26, 32, '800', { letterSpacing: -0.3 }],
  h2: [22, 28, '800', { letterSpacing: -0.2 }],
  h3: [18, 24, '700'],
  title: [16, 22, '700'],
  body: [15, 22, '400'],
  bodyStrong: [15, 22, '600'],
  small: [13, 18, '400'],
  smallStrong: [13, 18, '600'],
  caption: [12, 16, '600'],
  overline: [11, 14, '800', { letterSpacing: 1, textTransform: 'uppercase' }],
  button: [15, 20, '700'],
  number: [28, 32, '800', { letterSpacing: -0.5 }],
};

// When fonts are loaded we use the matching Nunito face and drop fontWeight
// (Android would otherwise fake-bold an already bold face). When they are
// not (load failed), we fall back to the system font + fontWeight.
export const buildType = (fontsLoaded) => {
  const out = {};
  Object.keys(TYPE_SPEC).forEach((k) => {
    const [fontSize, lineHeight, weight, extra] = TYPE_SPEC[k];
    out[k] = fontsLoaded
      ? { fontFamily: familyForWeight(weight), fontSize, lineHeight, ...(extra || {}) }
      : { fontWeight: weight, fontSize, lineHeight, ...(extra || {}) };
  });
  return out;
};

export const buildFont = (fontsLoaded) =>
  fontsLoaded
    ? { ...FONT_FAMILIES }
    : { regular: undefined, semibold: undefined, bold: undefined, extrabold: undefined };

// ─── Shadows ────────────────────────────────────────────────────────────
// Uses `boxShadow` (supported by RN 0.76+ on the New Architecture, Android 9+
// and iOS) for soft, diffuse shadows. Dark mode relies on borders instead.
export const buildShadow = (isDark) => {
  if (isDark) {
    const none = {};
    return {
      none,
      sm: { boxShadow: '0px 1px 2px rgba(0, 0, 0, 0.35)' },
      md: { boxShadow: '0px 4px 12px rgba(0, 0, 0, 0.35)' },
      lg: { boxShadow: '0px 10px 28px rgba(0, 0, 0, 0.45)' },
      glow: (hex = '#22C55E') => ({ boxShadow: `0px 6px 18px ${hexToRgba(hex, 0.35)}` }),
    };
  }
  return {
    none: {},
    sm: { boxShadow: '0px 1px 3px rgba(30, 58, 43, 0.08)' },
    md: { boxShadow: '0px 6px 16px rgba(30, 58, 43, 0.08), 0px 1px 3px rgba(30, 58, 43, 0.06)' },
    lg: { boxShadow: '0px 14px 32px rgba(30, 58, 43, 0.12), 0px 2px 6px rgba(30, 58, 43, 0.06)' },
    glow: (hex = '#16A34A') => ({ boxShadow: `0px 8px 20px ${hexToRgba(hex, 0.3)}` }),
  };
};

export function hexToRgba(hex, alpha = 1) {
  const h = String(hex).replace('#', '');
  if (h.length !== 6) return hex;
  const n = parseInt(h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

// ─── Motion ─────────────────────────────────────────────────────────────
// Every Reanimated animation in src/ui respects the OS "Reduce Motion" setting
// (ReduceMotion.System): timing/spring jump to their end value, layout
// animations are skipped, loops render a static frame instead.
// Sleek by default: structural UI (cards, lists, tabs, buttons, sheets,
// numbers) never overshoots; only the cute moments (success check, mascots,
// pet hero avatar, badge pops) use the small `springPop` overshoot.
// Key names are stable (screens read them through useTheme().motion).
export const MOTION = {
  duration: { fast: 150, base: 200, slow: 280, enter: 220, exit: 160, countUp: 500 },
  // Structural springs: critically damped, never overshoot.
  spring: { damping: 26, stiffness: 300, mass: 0.6, overshootClamping: true },
  springSlide: { damping: 30, stiffness: 320, mass: 0.7, overshootClamping: true },
  springGentle: { damping: 24, stiffness: 140, mass: 1 },
  // Legacy: press release is a timing curve now (see usePressScale).
  springRelease: { damping: 26, stiffness: 300, mass: 0.6, overshootClamping: true },
  // Cute moments only (success check, pet avatar tap): ~8% overshoot.
  springPop: { damping: 16, stiffness: 240, mass: 0.7 },
  // Legacy alias of springPop; do not use in new code.
  springBouncy: { damping: 16, stiffness: 240, mass: 0.7 },
  // Press feedback: quick ease into the pressed scale, smooth ease back.
  pressIn: 80,
  pressOut: 160,
  pressScale: 0.97,
  minPressScale: 0.94, // presses never shrink below this
  stagger: 30, // ms between list items
  maxStagger: 6, // items at/after this index appear without entrance animation
  maxStaggerDelay: 150, // cap on the per-item stagger part of an entrance delay
  enterDistance: 6, // px an entering card/section rises
  entranceWindow: 600, // ms after a screen's first entrance during which entrances may play
};
