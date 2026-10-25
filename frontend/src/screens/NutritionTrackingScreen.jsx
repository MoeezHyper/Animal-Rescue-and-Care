import React, { useState, useEffect, useCallback, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, TextInput, TouchableOpacity, Alert, ActivityIndicator, Animated } from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { nutritionApi, petApi } from '../api/index';
import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { useFocusEffect } from '@react-navigation/native';
import {
  getCachedLogs,
  setCachedLogs,
  invalidateCache,
} from '../utils/nutritionCache';
import { getCachedPets, setCachedPets } from '../utils/petHealthCache';

const BREEDS = [
  { id: 'cat_bengal', name: 'Bengal Cat', type: 'cat', avgWeight: 5.0, factor: 1.4 },
  { id: 'cat_burmese', name: 'Burmese Cat', type: 'cat', avgWeight: 4.5, factor: 1.2 },
  { id: 'cat_dragon_li', name: 'Dragon Li Cat', type: 'cat', avgWeight: 4.5, factor: 1.2 },
  { id: 'cat_khao_manee', name: 'Khao Manee Cat', type: 'cat', avgWeight: 4.0, factor: 1.2 },
  { id: 'cat_persian', name: 'Persian Cat', type: 'cat', avgWeight: 4.5, factor: 1.0 },
  { id: 'cat_russian_blue', name: 'Russian Blue Cat', type: 'cat', avgWeight: 4.5, factor: 1.2 },
  { id: 'cat_scottish_fold', name: 'Scottish Fold Cat', type: 'cat', avgWeight: 4.0, factor: 1.2 },
  { id: 'cat_siamese', name: 'Siamese Cat', type: 'cat', avgWeight: 4.0, factor: 1.4 },
  { id: 'cat_singapura', name: 'Singapura Cat', type: 'cat', avgWeight: 3.0, factor: 1.2 },
  { id: 'korat-cat', name: 'Korat Cat', type: 'cat', avgWeight: 4.0, factor: 1.2 },
  { id: 'dog_beagle', name: 'Beagle', type: 'dog', avgWeight: 11.0, factor: 1.6 },
  { id: 'dog_chihuahua', name: 'Chihuahua', type: 'dog', avgWeight: 2.5, factor: 1.8 },
  { id: 'dog_german_shepherd', name: 'German Shepherd', type: 'dog', avgWeight: 35.0, factor: 1.6 },
  { id: 'dog_labrador_retriever', name: 'Labrador Retriever', type: 'dog', avgWeight: 32.0, factor: 1.4 },
  { id: 'dog_phu_quoc_ridgeback', name: 'Phu Quoc Ridgeback', type: 'dog', avgWeight: 18.0, factor: 1.8 },
  { id: 'dog_pomeranian', name: 'Pomeranian', type: 'dog', avgWeight: 2.5, factor: 1.6 },
  { id: 'dog_pug', name: 'Pug', type: 'dog', avgWeight: 8.0, factor: 1.4 },
  { id: 'dog_rottweiler', name: 'Rottweiler', type: 'dog', avgWeight: 45.0, factor: 1.6 },
  { id: 'dog_sheltie', name: 'Shetland Sheepdog', type: 'dog', avgWeight: 9.0, factor: 1.8 },
  { id: 'dog_shiba', name: 'Shiba Inu', type: 'dog', avgWeight: 10.0, factor: 1.6 },
  { id: 'dog_shih_tzu', name: 'Shih Tzu', type: 'dog', avgWeight: 6.0, factor: 1.6 },
  { id: 'dog_thai_bangkaew', name: 'Thai Bangkaew', type: 'dog', avgWeight: 18.0, factor: 1.8 },
  { id: 'siberian-husky', name: 'Siberian Husky', type: 'dog', avgWeight: 22.0, factor: 2.0 },
];

const ACTIVITY_LEVELS = [
  { key: 'sedentary', label: 'Sedentary (Low)', multiplier: 0.8 },
  { key: 'normal', label: 'Normal Activity', multiplier: 1.0 },
  { key: 'active', label: 'Active', multiplier: 1.2 },
  { key: 'highly_active', label: 'Highly Active', multiplier: 1.4 },
];

const findMatchingBreed = (breedName, species) => {
  if (!breedName || !species) return null;
  const cleanInput = breedName.toLowerCase().replace(/\s*(cat|dog)\s*/g, '').trim();
  return BREEDS.find(b => {
    const cleanBreed = b.name.toLowerCase().replace(/\s*(cat|dog)\s*/g, '').trim();
    return cleanBreed === cleanInput && b.type === species.toLowerCase();
  });
};

// Per-100 g values: kcal + macros in grams (kept in sync with the backend FOOD_DB where they overlap).
const CAT_FOODS = [
  { name: '🐟 Tuna in Water', caloriesPer100g: 116, protein: 26, fat: 0.8, carbs: 0 },
  { name: '🍗 Cooked Chicken Breast', caloriesPer100g: 165, protein: 31, fat: 3.6, carbs: 0 },
  { name: '🟫 Dry Cat Kibble', caloriesPer100g: 380, protein: 32, fat: 14, carbs: 35 },
  { name: '🥫 Wet Cat Food', caloriesPer100g: 90, protein: 10, fat: 5, carbs: 3 },
  { name: '🐟 Salmon Treat', caloriesPer100g: 208, protein: 20, fat: 13, carbs: 0 },
  { name: '⚙️ Custom Food...', caloriesPer100g: 0 }
];

const DOG_FOODS = [
  { name: '🥩 Cooked Beef', caloriesPer100g: 250, protein: 26, fat: 15, carbs: 0 },
  { name: '🍗 Cooked Chicken Breast', caloriesPer100g: 165, protein: 31, fat: 3.6, carbs: 0 },
  { name: '🟫 Dry Dog Kibble', caloriesPer100g: 350, protein: 25, fat: 12, carbs: 40 },
  { name: '🥫 Wet Dog Food', caloriesPer100g: 85, protein: 8, fat: 5, carbs: 4 },
  { name: '🍠 Sweet Potato Mash', caloriesPer100g: 86, protein: 1.6, fat: 0.1, carbs: 20 },
  { name: '⚙️ Custom Food...', caloriesPer100g: 0 }
];

const GENERIC_FOODS = [
  { name: '🟫 Dry Kibble', caloriesPer100g: 360, protein: 28, fat: 13, carbs: 38 },
  { name: '🥫 Wet Canned Food', caloriesPer100g: 88, protein: 9, fat: 5, carbs: 3.5 },
  { name: '🍗 Cooked Chicken', caloriesPer100g: 165, protein: 31, fat: 3.6, carbs: 0 },
  { name: '🥩 Cooked Meat', caloriesPer100g: 240, protein: 26, fat: 15, carbs: 0 },
  { name: '⚙️ Custom Food...', caloriesPer100g: 0 }
];

const EMOJI_RE = /[-]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|[‑-⛿]|\uD83E[\uDD10-\uDDFF]|️/g;
const stripEmoji = (name) => (name || '').replace(EMOJI_RE, '').trim();

// Client-only virtual pet — its id must never be sent to the backend.
const GENERIC_PET_ID = 'generic';
const makeGenericPet = () => ({ id: GENERIC_PET_ID, name: 'Generic Tracker', species: 'Other' });

/** YYYY-MM-DD in the device's local timezone (toISOString() would give the UTC date). */
const toLocalDateStr = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Lenient number parse: accepts "1,5", trims spaces; NaN for empty/garbage. */
const parseNum = (v) => {
  if (v === null || v === undefined) return NaN;
  const n = parseFloat(String(v).replace(',', '.').trim());
  return Number.isFinite(n) ? n : NaN;
};

const round1 = (n) => Math.round(n * 10) / 10;

/** Positive weight from the pet profile, or null when missing/invalid. */
const getProfileWeight = (pet) => {
  const w = parseNum(pet?.weight_kg);
  return w > 0 && w < 200 ? w : null;
};

