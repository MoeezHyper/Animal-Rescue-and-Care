import React, { useState, useEffect, useCallback } from 'react';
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
  getCachedSummary,
  setCachedSummary,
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

const CAT_FOODS = [
  { name: '🐟 Tuna in Water', caloriesPer100g: 116 },
  { name: '🍗 Cooked Chicken Breast', caloriesPer100g: 165 },
  { name: '🟫 Dry Cat Kibble', caloriesPer100g: 380 },
  { name: '🥫 Wet Cat Food', caloriesPer100g: 90 },
  { name: '🐟 Salmon Treat', caloriesPer100g: 208 },
  { name: '⚙️ Custom Food...', caloriesPer100g: 0 }
];

const DOG_FOODS = [
  { name: '🥩 Cooked Beef', caloriesPer100g: 250 },
  { name: '🍗 Cooked Chicken Breast', caloriesPer100g: 165 },
  { name: '🟫 Dry Dog Kibble', caloriesPer100g: 350 },
  { name: '🥫 Wet Dog Food', caloriesPer100g: 85 },
  { name: '🍠 Sweet Potato Mash', caloriesPer100g: 86 },
  { name: '⚙️ Custom Food...', caloriesPer100g: 0 }
];

const GENERIC_FOODS = [
  { name: '🟫 Dry Kibble', caloriesPer100g: 360 },
  { name: '🥫 Wet Canned Food', caloriesPer100g: 88 },
  { name: '🍗 Cooked Chicken', caloriesPer100g: 165 },
  { name: '🥩 Cooked Meat', caloriesPer100g: 240 },
  { name: '⚙️ Custom Food...', caloriesPer100g: 0 }
];

