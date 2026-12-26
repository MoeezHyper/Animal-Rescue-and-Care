import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, Image, Alert, Switch, Pressable,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated from 'react-native-reanimated';
import * as ImagePicker from 'expo-image-picker';
import { useTheme } from '../../context/ThemeContext';
import { adoptionApi, petApi } from '../../api/index';
import {
  Screen, ScreenHeader, Card, Button, Input, Chip, Badge, IconButton, useToast,
  fadeIn, exitFade, layoutMove,
} from '../../ui';
import { PetPicker } from '../../components/PetPicker';
import {
  SPECIES_OPTIONS, GENDER_OPTIONS, SIZE_OPTIONS, MAX_ADOPTION_IMAGES, speciesChip,
} from '../../utils/adoption';
import { errorMessage, useClearErrorsOnEdit, useMountedRef } from '../../utils/screenHelpers';
import { invalidateAdoptionQueries, qk, TTL } from '../../utils/queryKeys';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import { possessive } from '../ai/checks';

// ── Local primitives ─────────────────────────────────────────────────────────

// Icon bubble + title (+ helper line) at the top of a form card.
function SectionHead({ icon, tone, title, subtitle, right }) {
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
      {right ? <View>{right}</View> : null}
    </View>
  );
}

function FieldLabel({ children, style }) {
  const { theme, type } = useTheme();
  return <Text style={[type.smallStrong, styles.fieldLabel, { color: theme.textSecondary }, style]}>{children}</Text>;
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

// One photo tile with a remove button; fades in/out and the row re-flows on
// an eased curve. The translucent "ghost" tile (pet avatar placeholder) skips
// the fades so its 0.6 opacity is never overridden by the animation.
function PhotoTile({ uri, onRemove, cover, ghost }) {
  const { theme, radius } = useTheme();
  return (
    <Animated.View
      entering={ghost ? undefined : fadeIn(0, 160)}
      exiting={ghost ? undefined : exitFade(140)}
      layout={layoutMove}
      style={[styles.photoWrap, ghost && { opacity: 0.6 }]}
    >
      <Image source={{ uri }} style={[styles.photo, { borderRadius: radius.md, backgroundColor: theme.surfaceAlt }]} />
      {cover && <Badge label="Cover" tone="mint" size="sm" style={styles.coverBadge} />}
      {onRemove && (
        <IconButton
          name="close"
          size={26}
          variant="danger"
          accessibilityLabel="Remove photo"
          onPress={onRemove}
          style={[styles.removeBtn, { borderColor: theme.card, borderWidth: 2 }]}
        />
      )}
    </Animated.View>
  );
}

const KNOWN_SPECIES = SPECIES_OPTIONS.map((s) => s.value).filter((s) => s !== 'Other');

const toForm = (l = {}) => {
  const species = l.species || '';
  const known = KNOWN_SPECIES.find((s) => s.toLowerCase() === species.toLowerCase());
  return {
    pet_name: l.pet_name || '',
    species: known || (species ? 'Other' : ''),
    otherSpecies: known ? '' : species,
    breed: l.breed || '',
    age_years: l.age_years !== null && l.age_years !== undefined ? String(l.age_years) : '',
    gender: l.gender || '',
    size: l.size || '',
    color: l.color || '',
    is_vaccinated: !!l.is_vaccinated,
    is_neutered: !!l.is_neutered,
    health_notes: l.health_notes || '',
    description: l.description || '',
    location: l.location || '',
    contact_phone: l.contact_phone || '',
  };
};

export default function PostAdoptionScreen({ navigation, route }) {
  const { theme, type, radius, space } = useTheme();
  const toast = useToast();
  const editing = route.params?.listing || null;
  const [form, setForm] = useState(() => toForm(editing || {}));
  const initialForm = useRef(form);
  const [existing, setExisting] = useState(editing?.images || []); // URLs kept (edit mode)
  const [removed, setRemoved] = useState([]);
  const [photos, setPhotos] = useState([]); // new: { uri, mimeType, fileName }
  // Opened from a pet profile ("Find Bella a new home"): that pet is the
  // context, so the form starts filled from it (ignored when editing).
  const startPetId = useRef(editing ? '' : String(route.params?.petId || ''));
  const [petId, setPetId] = useState(startPetId.current);
  const [petAvatar, setPetAvatar] = useState(null);
  const [errors, setErrors] = useState({});
  useClearErrorsOnEdit(setErrors, { ...form, species: `${form.species}|${form.otherSpecies}` });
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const petReq = useRef(0);
  const mounted = useMountedRef();
  const allowLeave = useRef(false); // set right before leaving after a successful save

  // Only offer "copy from my pets" when the user has pets (shared cached list).
  const { data: myPets } = useCachedQuery(
    editing ? null : qk.pets(),
    () => petApi.getAll().then((res) => res?.data?.pets || []),
    { ttl: TTL.pets },
  );
  const hasPets = !editing && Array.isArray(myPets) && myPets.length > 0;

  const isDirty = useCallback(() => {
    const start = initialForm.current;
    const formChanged = Object.keys(start).some((k) => start[k] !== form[k]);
    // The pet passed in from its profile is not a change the user made.
    return formChanged || photos.length > 0 || removed.length > 0 || petId !== startPetId.current;
  }, [form, photos, removed, petId]);

  useEffect(() => navigation.addListener('beforeRemove', (e) => {
    if (allowLeave.current || !isDirty()) return;
    e.preventDefault();
    Alert.alert(editing ? 'Discard your changes?' : 'Discard this listing?', undefined, [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => navigation.dispatch(e.data.action) },
    ]);
  }), [navigation, isDirty, editing]);

  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const photoCount = existing.length + photos.length;
  const remaining = MAX_ADOPTION_IMAGES - photoCount;

  // "Use one of my pets": copy the profile into the form (still editable).
  // Tapping the chosen pet again clears it (the copied details stay editable).
  // `fromProfile`: the pet came with the route, so the filled form becomes the
  // starting point (leaving without touching it does not ask to discard).
  const choosePet = async (tapped, { fromProfile = false } = {}) => {
    const id = !fromProfile && tapped && tapped === petId ? '' : tapped;
    const req = ++petReq.current; // the last tapped pet wins
    setPetId(id);
    if (!id) { setPetAvatar(null); return; }
    try {
      const res = await petApi.getOne(id);
      if (!mounted.current || req !== petReq.current) return;
      const p = res.data.pet || {};
      const gender = String(p.gender || '').toLowerCase();
      const fillFromPet = (f) => ({
        ...toForm({
          pet_name: p.name, species: p.species, breed: p.breed, age_years: p.age_years,
          gender: ['male', 'female', 'unknown'].includes(gender) ? gender : '', color: p.color,
        }),
        // keep what the user already typed for listing-only fields
        size: f.size, is_vaccinated: f.is_vaccinated, is_neutered: f.is_neutered, health_notes: f.health_notes,
        description: f.description || p.notes || '', location: f.location, contact_phone: f.contact_phone,
      });
      if (fromProfile) initialForm.current = fillFromPet(initialForm.current);
      setForm(fillFromPet);
      setPetAvatar(p.avatar_url || null);
    } catch (err) {
      if (mounted.current && req === petReq.current) Alert.alert('Could not load pet', errorMessage(err));
    }
  };

  // Fill the form from the pet passed in, once.
  useEffect(() => {
    if (startPetId.current) choosePet(startPetId.current, { fromProfile: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickPhotos = async (source) => {
    if (remaining <= 0) return Alert.alert('Photo limit', `You can add up to ${MAX_ADOPTION_IMAGES} photos.`);
    try {
      const perm = source === 'camera'
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return Alert.alert('Permission needed', 'Please allow access to add photos of the pet.');
      const opts = { mediaTypes: ['images'], quality: 0.7 };
      const res = source === 'camera'
        ? await ImagePicker.launchCameraAsync(opts)
        : await ImagePicker.launchImageLibraryAsync({ ...opts, allowsMultipleSelection: true, selectionLimit: remaining });
      if (res.canceled || !res.assets?.length) return;
      const picked = res.assets.slice(0, remaining).map((a, i) => ({
        uri: a.uri,
        mimeType: a.mimeType || 'image/jpeg',
        fileName: a.fileName || `adoption-${Date.now()}-${i}.jpg`,
      }));
      setPhotos((p) => [...p, ...picked]);
    } catch (err) {
      Alert.alert('Could not open ' + (source === 'camera' ? 'camera' : 'gallery'), err.message);
    }
  };

  const removeExisting = (url) => {
    setExisting((e) => e.filter((u) => u !== url));
    setRemoved((r) => [...r, url]);
  };

  const validate = () => {
    const e = {};
    if (!form.pet_name.trim()) e.pet_name = 'Pet name is required';
    if (!form.species) e.species = 'Choose a species';
    if (form.species === 'Other' && !form.otherSpecies.trim()) e.species = 'Type the species';
    if (form.age_years.trim()) {
      const n = Number(form.age_years.replace(',', '.'));
      if (!Number.isFinite(n) || n < 0 || n > 40) e.age_years = 'Age must be between 0 and 40 years';
    }
    if (form.contact_phone.trim() && !/^[0-9+\-\s().]{6,25}$/.test(form.contact_phone.trim())) {
      e.contact_phone = 'Enter a valid phone number';
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const submit = async () => {
    if (inFlight.current) return undefined; // double-tap guard
    if (!validate()) return Alert.alert('Check the form', 'Please fix the highlighted fields.');
    inFlight.current = true;
    setSaving(true);
    try {
      const fd = new FormData();
      const fields = {
        pet_name: form.pet_name.trim(),
        species: form.species === 'Other' ? form.otherSpecies.trim() : form.species,
        breed: form.breed.trim(),
        age_years: form.age_years.trim().replace(',', '.'),
        gender: form.gender,
        size: form.size,
        color: form.color.trim(),
        is_vaccinated: form.is_vaccinated ? 'true' : 'false',
        is_neutered: form.is_neutered ? 'true' : 'false',
        health_notes: form.health_notes.trim(),
        description: form.description.trim(),
        location: form.location.trim(),
        contact_phone: form.contact_phone.trim(),
      };
      // When editing, send empty strings too so cleared fields are cleared.
      Object.entries(fields).forEach(([k, v]) => { if (editing || v !== '') fd.append(k, v); });
      photos.forEach((p) => fd.append('images', { uri: p.uri, type: p.mimeType, name: p.fileName }));

      if (editing) {
        if (removed.length) fd.append('remove_images', JSON.stringify(removed));
        await adoptionApi.updateListing(editing.id, fd);
        invalidateAdoptionQueries();
        toast.success(`${possessive(fields.pet_name)} listing is updated.`);
        allowLeave.current = true;
        if (mounted.current) navigation.goBack();
      } else {
        if (petId) fd.append('pet_id', petId);
        const res = await adoptionApi.createListing(fd);
        invalidateAdoptionQueries();
        toast.success(`${fields.pet_name} is now listed for adoption`, { duration: 3500 });
        const newId = res.data?.listing?.id;
        allowLeave.current = true;
        if (mounted.current) {
          if (newId) navigation.replace('AdoptionDetail', { id: newId });
          else navigation.goBack();
        }
      }
    } catch (err) {
      Alert.alert(editing ? 'Could not save' : 'Could not post', errorMessage(err));
    } finally {
      inFlight.current = false;
      if (mounted.current) setSaving(false);
    }
    return undefined;
  };


  return (
    <Screen
      footer={(
        <Button
          title={editing ? 'Save changes' : 'Post for adoption'}
          icon={editing ? 'save-outline' : 'home'}
          size="lg"
          fullWidth
          loading={saving}
          onPress={submit}
        />
      )}
    >
      <ScreenHeader
        title={editing ? `Edit ${possessive(editing.pet_name)} listing` : 'Post a pet for adoption'}
        subtitle="Honest details find the right home"
      />

      {hasPets && (
        <Card index={0} tint="mint">
          <PetPicker
            label="Copy details from one of my pets (optional)"
            value={petId}
            onChange={choosePet}
          />
          {!!petId && (
            <View style={[styles.infoBox, { backgroundColor: theme.surface, borderRadius: radius.md }]}>
              <Ionicons name="sparkles" size={14} color={theme.primary} />
              <Text style={[type.caption, styles.flex1, { color: theme.textSecondary }]}>
                Details copied from your pet. Edit anything below.{petAvatar && !photos.length ? ' Its profile photo is used if you add no photos.' : ''}
              </Text>
            </View>
          )}
        </Card>
      )}

      {/* Photos */}
      <Card index={1}>
        <SectionHead
          icon="camera-outline"
          tone="peach"
          title="Photos"
          subtitle="The first photo is the cover"
          right={<Badge label={`${photoCount}/${MAX_ADOPTION_IMAGES}`} tone={photoCount ? 'mint' : 'peach'} />}
        />
        {photoCount || petAvatar ? (
          <View style={styles.photoGrid}>
            {existing.map((uri, i) => (
              <PhotoTile key={`old-${uri}`} uri={uri} cover={i === 0} onRemove={() => removeExisting(uri)} />
            ))}
            {photos.map((p, i) => (
              <PhotoTile
                key={`new-${p.uri}`}
                uri={p.uri}
                cover={!existing.length && i === 0}
                onRemove={() => setPhotos((ps) => ps.filter((x) => x.uri !== p.uri))}
              />
            ))}
            {!photoCount && !!petAvatar && <PhotoTile uri={petAvatar} ghost />}
          </View>
        ) : (
          <View style={[styles.photoEmpty, { borderColor: theme.pastel.peach.border, backgroundColor: theme.pastel.peach.bg, borderRadius: radius.lg }]}>
            <Ionicons name="images-outline" size={30} color={theme.pastel.peach.fg} />
            <Text style={[type.smallStrong, { color: theme.pastel.peach.fg, textAlign: 'center' }]}>
              Add up to {MAX_ADOPTION_IMAGES} photos. A sunny smile goes a long way 📸
            </Text>
          </View>
        )}
        {remaining > 0 && (
          <View style={styles.row}>
            <Button title="Gallery" icon="images-outline" variant="secondary" size="sm" onPress={() => pickPhotos('gallery')} style={styles.flex1} />
            <Button title="Camera" icon="camera-outline" variant="secondary" size="sm" onPress={() => pickPhotos('camera')} style={styles.flex1} />
          </View>
        )}
      </Card>

      {/* Basics */}
      <Card index={2}>
        <SectionHead icon="paw-outline" tone="mint" title="Basic details" />
        <Input label="Pet name *" placeholder="e.g. Luna" leftIcon="paw-outline" value={form.pet_name} onChangeText={set('pet_name')} autoCapitalize="words" error={errors.pet_name} />

        <FieldLabel style={errors.species ? { color: theme.error } : null}>Species *</FieldLabel>
        <View style={styles.chipWrap}>
          {SPECIES_OPTIONS.map((s) => (
            <Chip key={s.value} {...speciesChip(s)} selected={form.species === s.value} onPress={() => set('species')(s.value)} />
          ))}
        </View>
        {form.species === 'Other' && (
          <Input placeholder="Which animal?" leftIcon="help-circle-outline" value={form.otherSpecies} onChangeText={set('otherSpecies')} autoCapitalize="words" style={{ marginTop: space.md, marginBottom: 0 }} />
        )}
        {!!errors.species && (
          <View style={styles.errorRow}>
            <Ionicons name="alert-circle" size={14} color={theme.error} />
            <Text style={[type.caption, styles.flex1, { color: theme.error }]}>{errors.species}</Text>
          </View>
        )}

        <Input label="Breed" placeholder="e.g. Persian, Mixed" leftIcon="ribbon-outline" value={form.breed} onChangeText={set('breed')} autoCapitalize="words" style={{ marginTop: space.lg }} />
        <Input label="Age (years)" placeholder="e.g. 2 or 0.5" leftIcon="calendar-outline" value={form.age_years} onChangeText={set('age_years')} keyboardType="decimal-pad" error={errors.age_years} hint="Use decimals for babies: 0.5 is six months" />

        <FieldLabel>Gender</FieldLabel>
        <View style={styles.chipWrap}>
          {GENDER_OPTIONS.map((g) => (
            <Chip key={g.value} label={`${g.emoji} ${g.label}`} selected={form.gender === g.value} onPress={() => set('gender')(form.gender === g.value ? '' : g.value)} />
          ))}
        </View>

        <FieldLabel style={{ marginTop: space.lg }}>Size</FieldLabel>
        <View style={styles.chipWrap}>
          {SIZE_OPTIONS.map((s) => (
            <Chip key={s.value} label={s.label} selected={form.size === s.value} onPress={() => set('size')(form.size === s.value ? '' : s.value)} />
          ))}
        </View>

        <Input label="Color" placeholder="e.g. White with grey patches" leftIcon="color-palette-outline" value={form.color} onChangeText={set('color')} style={{ marginTop: space.lg, marginBottom: 0 }} />
      </Card>

      {/* Health */}
      <Card index={3}>
        <SectionHead icon="medkit-outline" tone="sky" title="Health" subtitle="Honest details build trust" />
        <View style={{ gap: space.sm }}>
          <ToggleRow icon="shield-checkmark-outline" label="Vaccinated" value={form.is_vaccinated} onChange={set('is_vaccinated')} />
          <ToggleRow icon="cut-outline" label="Neutered / spayed" value={form.is_neutered} onChange={set('is_neutered')} />
        </View>
        <Input
          label="Health notes"
          placeholder="Conditions, medication, recent vet visits…"
          value={form.health_notes}
          onChangeText={set('health_notes')}
          multiline
          numberOfLines={3}
          autoCapitalize="sentences"
          style={{ marginTop: space.lg, marginBottom: 0 }}
        />
      </Card>

      {/* About & contact */}
      <Card index={4}>
        <SectionHead icon="book-outline" tone="butter" title="About & contact" />
        <Input
          label="Description"
          placeholder="Personality, habits, why they need a new home…"
          value={form.description}
          onChangeText={set('description')}
          multiline
          numberOfLines={4}
          autoCapitalize="sentences"
        />
        <Input label="Location" placeholder="City / area" leftIcon="location-outline" value={form.location} onChangeText={set('location')} autoCapitalize="words" />
        <Input
          label="Contact phone"
          placeholder="Only the adopter sees this"
          leftIcon="call-outline"
          value={form.contact_phone}
          onChangeText={set('contact_phone')}
          keyboardType="phone-pad"
          error={errors.contact_phone}
          style={{ marginBottom: 0 }}
        />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 },
  bubble: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  fieldLabel: { marginBottom: 8, marginLeft: 2 },
  infoBox: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, padding: 10, marginTop: 10 },
  errorRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 6 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  row: { flexDirection: 'row', gap: 10, marginTop: 4 },
  photoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginBottom: 12, paddingTop: 6 },
  photoWrap: { width: 92, height: 92 },
  photo: { width: 92, height: 92 },
  coverBadge: { position: 'absolute', left: 6, bottom: 6 },
  removeBtn: { position: 'absolute', top: -8, right: -8 },
  photoEmpty: { alignItems: 'center', justifyContent: 'center', gap: 8, padding: 20, borderWidth: 1.5, borderStyle: 'dashed', marginBottom: 12 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6, paddingHorizontal: 12, minHeight: 52 },
});
