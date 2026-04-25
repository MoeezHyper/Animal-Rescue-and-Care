import React, { useRef, useEffect } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, Animated, ImageBackground, Dimensions, StatusBar,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';

const { width, height } = Dimensions.get('window');

export default function WelcomeScreen({ navigation }) {
  const { theme } = useTheme();
  const { completeWelcome } = useAuth();
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(40)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(fadeAnim, { toValue: 1, duration: 900, useNativeDriver: true }),
      Animated.spring(slideAnim, { toValue: 0, tension: 60, friction: 8, useNativeDriver: true }),
    ]).start();
  }, []);

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" />
      <LinearGradient
        colors={['#052e16', '#16a34a', '#22d3ee']}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />

      {/* Decorative circles */}
      <View style={[styles.circle, styles.circleTopRight, { borderColor: 'rgba(255,255,255,0.15)' }]} />
      <View style={[styles.circle, styles.circleBottomLeft, { borderColor: 'rgba(255,255,255,0.1)' }]} />

      <Animated.View style={[styles.content, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
        <Text style={styles.emoji}>🐾</Text>
        <Text style={styles.title}>Animal Rescue{'\n'}& Care</Text>
        <Text style={styles.subtitle}>
          Protecting, healing, and connecting{'\n'}animals with loving homes.
        </Text>

        <View style={styles.features}>
          {['🏥 AI-Powered Health Detection', '🗺️ Report Street Animals', '🏠 Pet Adoption Platform', '💉 Vaccination Tracking'].map((feat, i) => (
            <View key={i} style={styles.featureItem}>
              <Text style={styles.featureText}>{feat}</Text>
            </View>
          ))}
        </View>

        <TouchableOpacity
          style={styles.primaryBtn}
          onPress={async () => {
            await completeWelcome();
            navigation.navigate('Login');
          }}
          activeOpacity={0.85}
        >
          <Text style={styles.primaryBtnText}>Get Started</Text>
        </TouchableOpacity>

        <TouchableOpacity 
          onPress={async () => {
            await completeWelcome();
            navigation.navigate('Register');
          }} 
          style={styles.secondaryBtn}
        >
          <Text style={styles.secondaryBtnText}>
            New here? <Text style={{ fontWeight: '700' }}>Create Account</Text>
          </Text>
        </TouchableOpacity>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 32, paddingTop: 60 },
  emoji: { fontSize: 72, marginBottom: 16 },
  title: { fontSize: 38, fontWeight: '900', color: '#fff', textAlign: 'center', lineHeight: 46, marginBottom: 12 },
  subtitle: { fontSize: 15, color: 'rgba(255,255,255,0.8)', textAlign: 'center', lineHeight: 22, marginBottom: 36 },
  features: { width: '100%', marginBottom: 40, gap: 10 },
  featureItem: {
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  featureText: { color: '#fff', fontSize: 14, fontWeight: '500' },
  primaryBtn: {
    backgroundColor: '#fff',
    borderRadius: 14,
    paddingVertical: 16,
    paddingHorizontal: 60,
    marginBottom: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
    elevation: 5,
  },
  primaryBtnText: { color: '#16a34a', fontSize: 17, fontWeight: '800', letterSpacing: 0.3 },
  secondaryBtn: { paddingVertical: 8 },
  secondaryBtnText: { color: 'rgba(255,255,255,0.85)', fontSize: 14 },
  circle: { position: 'absolute', borderRadius: 999, borderWidth: 60 },
  circleTopRight: { width: 280, height: 280, top: -100, right: -100 },
  circleBottomLeft: { width: 200, height: 200, bottom: -60, left: -80 },
});
