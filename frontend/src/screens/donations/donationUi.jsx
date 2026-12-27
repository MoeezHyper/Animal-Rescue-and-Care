// Small visual building blocks shared by the donation screens only
// (composed from the design system; no business logic here).
import React from "react";
import { View, Text, Image, StyleSheet } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useTheme } from "../../context/ThemeContext";
import { PawIcon, Skeleton } from "../../ui";
import { CATEGORY_META } from "../../utils/donationFormat";

// Pastel used for each campaign category (see UI_GUIDE §1.2).
const CATEGORY_TONE = {
  general: "mint",
  medical: "sky",
  food: "peach",
  shelter: "butter",
  rescue: "rose",
  vaccination: "lavender",
};
export const toneForCategory = (category) => CATEGORY_TONE[category] || "mint";

// A few paws scattered over the placeholder cover: [left%, top%, size, rotation].
const COVER_PAWS = [
  [6, 14, 22, -20],
  [80, 10, 18, 18],
  [16, 64, 16, 12],
  [72, 60, 26, -14],
  [44, 6, 12, 8],
];

/**
 * Campaign cover: the photo with a soft bottom scrim, or (no photo) a pastel
 * panel with the category emoji and (unless paws={false}) a sprinkle of paws.
 * `children` render on top (e.g. a category pill), anchored bottom-left.
 */
export function CoverArt({ uri, category, height = 140, radiusStyle, style, paws = true, children }) {
  const { theme } = useTheme();
  const meta = CATEGORY_META[category] || CATEGORY_META.general;
  const p = theme.pastel[toneForCategory(category)];

  return (
    <View style={[styles.cover, { height, backgroundColor: p.bg }, radiusStyle, style]}>
      {uri ? (
        <>
          <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors />
          <LinearGradient
            pointerEvents="none"
            colors={["transparent", theme.overlay]}
            start={{ x: 0.5, y: 0.35 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
        </>
      ) : (
        <>
          {paws && COVER_PAWS.map(([x, y, size, rot], i) => (
            <View
              // eslint-disable-next-line react/no-array-index-key
              key={i}
              pointerEvents="none"
              style={{ position: "absolute", left: `${x}%`, top: `${y}%`, opacity: 0.22, transform: [{ rotate: `${rot}deg` }] }}
            >
              <PawIcon size={size} color={p.fg} />
            </View>
          ))}
          <View style={[styles.emojiBubble, { backgroundColor: theme.surface, width: height * 0.5, height: height * 0.5, borderRadius: height * 0.25 }]}>
            <Text style={{ fontSize: height * 0.24 }}>{meta.emoji}</Text>
          </View>
        </>
      )}
      {children ? <View style={styles.overlay} pointerEvents="box-none">{children}</View> : null}
    </View>
  );
}

/** Pill showing the category on top of a cover. */
export function CategoryPill({ category, onImage = false }) {
  const { theme, type } = useTheme();
  const meta = CATEGORY_META[category] || CATEGORY_META.general;
  const p = theme.pastel[toneForCategory(category)];
  return (
    <View style={[styles.pill, { backgroundColor: onImage ? theme.surface : p.bg, borderColor: p.border }]}>
      <Text style={styles.pillEmoji}>{meta.emoji}</Text>
      <Text style={[type.caption, { color: p.fg }]} numberOfLines={1}>{meta.label}{' '}</Text>
    </View>
  );
}

// The wallets' own app icons (white background, so they also read in dark mode).
const WALLET_LOGOS = {
  jazzcash: require("../../../assets/payments/jazzcash.png"),
  easypaisa: require("../../../assets/payments/easypaisa.png"),
};

/** Small icon for a payment method tab: the wallet's real logo, or a card. Decorative: pair it with the label. */
export function PaymentMethodIcon({ method }) {
  const { type } = useTheme();
  const logo = WALLET_LOGOS[method];
  // The label's own text style keeps the emoji level with it.
  if (!logo) return <Text style={type.smallStrong}>💳</Text>;
  return (
    <Image source={logo} style={styles.walletLogo} resizeMode="contain" accessible={false} accessibilityIgnoresInvertColors />
  );
}

/** Card-shaped placeholder while campaigns load (cover + title + bar). */
export function CampaignSkeleton({ withCover = true }) {
  const { theme, radius } = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.skeletonCard, { backgroundColor: theme.card, borderColor: theme.border, borderRadius: radius.lg }]}
    >
      {withCover ? <Skeleton height={110} radius={radius.md} /> : null}
      <View style={{ gap: 8, marginTop: withCover ? 12 : 0 }}>
        <Skeleton width="70%" height={16} />
        <Skeleton width="45%" height={11} />
        <Skeleton height={10} radius={5} style={{ marginTop: 6 }} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  walletLogo: { width: 18, height: 18, borderRadius: 4 },
  cover: { width: "100%", overflow: "hidden", alignItems: "center", justifyContent: "center" },
  emojiBubble: { alignItems: "center", justifyContent: "center" },
  overlay: { position: "absolute", left: 12, right: 12, bottom: 10, flexDirection: "row", alignItems: "center", gap: 6 },
  pill: { flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1 },
  pillEmoji: { fontSize: 12 },
  skeletonCard: { padding: 14, borderWidth: 1, marginVertical: 6 },
});
