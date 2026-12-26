import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, Image, Alert, Switch, Pressable,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../context/ThemeContext';
import { adoptionApi } from '../../api/index';
import {
  Screen, ScreenHeader, Card, Button, Input, Chip, ProgressBar, useToast,
} from '../../ui';
import { HOME_TYPE_OPTIONS, formatAge, SpeciesGlyph } from '../../utils/adoption';
import { errorMessage, useClearErrorsOnEdit, useMountedRef } from '../../utils/screenHelpers';
import { invalidateAdoptionQueries } from '../../utils/queryKeys';

// ── Local primitives ─────────────────────────────────────────────────────────

// Icon bubble + title + optional helper line at the top of a form card.
function SectionHead({ icon, tone, title, subtitle }) {
  const { theme, type, radius } = useTheme();
  const p = theme.pastel[tone];
  return (
    <View style={styles.sectionHead}>
      <View style={[styles.bubble, { backgroundColor: p.bg, borderRadius: radius.sm }]}>
        <Ionicons name={icon} size={18} color={p.fg} />
      </View>
      <View style={styles.flex1}>
        <Text style={[type.title, { color: theme.text }]}>{title}</Text>
        {subtitle ? <Text style={[type.caption, { color: theme.textMuted }]}>{subtitle}</Text> : null}
      </View>
    </View>
  );
}

// The whole row toggles, not just the small switch.
function ToggleRow({ icon, label, value, onChange }) {
  const { theme, type, radius } = useTheme();
  return (
    <Pressable
      onPress={() => onChange(!value)}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.toggleRow,
        { backgroundColor: value ? theme.primaryLight : theme.surfaceAlt, borderRadius: radius.md, opacity: pressed ? 0.8 : 1 },
      ]}
    >
      <Ionicons name={icon} size={18} color={value ? theme.primary : theme.icon} />
      <Text style={[type.bodyStrong, styles.flex1, { color: theme.text }]}>{label}</Text>
      <Switch
        style={{ alignSelf: 'center' }} // iOS puts it at the top of the row otherwise
        ios_backgroundColor={theme.borderStrong}
        value={value}
        onValueChange={onChange}
        trackColor={{ false: theme.borderStrong, true: theme.primary }}
        thumbColor={theme.surface}
      />
    </Pressable>
  );
}

