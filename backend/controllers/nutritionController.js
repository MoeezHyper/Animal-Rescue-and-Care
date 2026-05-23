const supabase = require('../config/supabase');
const cache = require('../utils/cache');

// Cache TTLs
const LOGS_TTL_SECONDS    = 60;   // nutrition logs — refresh every 60 s
const SUMMARY_TTL_SECONDS = 120;  // 7-day summary — refresh every 2 min

const logsKey    = (petId) => `nutrition_logs_${petId}`;
const summaryKey = (petId) => `nutrition_summary_${petId}`;

// ── Add nutrition log entry ──────────────────────────────────────────────────
const addLog = async (req, res) => {
  try {
    const { pet_id, log_date, food_item, quantity_grams, calories, protein_g, fat_g, carbs_g, notes } = req.body;
    const { data, error } = await supabase.from('nutrition_logs')
      .insert({ pet_id, log_date, food_item, quantity_grams, calories, protein_g, fat_g, carbs_g, notes })
      .select('*').single();
    if (error) throw error;

    // Invalidate both caches for this pet so next read is always fresh
    cache.invalidate(logsKey(pet_id));
    cache.invalidate(summaryKey(pet_id));

    res.status(201).json({ success: true, log: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ── Get nutrition logs for a pet ─────────────────────────────────────────────
const getLogs = async (req, res) => {
  try {
    const { pet_id } = req.params;
    const { from, to } = req.query;

    // Only cache unconstrained requests (no date filters) to avoid stale slices
    const useCache = !from && !to;
    const cacheKey = logsKey(pet_id);

    if (useCache) {
      const cached = cache.get(cacheKey);
      if (cached) {
        return res.json({ success: true, logs: cached, cached: true });
      }
    }

    let query = supabase.from('nutrition_logs')
      .select('*')
      .eq('pet_id', pet_id)
      .order('log_date', { ascending: false });
    if (from) query = query.gte('log_date', from);
    if (to)   query = query.lte('log_date', to);

    const { data, error } = await query;
    if (error) throw error;

    if (useCache) cache.set(cacheKey, data, LOGS_TTL_SECONDS);

    res.json({ success: true, logs: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ── Get calorie summary (last 7 days) ────────────────────────────────────────
const getCalorieSummary = async (req, res) => {
  try {
    const { pet_id } = req.params;
    const cacheKey = summaryKey(pet_id);

    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json({ success: true, summary: cached, cached: true });
    }

    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    const { data, error } = await supabase.from('nutrition_logs')
      .select('log_date, calories')
      .eq('pet_id', pet_id)
      .gte('log_date', sevenDaysAgo.toISOString().split('T')[0]);
    if (error) throw error;

    // Group by date
    const grouped = data.reduce((acc, log) => {
      const d = log.log_date;
      acc[d] = (acc[d] || 0) + parseFloat(log.calories || 0);
      return acc;
    }, {});

    cache.set(cacheKey, grouped, SUMMARY_TTL_SECONDS);

    res.json({ success: true, summary: grouped });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ── Search food DB (static list) ─────────────────────────────────────────────
const searchFood = async (req, res) => {
  const { q } = req.query;
  const FOOD_DB = [
    { name: 'Dry Dog Food (Standard)', calories_per_100g: 350, protein: 25, fat: 12, carbs: 40 },
    { name: 'Wet Dog Food', calories_per_100g: 85, protein: 8, fat: 5, carbs: 4 },
    { name: 'Dry Cat Food', calories_per_100g: 380, protein: 32, fat: 14, carbs: 35 },
    { name: 'Wet Cat Food', calories_per_100g: 90, protein: 10, fat: 5, carbs: 3 },
    { name: 'Chicken (cooked)', calories_per_100g: 165, protein: 31, fat: 3.6, carbs: 0 },
    { name: 'Salmon (cooked)', calories_per_100g: 208, protein: 20, fat: 13, carbs: 0 },
    { name: 'Brown Rice', calories_per_100g: 112, protein: 2.6, fat: 0.9, carbs: 23 },
    { name: 'Sweet Potato', calories_per_100g: 86, protein: 1.6, fat: 0.1, carbs: 20 },
    { name: 'Eggs', calories_per_100g: 155, protein: 13, fat: 11, carbs: 1.1 },
    { name: 'Beef (lean, cooked)', calories_per_100g: 250, protein: 26, fat: 15, carbs: 0 },
  ];
  const results = q
    ? FOOD_DB.filter(f => f.name.toLowerCase().includes(q.toLowerCase()))
    : FOOD_DB;
  res.json({ success: true, foods: results });
};

module.exports = { addLog, getLogs, getCalorieSummary, searchFood };
