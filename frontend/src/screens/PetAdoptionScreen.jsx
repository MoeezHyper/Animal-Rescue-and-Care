import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Image, Alert, ActivityIndicator } from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { adoptionApi } from '../api/index';
import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';

export default function PetAdoptionScreen({ navigation }) {
  const { theme } = useTheme();
  const [listings, setListings] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => { load(); }, []);

  const load = async () => {
    setLoading(true);
    try {
      const res = await adoptionApi.getListings();
      setListings(res.data.listings || []);
    } catch (e) {} finally { setLoading(false); }
  };

  const adopt = async (listingId) => {
    Alert.prompt('Adoption Request', 'Add a message for the owner:', async (message) => {
      try {
        await adoptionApi.submitRequest({ listing_id: listingId, message });
        Alert.alert('✅ Request Sent', 'The owner will review your adoption request!');
      } catch (err) { Alert.alert('Error', err.message); }
    });
  };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={styles.container}>
      <Text style={[styles.title, { color: theme.text }]}>🏠 Pet Adoption</Text>
      <Text style={[styles.subtitle, { color: theme.textSecondary }]}>Find your perfect furry companion</Text>

      <Button title="+ List a Pet for Adoption" onPress={() => Alert.alert('Coming Soon', 'In-app listing form coming soon!')} variant="secondary" style={{ marginBottom: 20 }} />

      {loading ? <ActivityIndicator color={theme.primary} size="large" style={{ marginTop: 40 }} /> : (
        listings.length === 0 ? (
          <Card style={styles.emptyCard}>
            <Text style={styles.emptyEmoji}>🐾</Text>
            <Text style={[styles.emptyText, { color: theme.textSecondary }]}>No pets available for adoption yet</Text>
          </Card>
        ) : listings.map(l => (
          <Card key={l.id} style={styles.listingCard}>
            {l.images?.[0] && <Image source={{ uri: l.images[0] }} style={styles.petImage} resizeMode="cover" />}
            <View style={styles.petInfo}>
              <View style={styles.petHeader}>
                <Text style={[styles.petName, { color: theme.text }]}>{l.pet_name}</Text>
                <Badge status={l.status} />
              </View>
              <Text style={[styles.petDetails, { color: theme.textSecondary }]}>
                {l.species} · {l.breed} · {l.age_years}yr · {l.gender}
              </Text>
              <Text style={[styles.petDesc, { color: theme.textSecondary }]} numberOfLines={2}>{l.description}</Text>

              <View style={styles.tagsRow}>
                {l.is_vaccinated && <View style={[styles.tag, { backgroundColor: '#d1fae5' }]}><Text style={[styles.tagText, { color: '#065f46' }]}>💉 Vaccinated</Text></View>}
                {l.is_neutered && <View style={[styles.tag, { backgroundColor: '#dbeafe' }]}><Text style={[styles.tagText, { color: '#1d4ed8' }]}>✂️ Neutered</Text></View>}
              </View>

              {l.status === 'available' && (
                <Button title="❤️ Request Adoption" onPress={() => adopt(l.id)} size="sm" style={{ marginTop: 12 }} />
              )}
            </View>
          </Card>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  title: { fontSize: 24, fontWeight: '800', marginBottom: 6 },
  subtitle: { fontSize: 13, marginBottom: 16 },
  emptyCard: { alignItems: 'center', paddingVertical: 50 },
  emptyEmoji: { fontSize: 48, marginBottom: 12 },
  emptyText: { fontSize: 14 },
  listingCard: { padding: 0, overflow: 'hidden', marginBottom: 16 },
  petImage: { width: '100%', height: 180 },
  petInfo: { padding: 16 },
  petHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  petName: { fontSize: 20, fontWeight: '800' },
  petDetails: { fontSize: 13, marginBottom: 6 },
  petDesc: { fontSize: 13, lineHeight: 18 },
  tagsRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
  tag: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  tagText: { fontSize: 11, fontWeight: '700' },
});