export default function NutritionTrackingScreen({ navigation }) {
  const { theme } = useTheme();
  const [petId, setPetId] = useState('');
  const [userPets, setUserPets] = useState([]);
  const [selectedPet, setSelectedPet] = useState(null);

  const [logs, setLogs] = useState([]);
  const [summary, setSummary] = useState({});
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState({ food_item: '', quantity_grams: '', calories: '', notes: '' });
  const [selectedPopularFood, setSelectedPopularFood] = useState(null);
  const [dropdownExpanded, setDropdownExpanded] = useState(false);
  const [draftFoods, setDraftFoods] = useState([]);

  // Calorie targets states
  const [dailyCalorieTarget, setDailyCalorieTarget] = useState(2000);
  const [selectedPetType, setSelectedPetType] = useState('cat');
  const [selectedBreed, setSelectedBreed] = useState(null);
  const [customWeight, setCustomWeight] = useState('');
  const [selectedActivity, setSelectedActivity] = useState('normal');
  const [genericSpecies, setGenericSpecies] = useState(null);
  const [genericBreedDropdownExpanded, setGenericBreedDropdownExpanded] = useState(false);
  const [petLoadingId, setPetLoadingId] = useState(null);

  useEffect(() => {
    initGenericPet();
  }, []);

  // Re-fetch pet list on focus so breed updates (from AI scans) appear immediately
  useFocusEffect(
    useCallback(() => {
      // Skip the very first mount — initGenericPet already handles that
      if (userPets.length === 0) return;
      (async () => {
        try {
          const res = await petApi.getAll();
          const petsList = (res.data.pets || []).filter(p => p.name !== 'Generic Tracker');
          const virtualGenericPet = { id: 'generic', name: 'Generic Tracker', species: 'Other' };
          setUserPets([virtualGenericPet, ...petsList]);
          await setCachedPets(petsList);

          // If a pet is currently selected, refresh its data from the new list
          if (selectedPet && selectedPet.id !== 'generic') {
            const updated = petsList.find(p => p.id === selectedPet.id);
            if (updated && JSON.stringify(updated) !== JSON.stringify(selectedPet)) {
              setSelectedPet(updated);
            }
          }
        } catch (e) {
          // Non-fatal — keep existing data
        }
      })();
    }, [selectedPet?.id])
  );

  useEffect(() => {
    setSelectedPopularFood(null);
    setDropdownExpanded(false);
    setDraftFoods([]);
    setGenericSpecies(null);
    setGenericBreedDropdownExpanded(false);
    if (selectedPet && selectedPet.id === 'generic') {
      setSelectedBreed(null);
      setDailyCalorieTarget(2000);
    }
  }, [selectedPet]);

  useEffect(() => {
    if (!selectedPet) return;
    if (selectedPet.id === 'generic') return;
    const species = (selectedPet.species || 'Cat').toLowerCase();
    const isCat = species === 'cat';
    const isDog = species === 'dog';

    if (isCat || isDog) {
      const breedMatch = findMatchingBreed(selectedPet.breed, species);
      if (breedMatch) {
        setSelectedPetType(breedMatch.type);
        setSelectedBreed(breedMatch);
        const weight = selectedPet.weight_kg ? String(selectedPet.weight_kg) : String(breedMatch.avgWeight);
        setCustomWeight(weight);
        const w = parseFloat(weight);
        const rer = 70 * Math.pow(w, 0.75);
        const target = Math.round(rer * breedMatch.factor);
        setDailyCalorieTarget(target);
      } else {
        const fallbackBreed = isCat 
          ? { id: 'generic_cat', name: 'Cat (Generic)', type: 'cat', avgWeight: 4.5, factor: 1.2 }
          : { id: 'generic_dog', name: 'Dog (Generic)', type: 'dog', avgWeight: 15.0, factor: 1.5 };
        setSelectedPetType(fallbackBreed.type);
        setSelectedBreed(fallbackBreed);
        const weight = selectedPet.weight_kg ? String(selectedPet.weight_kg) : String(fallbackBreed.avgWeight);
        setCustomWeight(weight);
        const w = parseFloat(weight);
        const rer = 70 * Math.pow(w, 0.75);
        const target = Math.round(rer * fallbackBreed.factor);
        setDailyCalorieTarget(target);
      }
    } else {
      setSelectedBreed(null);
      setDailyCalorieTarget(2000);
    }
  }, [selectedPet]);

  const initGenericPet = async () => {
    // ── 1. Try cache first ────────────────────────────────────────────
    try {
      const cachedPets = await getCachedPets();
      if (cachedPets !== null) {
        const realPets = cachedPets.filter(p => p.name !== 'Generic Tracker');
        const virtualGenericPet = { id: 'generic', name: 'Generic Tracker', species: 'Other' };
        setUserPets([virtualGenericPet, ...realPets]);
        setSelectedPet(virtualGenericPet);
        setPetId(virtualGenericPet.id);
        setLogs([]);
        setSummary({});
        return;
      }
    } catch (err) {
      console.log('Error checking pet cache:', err);
    }

    // ── 2. Cache miss — fetch from backend ────────────────────────────
    setLoading(true);
    try {
      const res = await petApi.getAll();
      const petsList = res.data.pets || [];
      
      // Clean up any old "Generic Tracker" database pets to keep the user's pets list pristine
      const databaseGenericPets = petsList.filter(p => p.name === 'Generic Tracker');
      for (const p of databaseGenericPets) {
        try {
          await petApi.delete(p.id);
        } catch (delErr) {
          console.log('Error deleting residual generic pet:', delErr);
        }
      }

      const realPets = petsList.filter(p => p.name !== 'Generic Tracker');
      try {
        await setCachedPets(realPets);
      } catch (cacheErr) {
        console.log('Error caching pets list:', cacheErr);
      }
      
      // Define a completely virtual (client-side only) generic pet profile
      const virtualGenericPet = { id: 'generic', name: 'Generic Tracker', species: 'Other' };
      setUserPets([virtualGenericPet, ...realPets]);
      
      setSelectedPet(virtualGenericPet);
      setPetId(virtualGenericPet.id);
      
      // Since it's a virtual generic profile, we don't need to load any database logs for it
      setLogs([]);
      setSummary({});
    } catch (err) {
      console.log('Error initializing generic pet:', err);
    } finally {
      setLoading(false);
    }
  };



  const loadPetData = async (targetId, { forceRefresh = false } = {}) => {
    const activeId = targetId || petId;
    if (!activeId) return;

    if (activeId === 'generic') {
      setLogs([]);
      setSummary({});
      return;
    }

    // ── 1. Try AsyncStorage cache first (skip on forced refresh) ──────────
    if (!forceRefresh) {
      const [cachedLogs, cachedSummary] = await Promise.all([
        getCachedLogs(activeId),
        getCachedSummary(activeId),
      ]);

      if (cachedLogs !== null && cachedSummary !== null) {
        // Both slices are fresh — populate state without hitting the network
        setLogs(cachedLogs);
        setSummary(cachedSummary);
        return;
      }
    }

    // ── 2. Cache miss / stale — fetch from backend ────────────────────────
    setPetLoadingId(activeId);
    setLoading(true);
    try {
      const [logsRes, summaryRes] = await Promise.all([
        nutritionApi.getLogs(activeId),
        nutritionApi.getSummary(activeId),
      ]);
      const freshLogs    = logsRes.data.logs || [];
      const freshSummary = summaryRes.data.summary || {};

      setLogs(freshLogs);
      setSummary(freshSummary);

      // Persist to AsyncStorage for subsequent fast loads
      setCachedLogs(activeId, freshLogs);
      setCachedSummary(activeId, freshSummary);
    } catch (e) {
      console.log('Error loading pet data:', e);
    } finally {
      setLoading(false);
      setPetLoadingId(null);
    }
  };

  const getActiveFoodList = () => {
    if (!selectedPet) return GENERIC_FOODS;
    if (selectedPet.id === 'generic') {
      if (genericSpecies === 'cat') return CAT_FOODS;
      if (genericSpecies === 'dog') return DOG_FOODS;
      return GENERIC_FOODS;
    }
    const species = (selectedPet.species || 'Cat').toLowerCase();
    if (species === 'cat') return CAT_FOODS;
    if (species === 'dog') return DOG_FOODS;
    return GENERIC_FOODS;
  };

  const getCalculatedFoodCalories = () => {
    const qty = parseFloat(form.quantity_grams);
    if (isNaN(qty) || qty <= 0) return 0;
    if (selectedPopularFood && selectedPopularFood.caloriesPer100g > 0) {
      return Math.round((qty * selectedPopularFood.caloriesPer100g) / 100);
    }
    const manualCal = parseFloat(form.calories);
    return isNaN(manualCal) ? 0 : Math.round(manualCal);
  };

  const getTodayConsumedCalories = () => {
    const todayStr = new Date().toISOString().split('T')[0];
    return logs
      .filter(l => l.log_date === todayStr)
      .reduce((sum, l) => sum + parseFloat(l.calories || 0), 0);
  };

  const getIntakeFeedback = () => {
    const current = getTodayConsumedCalories();
    const draftCal = draftFoods.reduce((sum, item) => sum + parseFloat(item.calories || 0), 0);
    const incoming = draftCal + getCalculatedFoodCalories();
    const projected = current + incoming;
    const target = dailyCalorieTarget;
    
    if (projected === 0) return null;
    
    const diff = target - projected;
    
    if (projected < target * 0.9) {
      return {
        status: 'under',
        text: `Below Target: Your pet needs more calories. Needs about ${Math.round(diff)} more kcal today.`,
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
        text: `Optimal Intake: This portion size is perfect! The projected total (${projected} kcal) is good enough and matches their daily recommended limit.`,
        color: '#15803d',
        bg: '#d1fae5',
        emoji: ''
      };
    }
  };

  const addFoodToMeal = () => {
    const calculatedCalories = getCalculatedFoodCalories();
    const foodItemName = form.food_item || (selectedPopularFood ? selectedPopularFood.name.replace(/[\uE000-\uF8FF]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|[\u2011-\u26FF]|\uD83E[\uDD10-\uDDFF]/g, '').trim() : '');
    const quantityGrams = parseFloat(form.quantity_grams);

    if (!foodItemName) return Alert.alert('Missing Info', 'Food item name required.');
    if (isNaN(quantityGrams) || quantityGrams <= 0) return Alert.alert('Missing Info', 'Quantity in grams is required.');
    if (calculatedCalories <= 0) return Alert.alert('Missing Info', 'Calories must be greater than 0.');

    const newItem = {
      id: Date.now().toString(),
      food_item: foodItemName,
      quantity_grams: String(quantityGrams),
      calories: String(calculatedCalories)
    };

    setDraftFoods([...draftFoods, newItem]);
    setForm({ food_item: '', quantity_grams: '', calories: '', notes: '' });
    setSelectedPopularFood(null);
  };

  const removeDraftFood = (id) => {
    setDraftFoods(draftFoods.filter(item => item.id !== id));
  };

  const addLog = async () => {
    if (!petId) return Alert.alert('Missing Info', 'Profile is required.');
    
    if (petId === 'generic') {
      return Alert.alert(
        'Profile Required',
        'To log food and track daily intake history, please select a registered pet profile or add a new pet in the Pets section!'
      );
    }

    const todayStr = new Date().toISOString().split('T')[0];
    let itemsToLog = [...draftFoods];

    const calculatedCalories = getCalculatedFoodCalories();
    const foodItemName = form.food_item || (selectedPopularFood ? selectedPopularFood.name.replace(/[\uE000-\uF8FF]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|[\u2011-\u26FF]|\uD83E[\uDD10-\uDDFF]/g, '').trim() : '');
    const quantityGrams = parseFloat(form.quantity_grams);

    const formIsFilled = foodItemName && !isNaN(quantityGrams) && quantityGrams > 0 && calculatedCalories > 0;

    if (formIsFilled) {
      itemsToLog.push({
        food_item: foodItemName,
        quantity_grams: String(quantityGrams),
        calories: String(calculatedCalories)
      });
    }

    if (itemsToLog.length === 0) {
      return Alert.alert('Missing Info', 'Please select a food type and enter portion size, or add items to your meal first.');
    }

    setLoading(true);
    try {
      for (const item of itemsToLog) {
        await nutritionApi.addLog({
          pet_id: petId,
          log_date: todayStr,
          food_item: item.food_item,
          quantity_grams: item.quantity_grams,
          calories: item.calories,
          notes: ''
        });
      }
      Alert.alert('Meal Logged!', itemsToLog.length > 1
        ? `Successfully logged ${itemsToLog.length} food items.`
        : `Food intake recorded successfully!`);
      setForm({ food_item: '', quantity_grams: '', calories: '', notes: '' });
      setSelectedPopularFood(null);
      setDraftFoods([]);

      // Invalidate AsyncStorage cache so the reload always fetches fresh data
      await invalidateCache(petId);
      await loadPetData(petId, { forceRefresh: true });
    } catch (err) { Alert.alert('Error', err.message); }
    finally { setLoading(false); }
  };



  const handleBreedSelect = (breed) => {
    setSelectedBreed(breed);
    setCustomWeight(breed.avgWeight.toString());
  };

  const getCalculatedTarget = () => {
    if (!selectedBreed) return 0;
    const w = parseFloat(customWeight);
    if (isNaN(w) || w <= 0) return 0;
    // RER formula: 70 * (Weight_kg)^0.75
    const rer = 70 * Math.pow(w, 0.75);
    const actObj = ACTIVITY_LEVELS.find(a => a.key === selectedActivity);
    const mult = selectedBreed.factor * (actObj ? actObj.multiplier : 1.0);
    return Math.round(rer * mult);
  };



  // ── Week-anchored analytics ─────────────────────────────────────────────
  // Week 1 starts from the pet's very first log date.
  // Week 2 = Day 8-14, Week 3 = Day 15-21, etc.
  // We always display the CURRENT week the pet is in.
  const getFirstLogDate = () => {
    if (logs.length === 0) return null;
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

    // Days elapsed since first log (0-indexed)
    const daysSinceFirst = Math.floor((today - firstLogDate) / (1000 * 60 * 60 * 24));

    // Current week index (0-based) and its start date
    const currentWeekIndex = Math.floor(daysSinceFirst / 7);
    const weekStartDate = new Date(firstLogDate);
    weekStartDate.setDate(firstLogDate.getDate() + currentWeekIndex * 7);

    const range = [];
    for (let i = 0; i < 7; i++) {
      const cursor = new Date(weekStartDate);
      cursor.setDate(weekStartDate.getDate() + i);
      const key = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`;
      const cal = summary[key];
      const hasData = cal != null;
      const isFuture = cursor.getTime() > today.getTime();
      const isToday = cursor.getTime() === today.getTime();

      range.push({
        date: key,
        cal: hasData ? parseFloat(cal) : null,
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
  const firstLogDateStr = getFirstLogDate();
  const weekNumber = fullDateRange.length > 0
    ? Math.floor((fullDateRange[0].globalDay - 1) / 7) + 1
    : 1;

  // Elapsed days = past days + today (not future/upcoming)
  const elapsedDays = fullDateRange.filter(d => !d.upcoming).length;
  const total7DayConsumed = fullDateRange.reduce((sum, d) => sum + (d.cal || 0), 0);
  // Target only counts elapsed days — future days aren't penalised
  const target7Day = dailyCalorieTarget * elapsedDays;
  const progressPercent7Day = target7Day > 0 ? Math.min((total7DayConsumed / target7Day) * 100, 100) : 0;
  const daysTracked = fullDateRange.filter(d => !d.missed && !d.upcoming).length;
  const avgDailyConsumed = elapsedDays > 0 ? total7DayConsumed / elapsedDays : 0;
  const calorieDiff = avgDailyConsumed - dailyCalorieTarget;
  const missedDays = fullDateRange.filter(d => d.missed).length;
  const upcomingDays = fullDateRange.filter(d => d.upcoming).length;

  const get7DayInsight = () => {
    if (elapsedDays === 0 || dailyCalorieTarget === 0) return null;

    const elapsedRange = fullDateRange.filter(d => !d.upcoming);
    const loggedDays = elapsedRange.filter(d => !d.missed);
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


  if (loading && !selectedPet) {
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
              onPress={async () => {
                if (petLoadingId) return;
                setSelectedPet(p);
                setPetId(p.id);
                await loadPetData(p.id);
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
      {selectedPet?.id !== 'generic' && petLoadingId === selectedPet?.id ? (
        <Card style={{ marginVertical: 20, padding: 40, alignItems: 'center', justifyContent: 'center', borderColor: theme.border, borderWidth: 1 }}>
          <ActivityIndicator size="large" color={theme.primary} style={{ marginBottom: 12 }} />
          <Text style={{ fontSize: 13, color: theme.textSecondary, fontWeight: '600' }}>
            Loading pet nutrition details...
          </Text>
        </Card>
      ) : (
        <>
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
                    {target7Day > 0 ? Math.round((total7DayConsumed / target7Day) * 100) : 0}%
                  </Text>
                </View>

                {/* Progress bar */}
                <View style={[styles.cumulativeTrack, { backgroundColor: theme.border, marginBottom: 14 }]}>
                  <View
                    style={[styles.cumulativeFill, {
                      width: `${progressPercent7Day}%`,
                      backgroundColor:
                        progressPercent7Day > 110
                          ? '#dc2626'
                          : progressPercent7Day < 90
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
          {selectedPet?.id !== 'generic' ? (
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
                      weight_kg: selectedPet?.weight_kg || null,
                      factor: selectedBreed?.factor || 1.0,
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

                    <Text style={{ fontSize: 10, color: theme.textSecondary, textAlign: 'center', marginTop: 12, fontStyle: 'italic' }}>
                      Tap to view formula & details →
                    </Text>
                  </Card>
                </TouchableOpacity>
              ) : (
                <Card style={[styles.calculatorCard, { borderColor: theme.border, borderWidth: 1.5 }]}>
                  <Text style={{ color: theme.textSecondary }}>No plan calculated.</Text>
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
                                const rer = 70 * Math.pow(b.avgWeight, 0.75);
                                const target = Math.round(rer * b.factor);
                                setDailyCalorieTarget(target);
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
                      factor: selectedBreed.factor,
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
                            if (food.name.includes('Custom')) {
                              setForm({ food_item: '', quantity_grams: '', calories: '', notes: '' });
                            } else {
                              // Strip emojis for database entry
                              const cleanName = food.name.replace(/[\uE000-\uF8FF]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|[\u2011-\u26FF]|\uD83E[\uDD10-\uDDFF]/g, '').trim();
                              setForm(f => ({ ...f, food_item: cleanName, quantity_grams: '', calories: '', notes: '' }));
                            }
                          }}
                        >
                          <Text style={{ color: theme.text, fontSize: 13, fontWeight: '500' }}>{food.name}</Text>
                          {food.caloriesPer100g > 0 && (
                            <Text style={{ color: theme.textSecondary, fontSize: 11, marginTop: 2 }}>{food.caloriesPer100g} kcal / 100g</Text>
                          )}
                        </TouchableOpacity>
                      ))}
                    </ScrollView>
                  )}
                </View>

                {selectedPopularFood && (
                  <View style={{ marginTop: 12 }}>
                    {selectedPopularFood.name.includes('Custom') ? (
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
                          keyboardType="number-pad"
                        />
                        <Input
                          label="Total Calories (kcal)"
                          placeholder="e.g. 180"
                          value={form.calories}
                          onChangeText={v => setForm(f => ({ ...f, calories: v }))}
                          keyboardType="number-pad"
                        />
                      </View>
                    ) : (
                      <View>
                        <Input
                          label={`Quantity of ${form.food_item} (grams)`}
                          placeholder="e.g. 150"
                          value={form.quantity_grams}
                          onChangeText={v => setForm(f => ({ ...f, quantity_grams: v }))}
                          keyboardType="number-pad"
                        />
                        <View style={[styles.autoCalcRow, { backgroundColor: theme.primaryLight, borderColor: theme.primary + '20' }]}>
                          <Text style={[styles.autoCalcLabel, { color: theme.textSecondary }]}>Auto-Calculated Energy:</Text>
                          <Text style={[styles.autoCalcValue, { color: theme.primary }]}>{getCalculatedFoodCalories()} kcal</Text>
                        </View>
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
                {selectedPet?.id !== 'generic' && (draftFoods.length > 0 || selectedPopularFood) && (
                  <Button
                    title={draftFoods.length > 0 ? `Log Meal (${draftFoods.length + (form.food_item && parseFloat(form.quantity_grams) > 0 ? 1 : 0)} Items)` : "Log Food Intake"}
                    onPress={addLog}
                    loading={loading}
                    style={{ marginTop: 12 }}
                  />
                )}
              </Card>
            </>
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
                  title="Show More"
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
