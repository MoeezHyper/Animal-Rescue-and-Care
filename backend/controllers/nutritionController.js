const supabase = require('../config/supabase');
const cache = require('../utils/cache');
const { requirePetAccess } = require('../utils/access');

// Cache TTLs
const LOGS_TTL_SECONDS    = 60;   // nutrition logs — refresh every 60 s
const SUMMARY_TTL_SECONDS = 120;  // daily summary — refresh every 2 min

const logsKey          = (petId) => `nutrition_logs_${petId}`;
const summaryPrefix    = (petId) => `nutrition_summary_${petId}_`;
const summaryKey       = (petId, to, days) => `${summaryPrefix(petId)}${to}_${days}`;

const invalidatePetCaches = (petId) => {
  cache.invalidate(logsKey(petId));
  cache.invalidatePattern(summaryPrefix(petId));
};

// ── Helpers ──────────────────────────────────────────────────────────────────
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** True for a real calendar date in YYYY-MM-DD form. */
const isValidDateStr = (s) => {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

/** YYYY-MM-DD in the server's local timezone (fallback when the client sends none). */
const localDateStr = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Shift a YYYY-MM-DD string by n days (pure calendar math, no timezone drift). */
const shiftDateStr = (s, n) => {
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().split('T')[0];
};

/**
 * Parse an optional non-negative number. Accepts "1,5" as 1.5.
 * Returns undefined for empty input, NaN for garbage.
 */
const parseOptionalNumber = (v) => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : NaN;
};

