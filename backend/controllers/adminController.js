const supabase = require('../config/supabase');
const { handleError } = require('../utils/http');
const cache = require('../utils/cache');
const { TTL, keys } = require('../utils/cacheKeys');

// The trend/critical-case analysis only looks at the most recent predictions
// so the endpoint stays fast as the table grows. Totals use exact counts.
const ANALYSIS_WINDOW = 2000;
const RECENT_UPLOADS_LIMIT = 50;

const PREDICTION_TYPES = [
  'emotion', 'emotion_cat', 'emotion_dog',
  'eye_disease', 'eye_disease_cat', 'eye_disease_dog',
  'breed', 'breed_cat', 'breed_dog',
];

// `result` is JSONB, but older rows may hold a JSON string (or garbage).
const parseResult = (raw) => {
  if (raw == null) return null;
  if (typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
};

const toNumber = (value) => {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const capitalize = (s) => {
  const str = String(s).trim();
  return str ? str.charAt(0).toUpperCase() + str.slice(1) : str;
};

// `failed` collects errors so a partial (degraded) overview is not cached.
const countRows = (query, failed) =>
  query.then(({ count, error }) => {
    if (error) {
      console.error('Supabase count error:', error);
      failed.push(error);
      return 0;
    }
    return count || 0;
  });

/**
 * GET /api/admin/health-overview
 * Aggregates platform-wide health statistics for the admin dashboard.
 */
const getHealthOverview = async (req, res) => {
  try {
    // Platform-wide and identical for every admin: one copy, refreshed every 30 s
    // (it scans the latest 2000 predictions, so it's worth not repeating).
    const { overview, complete } = await cache.getOrLoad(keys.adminOverview(), TTL.ADMIN, buildHealthOverview);
    // A query failed and its figures were zeroed: answer, but don't keep it.
    if (!complete) cache.invalidate(keys.adminOverview());
    res.json({ success: true, overview });
  } catch (err) {
    handleError(res, err, 'getHealthOverview');
  }
};

const buildHealthOverview = async () => {
  const failed = [];
  // ── Run all independent queries in parallel ──────────────────────────────
  const [totalUsers, totalPets, totalHealthChecks, typeCountList, predictionsRes] =
    await Promise.all([
      countRows(supabase.from('users').select('id', { count: 'exact', head: true }), failed),
      countRows(supabase.from('pets').select('id', { count: 'exact', head: true }), failed),
      countRows(supabase.from('ai_predictions').select('id', { count: 'exact', head: true }), failed),
      Promise.all(
        PREDICTION_TYPES.map((type) =>
          countRows(
            supabase
              .from('ai_predictions')
              .select('id', { count: 'exact', head: true })
              .eq('prediction_type', type),
            failed,
          ).then((count) => ({ type, count })),
        ),
      ),
      supabase
        .from('ai_predictions')
        .select('id, prediction_type, confidence, result, created_at, pet_id')
        .order('created_at', { ascending: false })
        .limit(ANALYSIS_WINDOW),
    ]);

  if (predictionsRes.error) {
    console.error('Supabase Error fetching predictions:', predictionsRes.error);
    failed.push(predictionsRes.error);
  }

  const predictions = (predictionsRes.data || []).map((p) => ({
    ...p,
    confidence: toNumber(p.confidence),
    result: parseResult(p.result),
  }));

  // ── Critical cases: eye disease predictions >= 70% that are NOT "Healthy" ─
  const criticalCases = predictions.filter((p) => {
    if (!(p.prediction_type || '').startsWith('eye_disease')) return false;
    const disease = String(p.result?.disease || p.result?.predicted_class || '').toLowerCase();
    return disease && disease !== 'healthy' && (p.confidence || 0) >= 70;
  }).length;

  // ── Recent uploads ───────────────────────────────────────────────────────
  const recentUploads = predictions.slice(0, RECENT_UPLOADS_LIMIT).map((p) => ({
    id: p.id,
    prediction_type: p.prediction_type,
    confidence: p.confidence,
    result_summary:
      p.result?.disease || p.result?.emotion || p.result?.breed || p.result?.predicted_class || 'N/A',
    created_at: p.created_at,
    pet_id: p.pet_id,
  }));

  // ── Most common detected conditions (separated) ──────────────────────────
  const diseaseCounts = {};
  const breedCounts = {};
  const emotionCounts = {};
  const bump = (counts, name) => {
    if (!name || typeof name !== 'string') return;
    const key = capitalize(name);
    if (key) counts[key] = (counts[key] || 0) + 1;
  };

  let totalConfidence = 0;
  let confCount = 0;

  predictions.forEach((p) => {
    const type = p.prediction_type || '';
    const r = p.result;

    if (type.startsWith('eye_disease')) {
      const disease = r?.disease || r?.predicted_class;
      if (disease && String(disease).toLowerCase() !== 'healthy') bump(diseaseCounts, disease);
    } else if (type.startsWith('breed')) {
      bump(breedCounts, r?.breed || r?.predicted_class);
    } else if (type.startsWith('emotion')) {
      bump(emotionCounts, r?.emotion || r?.predicted_class);
    }

    if (p.confidence != null) {
      totalConfidence += p.confidence;
      confCount += 1;
    }
  });

  const getTopList = (countsObj, limit = 5) =>
    Object.entries(countsObj)
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([name, count]) => ({ name, count }));

  const predictionStats = {
    byType: typeCountList.filter((t) => t.count > 0),
    avgConfidence: confCount > 0 ? +(totalConfidence / confCount).toFixed(1) : 0,
    total: totalHealthChecks,
    analyzed: predictions.length,
  };

  const overview = {
    totalUsers,
    totalPets,
    totalHealthChecks,
    criticalCases,
    recentUploads,
    commonConditions: [],
    commonDiseases: getTopList(diseaseCounts),
    commonBreeds: getTopList(breedCounts),
    commonEmotions: getTopList(emotionCounts),
    predictionStats,
  };
  return { overview, complete: failed.length === 0 };
};

module.exports = { getHealthOverview };
