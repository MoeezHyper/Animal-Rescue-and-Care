import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { useTheme } from "../../context/ThemeContext";
import { ProgressBar as BaseProgressBar } from "../../ui";

/**
 * Labelled, animated progress bar for the donation screens (wraps the design-system
 * ProgressBar, which eases to its value on mount and on change).
 * `percent` may exceed 100 - the bar is clamped, the label is not.
 *   <ProgressBar percent={72} label={`${formatRs(7200)} raised`} rightLabel={`72% of ${formatRs(10000)}`} />
 *   (formatRs from utils/donationFormat: "Rs 7,200" in Pakistan, "≈ £19" in GBP)
 *   <ProgressBar percent={40} tone="sky" height={12} showPaw />
 */
export default function ProgressBar({ percent = 0, color, tone, height = 10, label, rightLabel, showPaw = false, style }) {
  const { theme, type } = useTheme();
  const p = Math.max(0, Math.min(100, Number(percent) || 0));
  return (
    <View style={style}>
      {!!(label || rightLabel) && (
        <View style={styles.labels}>
          <Text style={[type.smallStrong, styles.label, { color: theme.text }]} numberOfLines={1}>{label}</Text>
          {rightLabel ? (
            <Text
              style={[type.caption, styles.rightLabel, { color: theme.textSecondary }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
            >
              {rightLabel}{' '}
            </Text>
          ) : null}
        </View>
      )}
      <BaseProgressBar
        value={p / 100}
        tone={tone}
        color={color}
        height={height}
        showPaw={showPaw}
        accessibilityLabel={[label, rightLabel].filter(Boolean).join(", ") || `${Math.round(p)} percent`}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  labels: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", marginBottom: 6, gap: 8 },
  // Long amounts on the right never push the left label off screen: each side
  // keeps room and the right one shrinks a little before it truncates.
  label: { flex: 1, minWidth: 64 },
  rightLabel: { flexShrink: 1, maxWidth: "68%", textAlign: "right" },
});