// ── Add nutrition log entry ──────────────────────────────────────────────────
const addLog = async (req, res) => {
  try {
    const { pet_id, log_date, food_item, notes } = req.body;

    const foodItem = typeof food_item === 'string' ? food_item.trim() : '';
    if (!foodItem) {
      return res.status(400).json({ success: false, message: 'food_item is required' });
    }
    if (log_date !== undefined && log_date !== null && log_date !== '' && !isValidDateStr(log_date)) {
      return res.status(400).json({ success: false, message: 'log_date must be YYYY-MM-DD' });
    }

    const numeric = {};
    for (const key of ['quantity_grams', 'calories', 'protein_g', 'fat_g', 'carbs_g']) {
      const n = parseOptionalNumber(req.body[key]);
      if (Number.isNaN(n)) {
        return res.status(400).json({ success: false, message: `${key} must be a non-negative number` });
      }
      if (n !== undefined) numeric[key] = n;
    }

    if (!(await requirePetAccess(pet_id, req.user, res))) return;

    // The client sends its local calendar date; Supabase's CURRENT_DATE default is UTC.
    const row = {
      pet_id,
      log_date: log_date || localDateStr(),
      food_item: foodItem.slice(0, 255),
      ...numeric,
      notes: typeof notes === 'string' && notes.trim() ? notes.trim() : null,
    };

    const { data, error } = await supabase.from('nutrition_logs')
      .insert(row)
      .select('*').single();
    if (error) throw error;

    // Invalidate both caches for this pet so next read is always fresh
    invalidatePetCaches(pet_id);

    res.status(201).json({ success: true, log: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ── Delete a nutrition log entry ─────────────────────────────────────────────
const deleteLog = async (req, res) => {
  try {
    const { id } = req.params;

    const { data: log, error: findError } = await supabase.from('nutrition_logs')
      .select('id, pet_id')
      .eq('id', id)
      .maybeSingle();
    // An invalid UUID also lands here — treat it the same as "not found".
    if (findError || !log) {
      return res.status(404).json({ success: false, message: 'Log not found' });
    }

    if (!(await requirePetAccess(log.pet_id, req.user, res))) return;

    const { error } = await supabase.from('nutrition_logs').delete().eq('id', id);
    if (error) throw error;

    invalidatePetCaches(log.pet_id);

    res.json({ success: true, id });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ── Get nutrition logs for a pet ─────────────────────────────────────────────
const getLogs = async (req, res) => {
  try {
    const { pet_id } = req.params;
    const { from, to } = req.query;
    if ((from && !isValidDateStr(from)) || (to && !isValidDateStr(to))) {
      return res.status(400).json({ success: false, message: 'from/to must be YYYY-MM-DD' });
    }
    if (!(await requirePetAccess(pet_id, req.user, res))) return;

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
      .order('log_date', { ascending: false })
      .order('created_at', { ascending: false });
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

// ── Get calorie summary (last N days, default 7, ending today) ───────────────
// Query: ?to=YYYY-MM-DD (client's local "today"; defaults to server-local today)
//        ?days=1..90    (window length including `to`; default 7)
// Returns { 'YYYY-MM-DD': kcal } with an entry (possibly 0) for every day.
const getCalorieSummary = async (req, res) => {
  try {
    const { pet_id } = req.params;
    const to = req.query.to || localDateStr();
    if (!isValidDateStr(to)) {
      return res.status(400).json({ success: false, message: 'to must be YYYY-MM-DD' });
    }
    const daysRaw = parseInt(req.query.days, 10);
    const days = Number.isFinite(daysRaw) ? Math.min(Math.max(daysRaw, 1), 90) : 7;

    if (!(await requirePetAccess(pet_id, req.user, res))) return;
    const cacheKey = summaryKey(pet_id, to, days);

    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json({ success: true, summary: cached, cached: true });
    }

    const from = shiftDateStr(to, -(days - 1));

    const { data, error } = await supabase.from('nutrition_logs')
      .select('log_date, calories')
      .eq('pet_id', pet_id)
      .gte('log_date', from)
      .lte('log_date', to);
    if (error) throw error;

    // Pre-fill every day with 0 so missing days are explicit
    const grouped = {};
    for (let i = 0; i < days; i++) grouped[shiftDateStr(from, i)] = 0;
    for (const log of data || []) {
      const cal = parseFloat(log.calories);
      if (log.log_date in grouped && Number.isFinite(cal)) grouped[log.log_date] += cal;
    }

    cache.set(cacheKey, grouped, SUMMARY_TTL_SECONDS);

    res.json({ success: true, summary: grouped });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ── Search food DB (static list) ─────────────────────────────────────────────
const FOOD_DB = [
  { name: 'Dry Dog Food (Standard)', species: 'dog', calories_per_100g: 350, protein: 25, fat: 12, carbs: 40 },
  { name: 'Wet Dog Food', species: 'dog', calories_per_100g: 85, protein: 8, fat: 5, carbs: 4 },
  { name: 'Dry Cat Food', species: 'cat', calories_per_100g: 380, protein: 32, fat: 14, carbs: 35 },
  { name: 'Wet Cat Food', species: 'cat', calories_per_100g: 90, protein: 10, fat: 5, carbs: 3 },
  { name: 'Tuna in Water', species: 'cat', calories_per_100g: 116, protein: 26, fat: 0.8, carbs: 0 },
  { name: 'Chicken (cooked)', species: 'both', calories_per_100g: 165, protein: 31, fat: 3.6, carbs: 0 },
  { name: 'Salmon (cooked)', species: 'both', calories_per_100g: 208, protein: 20, fat: 13, carbs: 0 },
  { name: 'Brown Rice', species: 'dog', calories_per_100g: 112, protein: 2.6, fat: 0.9, carbs: 23 },
  { name: 'Sweet Potato', species: 'dog', calories_per_100g: 86, protein: 1.6, fat: 0.1, carbs: 20 },
  { name: 'Eggs', species: 'both', calories_per_100g: 155, protein: 13, fat: 11, carbs: 1.1 },
  { name: 'Beef (lean, cooked)', species: 'both', calories_per_100g: 250, protein: 26, fat: 15, carbs: 0 },
];

// Query: ?q=<text> &species=cat|dog
const searchFood = async (req, res) => {
  const q = req.query.q ? String(req.query.q).toLowerCase() : '';
  const species = req.query.species ? String(req.query.species).toLowerCase() : '';
  const results = FOOD_DB.filter(f =>
    (!q || f.name.toLowerCase().includes(q)) &&
    (!species || f.species === 'both' || f.species === species)
  );
  res.json({ success: true, foods: results });
};

module.exports = { addLog, deleteLog, getLogs, getCalorieSummary, searchFood };