/**
 * Life-stage adjustment of the maintenance factor (WSAVA / NRC guidelines):
 *   Dog: puppy < 4 months → 3.0, puppy 4–12 months → 2.0, senior (8+ y) → at most 1.4
 *   Cat: kitten < 1 year → 2.5
 * Adults keep their breed factor.
 */
const getLifeStage = (species, ageYears) => {
  const age = parseNum(ageYears);
  const s = (species || '').toLowerCase();
  if (!Number.isFinite(age) || age < 0) return { label: 'Adult (age not set)', apply: (f) => f };
  if (s === 'dog') {
    if (age < 1 / 3) return { label: 'Puppy (< 4 months)', apply: () => 3.0 };
    if (age < 1) return { label: 'Puppy (4–12 months)', apply: () => 2.0 };
    if (age >= 8) return { label: 'Senior (8+ years)', apply: (f) => Math.min(f, 1.4) };
  } else if (s === 'cat') {
    if (age < 1) return { label: 'Kitten (< 1 year)', apply: () => 2.5 };
  }
  return { label: 'Adult', apply: (f) => f };
};

/** Daily energy requirement in kcal/day: RER = 70 × kg^0.75, MER = RER × factor. */
const calcDailyTarget = (weightKg, factor) => {
  if (!(weightKg > 0) || !(factor > 0)) return 0;
  return Math.round(70 * Math.pow(weightKg, 0.75) * factor);
};

/** Sum calories per log_date. Skips null/invalid calories instead of producing NaN. */
const groupCaloriesByDate = (logs) =>
  logs.reduce((acc, l) => {
    const cal = parseNum(l.calories);
    if (l.log_date && Number.isFinite(cal)) acc[l.log_date] = (acc[l.log_date] || 0) + cal;
    return acc;
  }, {});

