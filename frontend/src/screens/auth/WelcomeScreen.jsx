import React from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import Animated, { FadeInDown, ZoomIn } from 'react-native-reanimated';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { Screen, Button, Mascot, PawIcon, enteringFor } from '../../ui';

const FEATURES = [
  { key: 'ai', label: 'AI Health Checks', icon: 'sparkles', tone: 'sky' },
  { key: 'report', label: 'Report Street Animals', icon: 'location', tone: 'peach' },
  { key: 'adopt', label: 'Pet Adoption', icon: 'home', tone: 'mint' },
  { key: 'vaccine', label: 'Vaccination Tracking', icon: 'medkit', tone: 'sky' },
];

// Little paws that pop in around the mascot, all in the brand mint so the
// pastels stay with the feature tiles. [top, left, size, rotation]
const HERO_PAWS = [
  [6, 18, 22, -24],
  [22, 182, 18, 18],
  [128, 4, 16, 12],
  [140, 190, 24, -14],
];

const HERO = 200;

// Mascot in a soft halo with paws popping in around it (plays once on mount).
function WelcomeHero() {
  const { theme, shadow } = useTheme();
  return (
    <View style={styles.hero}>
      <Animated.View
        entering={ZoomIn.springify().damping(14).stiffness(140)}
        style={[styles.halo, { backgroundColor: theme.primaryLight, borderColor: theme.primarySoft }]}
      >
        <View style={[styles.haloInner, { backgroundColor: theme.surface }, shadow.lg]}>
          <Mascot name="dog" size={122} />
        </View>
      </Animated.View>
      {HERO_PAWS.map(([top, left, size, rot], i) => (
        <Animated.View
          key={i}
          entering={ZoomIn.delay(380 + i * 110).springify().damping(12)}
          style={[styles.heroPaw, { top, left }]}
          pointerEvents="none"
        >
          <View style={{ transform: [{ rotate: `${rot}deg` }] }}>
            <PawIcon size={size} color={theme.pastel.mint.fg} heart={i === 3} />
          </View>
        </Animated.View>
      ))}
    </View>
  );
}

function FeatureTile({ feature, index }) {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[feature.tone];
  return (
    <Animated.View
      entering={enteringFor(index, { delay: 420 })}
      style={[
        styles.tile,
        { backgroundColor: theme.surface, borderColor: theme.border, borderRadius: radius.lg },
      ]}
    >
      <View style={[styles.tileIcon, { backgroundColor: p.bg, borderRadius: radius.md }]}>
        <Ionicons name={feature.icon} size={18} color={p.fg} />
      </View>
      <Text style={[type.smallStrong, styles.tileText, { color: theme.text }]} numberOfLines={2}>
        {feature.label}
      </Text>
    </Animated.View>
  );
}

export default function WelcomeScreen({ navigation }) {
  const { completeWelcome } = useAuth();
  const { theme, type, radius } = useTheme();

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <LinearGradient
        colors={[theme.primarySoft, theme.primaryLight, theme.background]}
        locations={[0, 0.42, 0.85]}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />
      <Screen
        edges={['top', 'bottom']}
        pattern
        style={styles.transparent}
        contentContainerStyle={styles.content}
      >
        <View style={styles.top}>
          <WelcomeHero />

          <Animated.View
            entering={FadeInDown.delay(160).springify().damping(18)}
            style={[styles.kicker, { backgroundColor: theme.surface, borderColor: theme.primarySoft, borderRadius: radius.pill }]}
          >
            <Text style={[type.caption, { color: theme.primary }]}>Welcome, friend!{' '}</Text>
          </Animated.View>

          <Animated.View entering={FadeInDown.delay(230).springify().damping(18)} style={styles.titleWrap}>
            <Text
              style={[type.display, styles.center, { color: theme.text }]}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              numberOfLines={3}
              accessibilityRole="header"
            >
              Integrated Animal{'\n'}Welfare and{'\n'}
              <Text style={{ color: theme.primary }}>Rescue System</Text>
            </Text>
          </Animated.View>

          <Animated.Text
            entering={FadeInDown.delay(300).springify().damping(18)}
            style={[type.body, styles.center, styles.subtitle, { color: theme.textSecondary }]}
          >
            Protecting, healing, and connecting animals with loving homes.
          </Animated.Text>

          <View style={styles.grid}>
            {FEATURES.map((f, i) => (
              <FeatureTile key={f.key} feature={f} index={i} />
            ))}
          </View>
        </View>

        <Animated.View entering={FadeInDown.delay(640).springify().damping(18)} style={styles.actions}>
          <Button
            title="Get Started"
            iconRight="arrow-forward"
            size="lg"
            fullWidth
            onPress={async () => {
              await completeWelcome();
              navigation.navigate('Login');
            }}
          />
          <Pressable
            onPress={async () => {
              await completeWelcome();
              navigation.navigate('Register');
            }}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="New here? Create Account"
            style={({ pressed }) => [styles.secondaryBtn, { opacity: pressed ? 0.6 : 1 }]}
          >
            <Text style={[type.body, { color: theme.textSecondary }]}>
              New here? <Text style={{ color: theme.primary, fontWeight: '700' }}>Create Account</Text>{' '}
            </Text>
          </Pressable>
        </Animated.View>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  transparent: { backgroundColor: 'transparent' },
  content: { justifyContent: 'space-between' },
  top: { alignItems: 'center' },
  hero: { width: HERO + 16, height: HERO - 24, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  halo: {
    width: 164,
    height: 164,
    borderRadius: 82,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  haloInner: { width: 138, height: 138, borderRadius: 69, alignItems: 'center', justifyContent: 'center' },
  heroPaw: { position: 'absolute' },
  kicker: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 5,
    paddingHorizontal: 12,
    borderWidth: 1,
    marginTop: 8,
  },
  titleWrap: { alignSelf: 'stretch', marginTop: 12 },
  center: { textAlign: 'center' },
  subtitle: { marginTop: 8, paddingHorizontal: 12 },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 10,
    alignSelf: 'stretch',
    marginTop: 22,
  },
  tile: {
    width: '48.5%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderWidth: 1,
    minHeight: 58,
  },
  tileIcon: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  tileText: { flex: 1 },
  actions: { alignSelf: 'stretch', marginTop: 24 },
  secondaryBtn: { alignSelf: 'center', paddingVertical: 12, marginTop: 4 },
});