export default function ApplyForAdoptionScreen({ navigation, route }) {
  const { theme, type, radius, space } = useTheme();
  const toast = useToast();
  const listing = route.params?.listing || {};
  const [form, setForm] = useState({
    message: '', phone: '', address: '', home_type: '', has_other_pets: false, has_children: false, experience: '',
  });
  const [errors, setErrors] = useState({});
  useClearErrorsOnEdit(setErrors, form);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const mounted = useMountedRef();
  const allowLeave = useRef(false); // set right before leaving after a successful send
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const petName = listing.pet_name || 'this pet';

  const isDirty = useCallback(() => (
    !!(form.message.trim() || form.phone.trim() || form.address.trim() || form.experience.trim()
      || form.home_type || form.has_other_pets || form.has_children)
  ), [form]);

  useEffect(() => navigation.addListener('beforeRemove', (e) => {
    if (allowLeave.current || !isDirty()) return;
    e.preventDefault();
    Alert.alert('Discard your application?', "What you've entered won't be saved.", [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => navigation.dispatch(e.data.action) },
    ]);
  }), [navigation, isDirty]);

  const submit = async () => {
    if (inFlight.current) return; // double-tap guard
    if (!listing.id) {
      Alert.alert('Listing unavailable', 'Go back and open the pet again.');
      return;
    }
    const e = {};
    if (!form.message.trim()) e.message = 'Tell the poster why you would be a good match';
    if (form.phone.trim() && !/^[0-9+\-\s().]{6,25}$/.test(form.phone.trim())) e.phone = 'Enter a valid phone number';
    setErrors(e);
    if (Object.keys(e).length) return;

    inFlight.current = true;
    setSending(true);
    try {
      await adoptionApi.apply(listing.id, {
        message: form.message.trim(),
        phone: form.phone.trim() || undefined,
        address: form.address.trim() || undefined,
        home_type: form.home_type || undefined,
        has_other_pets: form.has_other_pets,
        has_children: form.has_children,
        experience: form.experience.trim() || undefined,
      });
      invalidateAdoptionQueries();
      toast.success(`Application sent for ${petName}. You can follow it here or under Applied.`, { duration: 4000 });
      allowLeave.current = true;
      if (mounted.current) navigation.goBack();
    } catch (err) {
      if (err.status === 409) {
        // Already applied, or the pet stopped taking applications: nothing to
        // fix in this form, so refresh the lists and go back to the listing.
        invalidateAdoptionQueries();
        const already = /already applied/i.test(errorMessage(err));
        const leave = () => {
          allowLeave.current = true;
          if (mounted.current) navigation.goBack();
        };
        Alert.alert(
          already ? 'You already applied' : `${petName} is not taking applications`,
          already
            ? `You can follow your application for ${petName} on the listing or under Applied.`
            : 'The poster is no longer accepting applications for this pet. Other pets are waiting in Browse.',
          [{ text: 'OK', onPress: leave }],
          { cancelable: true, onDismiss: leave },
        );
      } else {
        Alert.alert('Could not apply', errorMessage(err));
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setSending(false);
    }
  };

  // Gentle "how complete is it" meter (purely visual; only the message is required).
  const filled = [form.message.trim(), form.experience.trim(), form.home_type, form.phone.trim(), form.address.trim()]
    .filter(Boolean).length;
  const progress = filled / 5;
  const meta = [listing.breed || listing.species, formatAge(listing.age_years)].filter(Boolean).join(' · ');

  return (
    <Screen
      footer={(
        <Button title="Send application" icon="paper-plane" size="lg" fullWidth loading={sending} onPress={submit} />
      )}
    >
      <ScreenHeader
        title={`Apply to adopt ${petName}`}
        subtitle="Only the message is required"
      />

      {/* Who you're applying for */}
      <Card tint="rose" index={0}>
        <View style={styles.petRow}>
          {listing.images?.[0] ? (
            <Image source={{ uri: listing.images[0] }} style={[styles.petThumb, { borderRadius: radius.md }]} accessibilityIgnoresInvertColors />
          ) : (
            <View style={[styles.petThumb, styles.center, { backgroundColor: theme.surface, borderRadius: radius.md }]}>
              <SpeciesGlyph species={listing.species} size={30} />
            </View>
          )}
          <View style={styles.flex1}>
            <Text style={[type.caption, { color: theme.pastel.rose.fg }]}>You're applying to adopt</Text>
            <Text style={[type.h3, { color: theme.text }]} numberOfLines={1}>{listing.pet_name}</Text>
            {!!meta && <Text style={[type.small, { color: theme.textSecondary }]} numberOfLines={1}>{meta}</Text>}
          </View>
          <Ionicons name="heart" size={26} color={theme.pastel.rose.fg} />
        </View>
        <View style={[styles.progressRow, { backgroundColor: theme.surface, borderRadius: radius.md }]}>
          <ProgressBar value={progress} tone="rose" height={8} showPaw />
          <Text style={[type.caption, { color: theme.textSecondary, marginTop: 6 }]}>
            {filled >= 4 ? 'Looking great, ready to send! 🐾' : form.message.trim() ? 'Nice! A few more details help the poster decide.' : 'Start with a short message to the poster.'}
          </Text>
        </View>
      </Card>

      <Card index={1}>
        <SectionHead icon="chatbubble-ellipses-outline" tone="rose" title="About you" />
        <Input
          label="Message to the poster *"
          placeholder={`Why would you be a great home for ${petName}?`}
          value={form.message}
          onChangeText={set('message')}
          multiline
          numberOfLines={4}
          autoCapitalize="sentences"
          error={errors.message}
        />
        <Input
          label="Previous pet experience"
          placeholder="Pets you have cared for before…"
          value={form.experience}
          onChangeText={set('experience')}
          multiline
          numberOfLines={3}
          autoCapitalize="sentences"
          style={{ marginBottom: 0 }}
        />
      </Card>

      <Card index={2}>
        <SectionHead icon="home-outline" tone="butter" title="Your home" />
        <Text style={[type.smallStrong, { color: theme.textSecondary, marginBottom: space.sm }]}>Home type</Text>
        <View style={styles.chipWrap}>
          {HOME_TYPE_OPTIONS.map((h) => (
            <Chip
              key={h.value}
              label={`${h.emoji} ${h.label}`}
              selected={form.home_type === h.value}
              onPress={() => set('home_type')(form.home_type === h.value ? '' : h.value)}
            />
          ))}
        </View>
        <View style={{ gap: space.sm, marginTop: space.lg }}>
          <ToggleRow icon="paw-outline" label="I have other pets" value={form.has_other_pets} onChange={set('has_other_pets')} />
          <ToggleRow icon="happy-outline" label="Children live at home" value={form.has_children} onChange={set('has_children')} />
        </View>
      </Card>

      <Card index={3}>
        <SectionHead icon="call-outline" tone="sky" title="Contact" />
        <Input
          label="Phone"
          placeholder="So the poster can reach you"
          leftIcon="call-outline"
          value={form.phone}
          onChangeText={set('phone')}
          keyboardType="phone-pad"
          error={errors.phone}
        />
        <Input
          label="Address / area"
          placeholder="City and area"
          leftIcon="location-outline"
          value={form.address}
          onChangeText={set('address')}
          autoCapitalize="words"
        />
        <View style={[styles.privacy, { backgroundColor: theme.surfaceAlt, borderRadius: radius.md }]}>
          <Ionicons name="lock-closed-outline" size={14} color={theme.textMuted} />
          <Text style={[type.caption, styles.flex1, { color: theme.textSecondary }]}>
            Only the poster of this pet can see your application.
          </Text>
        </View>
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  petRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  petThumb: { width: 64, height: 64 },
  progressRow: { marginTop: 14, padding: 12 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 },
  bubble: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6, paddingHorizontal: 12, minHeight: 52 },
  privacy: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10 },
});
