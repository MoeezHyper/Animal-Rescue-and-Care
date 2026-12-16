// Round avatar: photo → emoji → initials, on a pastel picked from the name.
//   <Avatar name="Bella" species="dog" />           🐶 on a stable pastel
//   <Avatar uri={pet.image_url} name={pet.name} size={56} />
//   <Avatar name="Dr. Sara Khan" />                 "SK"
//   <Avatar emoji="🩺" tone="sky" ring />
import React, { useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../context/ThemeContext';

const SPECIES_EMOJI = {
  dog: '🐶',
  cat: '🐱',
  bird: '🐦',
  rabbit: '🐰',
  bunny: '🐰',
  hamster: '🐹',
  fish: '🐟',
  turtle: '🐢',
  horse: '🐴',
  cow: '🐮',
  goat: '🐐',
};

export const speciesEmoji = (species) => SPECIES_EMOJI[String(species || '').toLowerCase()] || null;

const initialsOf = (name) =>
  String(name || '')
    .replace(/^dr\.?\s+/i, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

// `onError` (optional) is called once when the photo fails to load (the
// avatar then falls back to emoji/initials as usual).
export const Avatar = ({ uri, name, emoji, species, size = 44, tone, ring = false, style, accessibilityLabel, onError }) => {
  const { theme, pastelFor, font } = useTheme();
  const [failed, setFailed] = useState(false);
  const p = theme.pastel[tone || pastelFor(name || species || emoji)];
  const glyph = emoji || speciesEmoji(species);
  const initials = initialsOf(name);
  const showImage = uri && !failed;

  return (
    <View
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel || name || 'Avatar'}
      style={[
        styles.base,
        { width: size, height: size, borderRadius: size / 2, backgroundColor: p.bg },
        ring && { borderWidth: 2.5, borderColor: theme.surface, boxShadow: `0px 0px 0px 2px ${p.fg}` },
        style,
      ]}
    >
      {showImage ? (
        <Image
          source={{ uri }}
          onError={() => {
            setFailed(true);
            if (onError) onError();
          }}
          style={{ width: size, height: size, borderRadius: size / 2 }}
        />
      ) : glyph ? (
        <Text style={{ fontSize: size * 0.5 }}>{glyph}</Text>
      ) : initials ? (
        <Text
          style={[
            { fontSize: size * 0.38, color: p.fg },
            font.extrabold ? { fontFamily: font.extrabold } : { fontWeight: '800' },
          ]}
        >
          {initials}
        </Text>
      ) : (
        <Text style={{ fontSize: size * 0.5 }}>🐾</Text>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  base: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
});

export default Avatar;