export default function NutritionTrackingScreen({ navigation }) {
  const { theme } = useTheme();
  const [petId, setPetId] = useState('');
  const [userPets, setUserPets] = useState([]);
  const [selectedPet, setSelectedPet] = useState(null);

  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [form, setForm] = useState({ food_item: '', quantity_grams: '', calories: '', notes: '' });
  const [selectedPopularFood, setSelectedPopularFood] = useState(null);
  const [dropdownExpanded, setDropdownExpanded] = useState(false);
  const [draftFoods, setDraftFoods] = useState([]);

  // Calorie targets states
  const [dailyCalorieTarget, setDailyCalorieTarget] = useState(2000);
  const [selectedBreed, setSelectedBreed] = useState(null);
  // How the target was derived — shown on the plan detail screen
  const [planInfo, setPlanInfo] = useState(null);
  const [genericSpecies, setGenericSpecies] = useState(null);
  const [genericBreedDropdownExpanded, setGenericBreedDropdownExpanded] = useState(false);
  const [petLoadingId, setPetLoadingId] = useState(null);

  // Id of the pet whose data should be on screen — lets late responses for a
  // previously selected pet be ignored. Also guards setState after unmount.
  const activePetRef = useRef(null);
  const mountedRef = useRef(true);
  const submittingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    initGenericPet();
    return () => { mountedRef.current = false; };
  }, []);

  const selectedPetRef = useRef(null);
  selectedPetRef.current = selectedPet;

  // Load logs whenever a different profile is selected
  useEffect(() => {
    if (selectedPet?.id && selectedPet.id !== GENERIC_PET_ID) {
      loadPetData(selectedPet.id);
    }
  }, [selectedPet?.id]);

  // On re-focus: re-fetch pet list so breed/weight updates (AI scans, profile
  // edits) appear immediately, and reload logs (they may have been deleted on
  // the history screen — that invalidates the cache, so this refetches).
  useFocusEffect(
    useCallback(() => {
      const current = selectedPetRef.current;
      // Skip the very first mount — initGenericPet already handles that
      if (!current) return;
      (async () => {
        try {
          const res = await petApi.getAll();
          if (!mountedRef.current) return;
          const petsList = (res.data.pets || []).filter(p => p.name !== 'Generic Tracker');
          setUserPets([makeGenericPet(), ...petsList]);
          await setCachedPets(petsList);

          // If a pet is currently selected, refresh its data from the new list
          if (current.id !== GENERIC_PET_ID) {
            const updated = petsList.find(p => p.id === current.id);
            if (!updated) {
              // Pet was deleted elsewhere — fall back to the generic tracker
              selectPet(makeGenericPet());
              return;
            }
            if (JSON.stringify(updated) !== JSON.stringify(current)) {
              setSelectedPet(updated);
            }
          }
        } catch (e) {
          // Non-fatal — keep existing data
        }
        if (current.id !== GENERIC_PET_ID && mountedRef.current) loadPetData(current.id);
      })();
    }, [])
  );

  // Reset the meal draft only when switching to a different profile
  useEffect(() => {
    setSelectedPopularFood(null);
    setDropdownExpanded(false);
    setDraftFoods([]);
    setForm({ food_item: '', quantity_grams: '', calories: '', notes: '' });
    setGenericSpecies(null);
    setGenericBreedDropdownExpanded(false);
    if (selectedPet && selectedPet.id === GENERIC_PET_ID) {
      setSelectedBreed(null);
      setPlanInfo(null);
      setDailyCalorieTarget(2000);
    }
  }, [selectedPet?.id]);

  // Derive the calorie plan from the pet profile (species, breed, weight, age)
  useEffect(() => {
    if (!selectedPet) return;
    if (selectedPet.id === GENERIC_PET_ID) return;
    const species = (selectedPet.species || '').toLowerCase();
    const isCat = species === 'cat';
    const isDog = species === 'dog';

    if (isCat || isDog) {
      const breed = findMatchingBreed(selectedPet.breed, species) || (isCat
        ? { id: 'generic_cat', name: 'Cat (Generic)', type: 'cat', avgWeight: 4.5, factor: 1.2 }
        : { id: 'generic_dog', name: 'Dog (Generic)', type: 'dog', avgWeight: 15.0, factor: 1.6 });
      const profileWeight = getProfileWeight(selectedPet);
      const weightUsed = profileWeight || breed.avgWeight;
      const lifeStage = getLifeStage(species, selectedPet.age_years);
      const effectiveFactor = lifeStage.apply(breed.factor);

      setSelectedBreed(breed);
      setPlanInfo({
        weightUsed,
        weightSource: profileWeight ? 'profile' : 'breed',
        breedFactor: breed.factor,
        factor: effectiveFactor,
        lifeStage: lifeStage.label,
        ageYears: Number.isFinite(parseNum(selectedPet.age_years)) ? parseNum(selectedPet.age_years) : null,
      });
      setDailyCalorieTarget(calcDailyTarget(weightUsed, effectiveFactor));
    } else {
      setSelectedBreed(null);
      setPlanInfo(null);
      setDailyCalorieTarget(2000);
    }
  }, [selectedPet]);

  const selectPet = (pet) => {
    activePetRef.current = pet.id;
    setSelectedPet(pet);
    setPetId(pet.id);
    setLogs([]);
    setLoadError(null);
  };

  const initGenericPet = async () => {
    // ── 1. Try cache first ────────────────────────────────────────────
    try {
      const cachedPets = await getCachedPets();
      if (cachedPets !== null) {
        if (!mountedRef.current) return;
        const realPets = cachedPets.filter(p => p.name !== 'Generic Tracker');
        const virtualGenericPet = makeGenericPet();
        setUserPets([virtualGenericPet, ...realPets]);
        selectPet(virtualGenericPet);
        return;
      }
    } catch (err) {
      console.log('Error checking pet cache:', err);
    }

    // ── 2. Cache miss — fetch from backend ────────────────────────────
    setLoading(true);
    let realPets = [];
    try {
      const res = await petApi.getAll();
      const petsList = res.data.pets || [];

      // Never delete pets from here — a real pet could share this name.
      realPets = petsList.filter(p => p.name !== 'Generic Tracker');
      try {
        await setCachedPets(realPets);
      } catch (cacheErr) {
        console.log('Error caching pets list:', cacheErr);
      }
    } catch (err) {
      console.log('Error initializing generic pet:', err);
    } finally {
      if (mountedRef.current) {
        // Define a completely virtual (client-side only) generic pet profile.
        // Even if the pets request failed, the calculator stays usable.
        const virtualGenericPet = makeGenericPet();
        setUserPets([virtualGenericPet, ...realPets]);
        selectPet(virtualGenericPet);
        setLoading(false);
      }
    }
  };

  const loadPetData = async (targetId, { forceRefresh = false } = {}) => {
    const activeId = targetId || petId;
    if (!activeId) return;

    // The virtual generic pet has no server-side data — never hit the API for it
    if (activeId === GENERIC_PET_ID) {
      setLogs([]);
      return;
    }

    // ── 1. Try AsyncStorage cache first (skip on forced refresh) ──────────
    if (!forceRefresh) {
      const cachedLogs = await getCachedLogs(activeId);
      if (cachedLogs !== null) {
        if (mountedRef.current && activePetRef.current === activeId) {
          setLogs(cachedLogs);
          setLoadError(null);
        }
        return;
      }
    }

    // ── 2. Cache miss / stale — fetch from backend ────────────────────────
    setPetLoadingId(activeId);
    try {
      const logsRes = await nutritionApi.getLogs(activeId);
      const freshLogs = logsRes.data.logs || [];

      // Persist to AsyncStorage for subsequent fast loads
      setCachedLogs(activeId, freshLogs);

      if (mountedRef.current && activePetRef.current === activeId) {
        setLogs(freshLogs);
        setLoadError(null);
      }
    } catch (e) {
      console.log('Error loading pet data:', e);
      if (mountedRef.current && activePetRef.current === activeId) {
        setLoadError(e.response?.data?.message || 'Could not load nutrition history. Check your connection and try again.');
      }
    } finally {
      if (mountedRef.current) {
        setPetLoadingId(current => (current === activeId ? null : current));
      }
    }
  };

  const getActiveFoodList = () => {
    if (!selectedPet) return GENERIC_FOODS;
    if (selectedPet.id === GENERIC_PET_ID) {
      if (genericSpecies === 'cat') return CAT_FOODS;
      if (genericSpecies === 'dog') return DOG_FOODS;
      return GENERIC_FOODS;
    }
    const species = (selectedPet.species || '').toLowerCase();
    if (species === 'cat') return CAT_FOODS;
    if (species === 'dog') return DOG_FOODS;
    return GENERIC_FOODS;
  };

  const isCustomFood = (food) => !!food && !(food.caloriesPer100g > 0);

  const getCalculatedFoodCalories = () => {
    const qty = parseNum(form.quantity_grams);
    if (isNaN(qty) || qty <= 0) return 0;
    if (selectedPopularFood && selectedPopularFood.caloriesPer100g > 0) {
      return Math.round((qty * selectedPopularFood.caloriesPer100g) / 100);
    }
    const manualCal = parseNum(form.calories);
    return isNaN(manualCal) || manualCal < 0 ? 0 : Math.round(manualCal);
  };

  /** Macros (g) for the current form entry — only known for database foods. */
  const getCalculatedMacros = () => {
    const qty = parseNum(form.quantity_grams);
    const food = selectedPopularFood;
    if (!food || isCustomFood(food) || isNaN(qty) || qty <= 0) return null;
    return {
      protein_g: round1((qty * (food.protein || 0)) / 100),
      fat_g: round1((qty * (food.fat || 0)) / 100),
      carbs_g: round1((qty * (food.carbs || 0)) / 100),
    };
  };

  /** The form entry as a loggable item, or null when incomplete. */
  const getFormItem = () => {
    const calories = getCalculatedFoodCalories();
    const foodItemName = stripEmoji(form.food_item || (selectedPopularFood && !isCustomFood(selectedPopularFood) ? selectedPopularFood.name : ''));
    const quantityGrams = parseNum(form.quantity_grams);
    if (!foodItemName || isNaN(quantityGrams) || quantityGrams <= 0 || calories <= 0) return null;
    return {
      food_item: foodItemName,
      quantity_grams: round1(quantityGrams),
      calories,
      ...(getCalculatedMacros() || {}),
    };
  };

  const getTodayConsumedCalories = () => {
    const todayStr = toLocalDateStr();
    return logs
      .filter(l => l.log_date === todayStr)
      .reduce((sum, l) => sum + (parseNum(l.calories) || 0), 0);
  };

  const getIntakeFeedback = () => {
    const current = getTodayConsumedCalories();
    const draftCal = draftFoods.reduce((sum, item) => sum + (parseNum(item.calories) || 0), 0);
    const incoming = draftCal + getCalculatedFoodCalories();
    const projected = Math.round(current + incoming);
    const target = dailyCalorieTarget;

    if (projected === 0 || !(target > 0)) return null;

    const diff = target - projected;

    if (projected < target * 0.9) {
      return {
        status: 'under',
        text: `Below Target: ${projected} of ${target} kcal today. Your pet needs about ${Math.round(diff)} more kcal.`,
        color: '#b45309',
        bg: '#fef3c7',
        emoji: '⚠️'
      };
    } else if (projected > target * 1.1) {
      return {
        status: 'over',
        text: `Over Limit: Intake exceeds the daily recommended target by ${Math.round(-diff)} kcal. Consider reducing the portion.`,
        color: '#b91c1c',
        bg: '#fee2e2',
        emoji: '🚨'
      };
    } else {
      return {
        status: 'good',
        text: `Optimal Intake: The projected total (${projected} kcal) is within 10% of the daily target of ${target} kcal.`,
        color: '#15803d',
        bg: '#d1fae5',
        emoji: ''
      };
    }
  };

  const addFoodToMeal = () => {
    const quantityGrams = parseNum(form.quantity_grams);
    const foodItemName = stripEmoji(form.food_item);

    if (!foodItemName) return Alert.alert('Missing Info', 'Food item name required.');
    if (isNaN(quantityGrams) || quantityGrams <= 0) return Alert.alert('Missing Info', 'Quantity in grams is required.');
    if (getCalculatedFoodCalories() <= 0) return Alert.alert('Missing Info', 'Calories must be greater than 0.');

    const item = getFormItem();
    if (!item) return;
    setDraftFoods(prev => [...prev, { id: `${Date.now()}_${prev.length}`, ...item }]);
    setForm({ food_item: '', quantity_grams: '', calories: '', notes: '' });
    setSelectedPopularFood(null);
  };

  const removeDraftFood = (id) => {
    setDraftFoods(prev => prev.filter(item => item.id !== id));
  };

  const addLog = async () => {
    if (submittingRef.current) return; // double-tap guard
    if (!petId) return Alert.alert('Missing Info', 'Profile is required.');

    if (petId === GENERIC_PET_ID) {
      return Alert.alert(
        'Profile Required',
        'To log food and track daily intake history, please select a registered pet profile or add a new pet in the Pets section!'
      );
    }

    const targetPetId = petId;
    // Local calendar date — UTC would file late-night meals under the wrong day
    const todayStr = toLocalDateStr();
    const itemsToLog = [...draftFoods];
    const formItem = getFormItem();
    if (formItem) itemsToLog.push({ id: `${Date.now()}_form`, ...formItem });

    if (itemsToLog.length === 0) {
      return Alert.alert('Missing Info', 'Please select a food type and enter portion size, or add items to your meal first.');
    }

    submittingRef.current = true;
    setSubmitting(true);
    let loggedCount = 0;
    try {
      for (const item of itemsToLog) {
        await nutritionApi.addLog({
          pet_id: targetPetId,
          log_date: todayStr,
          food_item: item.food_item,
          quantity_grams: item.quantity_grams,
          calories: item.calories,
          protein_g: item.protein_g,
          fat_g: item.fat_g,
          carbs_g: item.carbs_g,
          notes: '',
        });
        loggedCount += 1;
      }
      if (mountedRef.current) {
        Alert.alert('Meal Logged!', itemsToLog.length > 1
          ? `Successfully logged ${itemsToLog.length} food items.`
          : `Food intake recorded successfully!`);
        setForm({ food_item: '', quantity_grams: '', calories: '', notes: '' });
        setSelectedPopularFood(null);
        setDraftFoods([]);
      }
    } catch (err) {
      if (mountedRef.current) {
        // Keep only the items that were NOT saved so a retry doesn't duplicate entries
        const remaining = itemsToLog.slice(loggedCount);
        setDraftFoods(remaining);
        setForm({ food_item: '', quantity_grams: '', calories: '', notes: '' });
        setSelectedPopularFood(null);
        const msg = err.response?.data?.message || err.message;
        Alert.alert(
          'Error',
          loggedCount > 0
            ? `${loggedCount} of ${itemsToLog.length} items were logged. The remaining ${remaining.length} are still in your meal list. (${msg})`
            : msg
        );
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setSubmitting(false);
      if (loggedCount > 0) {
        // Invalidate AsyncStorage cache so the reload always fetches fresh data
        await invalidateCache(targetPetId);
        await loadPetData(targetPetId, { forceRefresh: true });
      }
    }
  };

  // ── Week-anchored analytics ─────────────────────────────────────────────
  // Week 1 starts from the pet's very first log date.
  // Week 2 = Day 8-14, Week 3 = Day 15-21, etc.
  // We always display the CURRENT week the pet is in.
  // Daily totals are derived from the full log list using local calendar
  // dates, so the chart always agrees with the logs shown below it.
  const dailyTotals = groupCaloriesByDate(logs);

  const getFirstLogDate = () => {
    const dates = logs.map(l => l.log_date).filter(Boolean);
    if (dates.length === 0) return null;
    dates.sort(); // ascending — earliest first
    return dates[0];
  };

  const buildFullDateRange = () => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const firstLog = getFirstLogDate();
    if (!firstLog) return [];

    // Parse first log date as local midnight
    const [fy, fm, fd] = firstLog.split('-').map(Number);
    const firstLogDate = new Date(fy, fm - 1, fd);
    firstLogDate.setHours(0, 0, 0, 0);

    // Days elapsed since first log (0-indexed). Math.round absorbs DST hour shifts;
    // clamp at 0 in case a log is dated in the future (e.g. timezone change).
    const daysSinceFirst = Math.max(0, Math.round((today - firstLogDate) / (1000 * 60 * 60 * 24)));

    // Current week index (0-based) and its start date
    const currentWeekIndex = Math.floor(daysSinceFirst / 7);
    const weekStartDate = new Date(firstLogDate);
    weekStartDate.setDate(firstLogDate.getDate() + currentWeekIndex * 7);

    const range = [];
    for (let i = 0; i < 7; i++) {
      const cursor = new Date(weekStartDate);
      cursor.setDate(weekStartDate.getDate() + i);
      const key = toLocalDateStr(cursor);
      const cal = dailyTotals[key];
      const hasData = cal != null;
      const isFuture = cursor.getTime() > today.getTime();
      const isToday = cursor.getTime() === today.getTime();

      range.push({
        date: key,
        cal: hasData ? cal : null,
        dayNum: i + 1, // Day 1 – 7 within this week
        globalDay: currentWeekIndex * 7 + i + 1, // overall day count since first log
        missed: !isFuture && !isToday && !hasData, // only strictly past days can be missed
        upcoming: isFuture,
        isToday,
      });
    }
    return range;
  };

  const fullDateRange = buildFullDateRange();
  const weekNumber = fullDateRange.length > 0
    ? Math.floor((fullDateRange[0].globalDay - 1) / 7) + 1
    : 1;

  // Elapsed days = past days + today (not future/upcoming)
  const elapsedDays = fullDateRange.filter(d => !d.upcoming).length;
  const total7DayConsumed = fullDateRange.reduce((sum, d) => sum + (d.cal || 0), 0);
  // Target only counts elapsed days — future days aren't penalised
  const target7Day = dailyCalorieTarget * elapsedDays;
  // Uncapped percentage drives the colour; the bar width is capped at 100%
  const rawPercent7Day = target7Day > 0 ? (total7DayConsumed / target7Day) * 100 : 0;
  const progressPercent7Day = Math.min(rawPercent7Day, 100);
  const daysTracked = fullDateRange.filter(d => d.cal != null).length;
  const missedDays = fullDateRange.filter(d => d.missed).length;
  const upcomingDays = fullDateRange.filter(d => d.upcoming).length;

  const get7DayInsight = () => {
    if (elapsedDays === 0 || !(dailyCalorieTarget > 0)) return null;

    // Only days with actual entries (today without meals is neither missed nor logged)
    const loggedDays = fullDateRange.filter(d => !d.upcoming && d.cal != null);
    const overDays   = loggedDays.filter(d => (d.cal / dailyCalorieTarget) > 1.10);
    const underDays  = loggedDays.filter(d => (d.cal / dailyCalorieTarget) < 0.90);
    const worstDay   = loggedDays.reduce((max, d) => (!max || d.cal > max.cal ? d : max), null);

    const trackedNote = `${loggedDays.length} of ${elapsedDays} day${elapsedDays > 1 ? 's' : ''} tracked`;
    const missedNote  = missedDays > 0 ? `, ${missedDays} missed` : '';
    const upcomingNote = upcomingDays > 0 ? `, ${upcomingDays} upcoming` : '';
    const weekSummary = `Week ${weekNumber}: ${total7DayConsumed.toFixed(0)} / ${target7Day} kcal (${trackedNote}${missedNote}${upcomingNote}).`;

    // Priority 1: any day over 110%
    if (overDays.length > 0) {
      const worstExcess = Math.round(worstDay.cal - dailyCalorieTarget);
      return {
        status: 'over',
        emoji: '↑',
        heading: `Week ${weekNumber} · Daily Limit Exceeded`,
        text: `${worstDay.cal.toFixed(0)} kcal on ${worstDay.date} — ${worstExcess} kcal over the ${dailyCalorieTarget} kcal/day limit. ${weekSummary}`,
        color: '#b91c1c',
        bg: '#fee2e2',
        border: '#fca5a5',
      };
    }

    // Priority 2: all logged days under target
    if (loggedDays.length > 0 && underDays.length === loggedDays.length) {
      const deficit = Math.round(dailyCalorieTarget - (total7DayConsumed / loggedDays.length));
      return {
        status: 'under',
        emoji: '↓',
        heading: `Week ${weekNumber} · Consistently Below Target`,
        text: `Every logged day was under the ${dailyCalorieTarget} kcal/day goal — avg ${deficit} kcal/day short. ${weekSummary}`,
        color: '#b45309',
        bg: '#fef3c7',
        border: '#fde68a',
      };
    }

    // Priority 3: nothing logged yet this week
    if (loggedDays.length === 0) {
      return {
        status: 'under',
        emoji: '↓',
        heading: `Week ${weekNumber} · No Intake Logged Yet`,
        text: `No meals have been logged this week yet. Start tracking daily to build your pet's nutrition history.`,
        color: '#b45309',
        bg: '#fef3c7',
        border: '#fde68a',
      };
    }

    // Priority 4: on track
    const avgLogged = total7DayConsumed / loggedDays.length;
    return {
      status: 'ok',
      emoji: '✓',
      heading: `Week ${weekNumber} · On Track`,
      text: `Avg ${avgLogged.toFixed(0)} kcal/day across logged days — within the ${dailyCalorieTarget} kcal/day target. ${weekSummary}`,
      color: '#15803d',
      bg: '#d1fae5',
      border: '#86efac',
    };
  };


  const insight7Day = get7DayInsight();


  if (!selectedPet) {
    return (
      <View style={[styles.loadingContainer, { backgroundColor: theme.background }]}>
        <ActivityIndicator size="large" color={theme.primary} />
        <Text style={[styles.loadingText, { color: theme.textSecondary }]}>
          Loading tracker...
        </Text>
      </View>
    );
  }

  return (
    <ScrollView 
      style={{ flex: 1, backgroundColor: theme.background }} 
      contentContainerStyle={styles.container}
      keyboardShouldPersistTaps="handled"
    >
      <TouchableOpacity onPress={() => navigation.goBack()}><Text style={[styles.back, { color: theme.primary }]}>← Back</Text></TouchableOpacity>
      <Text style={[styles.title, { color: theme.text }]}>🥗 Nutrition Tracking</Text>

      {/* Pet Selector Chips */}
      <Text style={[styles.fieldLabel, { color: theme.text, marginTop: 0, marginBottom: 8 }]}>Select Profile</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.petChipScroll}>
        {userPets.map(p => {
          const isSelected = selectedPet?.id === p.id;
          return (
            <TouchableOpacity
              key={p.id}
              onPress={() => {
                if (petLoadingId || submitting || p.id === selectedPet?.id) return;
                selectPet(p);
              }}
              style={[
                styles.petSelectChip,
                {
                  backgroundColor: isSelected ? theme.primary : theme.card,
                  borderColor: isSelected ? theme.primary : theme.border,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                }
              ]}
            >
              <Text style={[styles.petChipText, { color: isSelected ? '#fff' : theme.text, fontWeight: isSelected ? '700' : '500' }]}>
                {p.name === 'Generic Tracker' ? 'Generic Tracker' : `${p.species?.toLowerCase() === 'cat' ? '🐱' : p.species?.toLowerCase() === 'dog' ? '🐶' : '🐾'} ${p.name}`}
              </Text>
              {petLoadingId === p.id && (
                <ActivityIndicator size="small" color={isSelected ? '#fff' : theme.primary} />
              )}
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {/* Dynamic Content Area */}
      {selectedPet?.id !== GENERIC_PET_ID && petLoadingId === selectedPet?.id ? (
        <Card style={{ marginVertical: 20, padding: 40, alignItems: 'center', justifyContent: 'center', borderColor: theme.border, borderWidth: 1 }}>
          <ActivityIndicator size="large" color={theme.primary} style={{ marginBottom: 12 }} />
          <Text style={{ fontSize: 13, color: theme.textSecondary, fontWeight: '600' }}>
            Loading pet nutrition details...
          </Text>
        </Card>
      ) : (
        <>
          {/* Load error — keeps the rest of the screen usable */}
          {loadError && selectedPet?.id !== GENERIC_PET_ID && (
            <Card style={{ marginBottom: 16, borderColor: '#fca5a5', borderWidth: 1, backgroundColor: '#fee2e2' }}>
              <Text style={{ color: '#b91c1c', fontSize: 13, fontWeight: '600', marginBottom: 8 }}>{loadError}</Text>
              <Button
                title="Retry"
                variant="secondary"
                onPress={() => loadPetData(selectedPet.id, { forceRefresh: true })}
              />
            </Card>
          )}

          {/* Calorie Summary Card — shows whenever the pet has tracking history */}
          {fullDateRange.length > 0 && (
            <>
              <Text style={[styles.sectionTitle, { color: theme.text, marginTop: 8 }]}>Week {weekNumber} · Calorie Report</Text>
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() =>
                  navigation.navigate('NutritionWeeklyDetail', {
                    fullDateRange,
                    dailyCalorieTarget,
                    total7DayConsumed,
                    target7Day,
                    progressPercent7Day,
                    rawPercent7Day,
                    insight7Day,
                    petName: selectedPet?.name || '',
                    daysTracked,
                    missedDays,
                    weekNumber,
                  })
                }
              >
              <Card style={[styles.summaryCard, { borderColor: theme.primary }]}>
                {/* Cumulative label row + Details hint — same vertical level */}
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <Text style={[styles.cumulativeLabel, { color: theme.textSecondary }]}>WEEK {weekNumber} INTAKE</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <Text style={{ fontSize: 10, color: theme.textSecondary, fontWeight: '600' }}>Details</Text>
                    <Text style={{ fontSize: 12, color: theme.primary, fontWeight: '700', marginLeft: 3 }}>›</Text>
                  </View>
                </View>

                {/* Big value + percentage */}
                <View style={[styles.cumulativeHeader, { marginBottom: 10 }]}>
                  <Text style={[styles.cumulativeVal, { color: theme.primary }]}>
                    {total7DayConsumed.toFixed(0)}{' '}
                    <Text style={{ fontSize: 13, color: theme.textSecondary, fontWeight: '500' }}>
                      / {target7Day} kcal
                    </Text>
                  </Text>
                  <Text style={[styles.cumulativePercent, { color: theme.text, fontWeight: '800' }]}>
                    {Math.round(rawPercent7Day)}%
                  </Text>
                </View>

                {/* Progress bar */}
                <View style={[styles.cumulativeTrack, { backgroundColor: theme.border, marginBottom: 14 }]}>
                  <View
                    style={[styles.cumulativeFill, {
                      width: `${progressPercent7Day}%`,
                      backgroundColor:
                        rawPercent7Day > 110
                          ? '#dc2626'
                          : rawPercent7Day < 90
                          ? '#d97706'
                          : '#16a34a',
                    }]}
                  />
                </View>

                {/* Tracked / missed / upcoming quick stats */}
                <View style={{ flexDirection: 'row', gap: 12, marginBottom: 14 }}>
                  <View style={[styles.miniStat, { backgroundColor: '#d1fae5' }]}>
                    <Text style={[styles.miniStatVal, { color: '#15803d' }]}>{daysTracked}</Text>
                    <Text style={[styles.miniStatLabel, { color: '#15803d' }]}>Tracked</Text>
                  </View>
                  <View style={[styles.miniStat, { backgroundColor: missedDays > 0 ? '#fef3c7' : theme.card, borderColor: theme.border }]}>
                    <Text style={[styles.miniStatVal, { color: missedDays > 0 ? '#b45309' : theme.textSecondary }]}>{missedDays}</Text>
                    <Text style={[styles.miniStatLabel, { color: missedDays > 0 ? '#b45309' : theme.textSecondary }]}>Missed</Text>
                  </View>
                  {upcomingDays > 0 && (
                    <View style={[styles.miniStat, { backgroundColor: '#dbeafe', borderColor: theme.border }]}>
                      <Text style={[styles.miniStatVal, { color: '#2563eb' }]}>{upcomingDays}</Text>
                      <Text style={[styles.miniStatLabel, { color: '#2563eb' }]}>Upcoming</Text>
                    </View>
                  )}
                </View>

                {/* 7-Day insight banner */}
                {insight7Day && (
                  <View style={[styles.insightBanner, { backgroundColor: insight7Day.bg, borderColor: insight7Day.border }]}>
                    <View style={[styles.insightIconBox, { backgroundColor: insight7Day.color }]}>
                      <Text style={styles.insightEmoji}>{insight7Day.emoji}</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.insightHeading, { color: insight7Day.color }]}>{insight7Day.heading}</Text>
                      <Text style={[styles.insightText, { color: insight7Day.color }]}>{insight7Day.text}</Text>
                    </View>
                  </View>
                )}

                {/* Tap hint */}
                <Text style={{ fontSize: 10, color: theme.textSecondary, textAlign: 'center', marginTop: 12, fontStyle: 'italic' }}>
                  Tap to view per-day breakdown →
                </Text>
              </Card>
              </TouchableOpacity>
            </>
          )}


          {/* ── Auto-Calculated Calorie Plan ────────────────────────────── */}
          {selectedPet?.id !== GENERIC_PET_ID ? (
            <>
              <Text style={[styles.sectionTitle, { color: theme.text }]}>Calorie Plan</Text>
              {selectedBreed ? (
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={() =>
                    navigation.navigate('NutritionCaloriePlanDetail', {
                      petName: selectedPet?.name || '',
                      species: selectedPet?.species || '',
                      breedName: selectedBreed?.name || '',
                      avgWeight: selectedBreed?.avgWeight || 0,
                      weight_kg: getProfileWeight(selectedPet),
                      weightUsed: planInfo?.weightUsed ?? null,
                      factor: planInfo?.factor ?? selectedBreed?.factor ?? 1.0,
                      breedFactor: planInfo?.breedFactor ?? selectedBreed?.factor ?? 1.0,
                      lifeStage: planInfo?.lifeStage || '',
                      ageYears: planInfo?.ageYears ?? null,
                      dailyCalorieTarget: dailyCalorieTarget,
                      isGeneric: false,
                    })
                  }
                >
                  <Card style={[styles.calculatorCard, { borderColor: theme.primary, borderWidth: 1.5 }]}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                      <Text style={[styles.planTitle, { color: theme.text }]}>Auto-Calculated Target</Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                        <Text style={{ fontSize: 10, color: theme.textSecondary, fontWeight: '600' }}>Details</Text>
                        <Text style={{ fontSize: 12, color: theme.primary, fontWeight: '700', marginLeft: 3 }}>›</Text>
                      </View>
                    </View>

                    <Text style={[styles.calcSubtitle, { color: theme.textSecondary, marginBottom: 12 }]}>
                      Optimal daily calorie intake tailored specifically for <Text style={{ fontWeight: '700', color: theme.text }}>{selectedPet.name}</Text>.
                    </Text>

                    <View style={[styles.premiumTargetBanner, { backgroundColor: theme.primaryLight, borderColor: theme.primary + "30" }]}>
                      <Text style={[styles.premiumTargetLabel, { color: theme.primary }]}>DAILY ENERGY REQUIREMENT</Text>
                      <Text style={[styles.premiumTargetVal, { color: theme.primary }]}>{dailyCalorieTarget} <Text style={{ fontSize: 16, fontWeight: '600' }}>kcal / day</Text></Text>
                    </View>

                    {planInfo && (
                      <Text style={{ fontSize: 11, color: theme.textSecondary, textAlign: 'center', marginTop: 10 }}>
                        {planInfo.weightUsed} kg ({planInfo.weightSource === 'profile' ? 'profile' : 'breed average — add weight to the pet profile for accuracy'}) · {planInfo.lifeStage}
                      </Text>
                    )}

                    <Text style={{ fontSize: 10, color: theme.textSecondary, textAlign: 'center', marginTop: 12, fontStyle: 'italic' }}>
                      Tap to view formula & details →
                    </Text>
                  </Card>
                </TouchableOpacity>
              ) : (
                <Card style={[styles.calculatorCard, { borderColor: theme.border, borderWidth: 1.5 }]}>
                  <Text style={{ color: theme.textSecondary }}>
                    Automatic calorie plans are available for cats and dogs only. Set this pet's species to Cat or Dog in its profile, or use the Generic Tracker calculator.
                  </Text>
                </Card>
              )}
            </>
          ) : (
            /* Generic Tracker Mode Custom Render */
            <View style={{ marginBottom: 20 }}>
              <Text style={[styles.sectionTitle, { color: theme.text }]}>Calorie Calculator</Text>
              <Card style={{ borderColor: theme.border, borderWidth: 1 }}>
                {/* Species Selector */}
                <Text style={[styles.genericOptionLabel, { color: theme.text, marginBottom: 8 }]}>Select Species:</Text>
                <View style={styles.genericSpeciesRow}>
                  <TouchableOpacity
                    style={[
                      styles.genericSpeciesBtn,
                      {
                        borderColor: genericSpecies === 'cat' ? theme.primary : theme.border,
                        backgroundColor: genericSpecies === 'cat' ? theme.primaryLight : theme.card,
                      }
                    ]}
                    onPress={() => {
                      setGenericSpecies('cat');
                      setSelectedBreed(null);
                      setGenericBreedDropdownExpanded(false);
                    }}
                  >
                    <Text style={{ fontSize: 20 }}>🐱</Text>
                    <Text style={[styles.genericSpeciesBtnText, { color: theme.text, fontWeight: genericSpecies === 'cat' ? '700' : '500' }]}>Cat</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.genericSpeciesBtn,
                      {
                        borderColor: genericSpecies === 'dog' ? theme.primary : theme.border,
                        backgroundColor: genericSpecies === 'dog' ? theme.primaryLight : theme.card,
                      }
                    ]}
                    onPress={() => {
                      setGenericSpecies('dog');
                      setSelectedBreed(null);
                      setGenericBreedDropdownExpanded(false);
                    }}
                  >
                    <Text style={{ fontSize: 20 }}>🐶</Text>
                    <Text style={[styles.genericSpeciesBtnText, { color: theme.text, fontWeight: genericSpecies === 'dog' ? '700' : '500' }]}>Dog</Text>
                  </TouchableOpacity>
                </View>

                {/* Filtered Breed Dropdown Selector */}
                {genericSpecies && (
                  <View style={{ marginTop: 12 }}>
                    <Text style={[styles.genericOptionLabel, { color: theme.text, marginBottom: 6 }]}>Select Breed:</Text>
                    <View style={styles.dropdownContainer}>
                      <TouchableOpacity
                        style={[styles.dropdownHeader, { borderColor: theme.border, backgroundColor: theme.card }]}
                        onPress={() => setGenericBreedDropdownExpanded(!genericBreedDropdownExpanded)}
                        activeOpacity={0.7}
                      >
                        <Text style={{ color: selectedBreed ? theme.text : theme.textSecondary, fontWeight: selectedBreed ? '600' : '400', fontSize: 13 }}>
                          {selectedBreed ? selectedBreed.name : 'Select breed...'}
                        </Text>
                        <Text style={{ color: theme.textSecondary, fontSize: 10 }}>{genericBreedDropdownExpanded ? '▲' : '▼'}</Text>
                      </TouchableOpacity>
                      
                      {genericBreedDropdownExpanded && (
                        <ScrollView 
                          style={[styles.dropdownList, { borderColor: theme.border, backgroundColor: theme.card }]}
                          nestedScrollEnabled={true}
                          keyboardShouldPersistTaps="handled"
                        >
                          {BREEDS.filter(b => b.type === genericSpecies).map((b) => (
                            <TouchableOpacity
                              key={b.id}
                              style={[styles.dropdownItem, { borderBottomColor: theme.border }]}
                              onPress={() => {
                                setSelectedBreed(b);
                                setGenericBreedDropdownExpanded(false);
                                setDailyCalorieTarget(calcDailyTarget(b.avgWeight, b.factor));
                              }}
                            >
                              <Text style={{ color: theme.text, fontSize: 13, fontWeight: '500' }}>{b.name}</Text>
                              <Text style={{ color: theme.textSecondary, fontSize: 11, marginTop: 2 }}>
                                Avg Wt: {b.avgWeight}kg · Factor: {b.factor}
                              </Text>
                            </TouchableOpacity>
                          ))}
                        </ScrollView>
                      )}
                    </View>
                  </View>
                )}
              </Card>

              {/* New Card Below Showing Results */}
              {genericSpecies && selectedBreed && (
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={() =>
                    navigation.navigate('NutritionCaloriePlanDetail', {
                      petName: 'Generic Tracker',
                      species: genericSpecies,
                      breedName: selectedBreed.name,
                      avgWeight: selectedBreed.avgWeight,
                      weight_kg: null,
                      weightUsed: selectedBreed.avgWeight,
                      factor: selectedBreed.factor,
                      breedFactor: selectedBreed.factor,
                      lifeStage: 'Adult (assumed)',
                      dailyCalorieTarget: dailyCalorieTarget,
                      isGeneric: true,
                    })
                  }
                >
                  <Card style={[styles.calculatorCard, { borderColor: theme.primary, borderWidth: 1.5, marginTop: 16 }]}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                      <Text style={[styles.planTitle, { color: theme.text }]}>Temp Auto-Calculated Target</Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                        <Text style={{ fontSize: 10, color: theme.textSecondary, fontWeight: '600' }}>Details</Text>
                        <Text style={{ fontSize: 12, color: theme.primary, fontWeight: '700', marginLeft: 3 }}>›</Text>
                      </View>
                    </View>

                    <Text style={[styles.calcSubtitle, { color: theme.textSecondary, marginBottom: 12 }]}>
                      Optimal daily calorie intake tailored for a generic {genericSpecies === 'cat' ? 'cat' : 'dog'}.
                    </Text>

                    <View style={[styles.premiumTargetBanner, { backgroundColor: theme.primaryLight, borderColor: theme.primary + "30" }]}>
                      <Text style={[styles.premiumTargetLabel, { color: theme.primary }]}>DAILY ENERGY REQUIREMENT</Text>
                      <Text style={[styles.premiumTargetVal, { color: theme.primary }]}>{dailyCalorieTarget} <Text style={{ fontSize: 16, fontWeight: '600' }}>kcal / day</Text></Text>
                    </View>

                    <Text style={{ fontSize: 10, color: theme.textSecondary, textAlign: 'center', marginTop: 12, fontStyle: 'italic' }}>
                      Tap to view formula & details →
                    </Text>
                  </Card>
                </TouchableOpacity>
              )}
            </View>
          )}


          {/* Log Entry Form */}
          {selectedBreed && (
            <>
              <Text style={[styles.sectionTitle, { color: theme.text }]}>Add Food Intake</Text>
              <Card>
                {/* Dropdown Selector */}
                <Text style={[styles.fieldLabel, { color: theme.text, marginTop: 0 }]}>Select Food Type</Text>
                <View style={styles.dropdownContainer}>
                  <TouchableOpacity
                    style={[styles.dropdownHeader, { borderColor: theme.border, backgroundColor: theme.card }]}
                    onPress={() => setDropdownExpanded(!dropdownExpanded)}
                    activeOpacity={0.7}
                  >
                    <Text style={{ color: selectedPopularFood ? theme.text : theme.textSecondary, fontWeight: selectedPopularFood ? '600' : '400', fontSize: 13 }}>
                      {selectedPopularFood ? selectedPopularFood.name : 'Select popular food...'}
                    </Text>
                    <Text style={{ color: theme.textSecondary, fontSize: 10 }}>{dropdownExpanded ? '▲' : '▼'}</Text>
                  </TouchableOpacity>
                  
                  {dropdownExpanded && (
                    <ScrollView 
                      style={[styles.dropdownList, { borderColor: theme.border, backgroundColor: theme.card }]}
                      nestedScrollEnabled={true}
                      keyboardShouldPersistTaps="handled"
                    >
                      {getActiveFoodList().map((food, idx) => (
                        <TouchableOpacity
                          key={idx}
                          style={[styles.dropdownItem, { borderBottomColor: theme.border }]}
                          onPress={() => {
                            setSelectedPopularFood(food);
                            setDropdownExpanded(false);
                            if (isCustomFood(food)) {
                              setForm({ food_item: '', quantity_grams: '', calories: '', notes: '' });
                            } else {
                              // Strip emojis for database entry
                              setForm(f => ({ ...f, food_item: stripEmoji(food.name), quantity_grams: '', calories: '', notes: '' }));
                            }
                          }}
                        >
                          <Text style={{ color: theme.text, fontSize: 13, fontWeight: '500' }}>{food.name}</Text>
                          {food.caloriesPer100g > 0 && (
                            <Text style={{ color: theme.textSecondary, fontSize: 11, marginTop: 2 }}>
                              {food.caloriesPer100g} kcal / 100g · P {food.protein}g · F {food.fat}g · C {food.carbs}g
                            </Text>
                          )}
                        </TouchableOpacity>
                      ))}
                    </ScrollView>
                  )}
                </View>

                {selectedPopularFood && (
                  <View style={{ marginTop: 12 }}>
                    {isCustomFood(selectedPopularFood) ? (
                      <View>
                        <Input
                          label="Custom Food Name"
                          placeholder="e.g. Salmon bits"
                          value={form.food_item}
                          onChangeText={v => setForm(f => ({ ...f, food_item: v }))}
                        />
                        <Input
                          label="Quantity (grams)"
                          placeholder="e.g. 100"
                          value={form.quantity_grams}
                          onChangeText={v => setForm(f => ({ ...f, quantity_grams: v }))}
                          keyboardType="decimal-pad"
                        />
                        <Input
                          label="Total Calories (kcal)"
                          placeholder="e.g. 180"
                          value={form.calories}
                          onChangeText={v => setForm(f => ({ ...f, calories: v }))}
                          keyboardType="decimal-pad"
                        />
                      </View>
                    ) : (
                      <View>
                        <Input
                          label={`Quantity of ${form.food_item} (grams)`}
                          placeholder="e.g. 150"
                          value={form.quantity_grams}
                          onChangeText={v => setForm(f => ({ ...f, quantity_grams: v }))}
                          keyboardType="decimal-pad"
                        />
                        <View style={[styles.autoCalcRow, { backgroundColor: theme.primaryLight, borderColor: theme.primary + '20' }]}>
                          <Text style={[styles.autoCalcLabel, { color: theme.textSecondary }]}>Auto-Calculated Energy:</Text>
                          <Text style={[styles.autoCalcValue, { color: theme.primary }]}>{getCalculatedFoodCalories()} kcal</Text>
                        </View>
                        {getCalculatedMacros() && (
                          <Text style={{ color: theme.textSecondary, fontSize: 11, marginTop: 6, textAlign: 'center' }}>
                            Protein {getCalculatedMacros().protein_g}g · Fat {getCalculatedMacros().fat_g}g · Carbs {getCalculatedMacros().carbs_g}g
                          </Text>
                        )}
                      </View>
                    )}

                    <Button
                      title="➕ Add to Meal List"
                      onPress={addFoodToMeal}
                      variant="secondary"
                      style={{ marginVertical: 8 }}
                    />
                  </View>
                )}

                {/* Draft Items List - Rendered outside of selectedPopularFood conditional block */}
                {draftFoods.length > 0 && (
                  <View style={[styles.draftContainer, { borderColor: theme.border }]}>
                    <Text style={[styles.draftTitle, { color: theme.text }]}>🍽️ Current Meal Items ({draftFoods.length})</Text>
                    {draftFoods.map((item) => (
                      <View key={item.id} style={[styles.draftItemRow, { borderBottomColor: theme.border }]}>
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.draftFoodName, { color: theme.text }]}>{item.food_item}</Text>
                          <Text style={[styles.draftFoodSub, { color: theme.textSecondary }]}>{item.quantity_grams}g</Text>
                        </View>
                        <Text style={[styles.draftFoodCal, { color: theme.primary }]}>{item.calories} kcal</Text>
                        <TouchableOpacity onPress={() => removeDraftFood(item.id)} style={styles.draftRemoveBtn}>
                          <Text style={{ color: '#ef4444', fontSize: 16, fontWeight: '700' }}>✕</Text>
                        </TouchableOpacity>
                      </View>
                    ))}
                  </View>
                )}

                {/* Live Recommendation & Comparison */}
                {getIntakeFeedback() && (
                  <View style={[styles.feedbackBanner, { backgroundColor: getIntakeFeedback().bg, borderColor: getIntakeFeedback().color + '30' }]}>
                    {getIntakeFeedback().emoji ? (
                      <Text style={{ fontSize: 18, marginRight: 10 }}>{getIntakeFeedback().emoji}</Text>
                    ) : null}
                    <Text style={[styles.feedbackText, { color: getIntakeFeedback().color }]}>{getIntakeFeedback().text}</Text>
                  </View>
                )}

                {/* Log button */}
                {selectedPet?.id !== GENERIC_PET_ID && (draftFoods.length > 0 || selectedPopularFood) && (
                  <Button
                    title={draftFoods.length > 0 ? `Log Meal (${draftFoods.length + (getFormItem() ? 1 : 0)} Items)` : "Log Food Intake"}
                    onPress={addLog}
                    loading={submitting}
                    disabled={submitting}
                    style={{ marginTop: 12 }}
                  />
                )}
              </Card>
            </>
          )}

          {/* Empty state for a real pet with no history yet */}
          {selectedPet?.id !== GENERIC_PET_ID && !loadError && logs.length === 0 && (
            <Card style={{ marginBottom: 20, alignItems: 'center', padding: 20 }}>
              <Text style={{ fontSize: 28, marginBottom: 6 }}>🍽️</Text>
              <Text style={{ color: theme.text, fontWeight: '700', marginBottom: 4 }}>No meals logged yet</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12, textAlign: 'center' }}>
                {selectedBreed
                  ? 'Log the first meal above — the weekly calorie report starts from that day.'
                  : 'Meal logging is available for cat and dog profiles.'}
              </Text>
            </Card>
          )}

          {/* Logs List */}
          {logs.length > 0 && (
            <>
              <Text style={[styles.sectionTitle, { color: theme.text }]}>Recent Logs</Text>
              <Card style={{ marginBottom: 20 }}>
                {logs.slice(0, 3).map((l, index) => (
                  <View 
                    key={l.id} 
                    style={[
                      styles.logItemRow, 
                      { borderBottomColor: theme.border },
                      index === Math.min(logs.length, 3) - 1 && { borderBottomWidth: 0, paddingBottom: 0 }
                    ]}
                  >
                    <Text style={[styles.logDate, { color: theme.textSecondary }]}>{l.log_date}</Text>
                    <Text style={[styles.logFood, { color: theme.text }]}>{l.food_item}</Text>
                    <Text style={[styles.logCal, { color: theme.primary }]}>{l.quantity_grams}g · {l.calories} kcal</Text>
                  </View>
                ))}
                <Button
                  title="View All / Edit History"
                  variant="secondary"
                  onPress={() => navigation.navigate('NutritionLogs', { petId: selectedPet?.id, petName: selectedPet?.name })}
                  style={{ marginTop: 16 }}
                />
              </Card>
            </>
          )}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, paddingTop: 60, paddingBottom: 40 },
  back: { fontSize: 15, fontWeight: '600', marginBottom: 12 },
  title: { fontSize: 24, fontWeight: '800', marginBottom: 20 },
  summaryCard: { borderWidth: 2, marginBottom: 20 },
  summaryTitle: { fontSize: 15, fontWeight: '700', marginBottom: 12 },
  cumulativeHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 8 },
  cumulativeLabel: { fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  cumulativeVal: { fontSize: 20, fontWeight: '900' },
  cumulativePercent: { fontSize: 15, fontWeight: '800' },
  cumulativeTrack: { height: 10, borderRadius: 5, overflow: 'hidden' },
  cumulativeFill: { height: '100%', borderRadius: 5 },
  miniStat: {
    flex: 1,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'transparent',
  },
  miniStatVal: { fontSize: 18, fontWeight: '900' },
  miniStatLabel: { fontSize: 10, fontWeight: '700', textTransform: 'uppercase', marginTop: 2 },
  calRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 8, gap: 8 },
  calDate: { width: 135, fontSize: 10 },
  calTrack: { flex: 1, height: 8, borderRadius: 4, overflow: 'hidden' },
  calFill: { height: '100%', borderRadius: 4 },
  calNum: { width: 100, fontSize: 11, textAlign: 'right' },
  insightBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginTop: 14,
  },
  insightIconBox: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  insightEmoji: { fontSize: 14, color: '#fff', fontWeight: '900' },
  insightHeading: { fontSize: 12, fontWeight: '800', marginBottom: 3 },
  insightText: { fontSize: 11, lineHeight: 16, fontWeight: '500' },
  sectionTitle: { fontSize: 16, fontWeight: '700', marginBottom: 12, marginTop: 8 },
  logCard: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  logItemRow: { 
    flexDirection: 'row', 
    alignItems: 'center', 
    justifyContent: 'space-between', 
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  logDate: { fontSize: 11 },
  logFood: { flex: 1, fontSize: 14, fontWeight: '600', marginHorizontal: 10 },
  logCal: { fontSize: 12, fontWeight: '600' },

  /* Calculator styles */
  calculatorCard: {
    padding: 16,
    marginBottom: 20,
  },
  calcSubtitle: {
    fontSize: 13,
    marginBottom: 16,
    lineHeight: 18,
  },
  planTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  activeBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  activeBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  planInfoContainer: {
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
    gap: 8,
  },
  planInfoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  planInfoLabel: {
    fontSize: 12,
    fontWeight: '500',
  },
  planInfoValue: {
    fontSize: 13,
    fontWeight: '700',
  },
  premiumTargetBanner: {
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  premiumTargetLabel: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
    marginBottom: 4,
  },
  premiumTargetVal: {
    fontSize: 32,
    fontWeight: '900',
  },
  planTip: {
    fontSize: 11,
    lineHeight: 16,
    textAlign: 'center',
  },
  petChipScroll: {
    flexDirection: 'row',
    marginBottom: 20,
    marginTop: 4,
  },
  petSelectChip: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 20,
    borderWidth: 1.5,
    marginRight: 10,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
    elevation: 1,
  },
  petChipText: {
    fontSize: 13,
  },
  fieldLabel: {
    fontSize: 14,
    fontWeight: '600',
    marginTop: 12,
    marginBottom: 6,
  },
  dropdownContainer: {
    marginBottom: 16,
  },
  dropdownHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderWidth: 1.5,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  dropdownList: {
    borderWidth: 1.5,
    borderRadius: 12,
    marginTop: 8,
    maxHeight: 180,
  },
  dropdownItem: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  autoCalcRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    marginVertical: 12,
  },
  autoCalcLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  autoCalcValue: {
    fontSize: 14,
    fontWeight: '800',
  },
  feedbackBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: 1,
    padding: 14,
    marginVertical: 12,
  },
  feedbackText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 18,
  },
  draftContainer: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginVertical: 12,
    backgroundColor: 'rgba(0, 0, 0, 0.02)',
  },
  draftTitle: {
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 8,
  },
  draftItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  draftFoodName: {
    fontSize: 13,
    fontWeight: '600',
  },
  draftFoodSub: {
    fontSize: 11,
    marginTop: 2,
  },
  draftFoodCal: {
    fontSize: 13,
    fontWeight: '700',
    marginHorizontal: 12,
  },
  draftRemoveBtn: {
    padding: 6,
    borderRadius: 6,
  },
  genericOptionLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  genericSpeciesRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 8,
  },
  genericSpeciesBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderWidth: 1.5,
    borderRadius: 10,
    paddingVertical: 10,
  },
  genericSpeciesBtnText: {
    fontSize: 13,
  },
  genericBreedScroll: {
    flexDirection: 'row',
    marginTop: 4,
    marginBottom: 8,
  },
  genericBreedChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    borderWidth: 1,
    marginRight: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'transparent',
    gap: 14,
  },
  loadingText: {
    fontSize: 14,
    fontWeight: '600',
    marginTop: 8,
  },
});
