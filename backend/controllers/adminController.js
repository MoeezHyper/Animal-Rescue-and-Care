const supabase = require('../config/supabase');

/**
 * GET /api/admin/health-overview
 * Aggregates platform-wide health statistics for the admin dashboard.
 */
const getHealthOverview = async (req, res) => {
  try {
    // ── Run all independent queries in parallel ──────────────────────────────
    const [
      usersRes,
      petsRes,
      predictionsRes,
    ] = await Promise.all([
      supabase.from('users').select('id', { count: 'exact', head: true }),
      supabase.from('pets').select('id', { count: 'exact', head: true }),
      supabase.from('ai_predictions').select('*').order('created_at', { ascending: false }),
    ]);

    const totalUsers = usersRes.count || 0;
    const totalPets = petsRes.count || 0;

    const predictions = predictionsRes.data || [];
    const totalHealthChecks = predictions.length;

    // ── Critical cases: eye disease predictions with confidence >= 70% that are NOT "Healthy" ──
    const criticalCases = predictions.filter((p) => {
      const isEyeDisease =
        p.prediction_type === 'eye_disease' ||
        p.prediction_type === 'eye_disease_cat' ||
        p.prediction_type === 'eye_disease_dog';
      if (!isEyeDisease) return false;

      const result = typeof p.result === 'string' ? JSON.parse(p.result) : p.result;
      const disease = (result?.disease || '').toLowerCase();
      return disease !== 'healthy' && (p.confidence || 0) >= 70;
    });

    // ── Recent uploads (last 10) ──────────────────────────────────────────────
    const recentUploads = predictions.slice(0, 10).map((p) => {
      const result = typeof p.result === 'string' ? JSON.parse(p.result) : p.result;
      return {
        id: p.id,
        prediction_type: p.prediction_type,
        confidence: p.confidence,
        result_summary: result?.disease || result?.emotion || result?.breed || result?.predicted_class || 'N/A',
        created_at: p.created_at,
        pet_id: p.pet_id,
      };
    });

    // ── Most common detected conditions ────────────────────────────────────────
    const conditionCounts = {};
    predictions.forEach((p) => {
      const result = typeof p.result === 'string' ? JSON.parse(p.result) : p.result;
      const condition =
        result?.disease || result?.emotion || result?.breed || result?.predicted_class;
      if (condition) {
        const key = condition.charAt(0).toUpperCase() + condition.slice(1);
        conditionCounts[key] = (conditionCounts[key] || 0) + 1;
      }
    });

    const commonConditions = Object.entries(conditionCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([condition, count]) => ({ condition, count }));

    // ── AI Prediction Statistics by type ────────────────────────────────────────
    const typeCounts = {};
    let totalConfidence = 0;
    let confCount = 0;
    predictions.forEach((p) => {
      const type = p.prediction_type || 'unknown';
      typeCounts[type] = (typeCounts[type] || 0) + 1;
      if (p.confidence != null) {
        totalConfidence += p.confidence;
        confCount += 1;
      }
    });

    const predictionStats = {
      byType: Object.entries(typeCounts).map(([type, count]) => ({ type, count })),
      avgConfidence: confCount > 0 ? +(totalConfidence / confCount).toFixed(1) : 0,
      total: totalHealthChecks,
    };

    res.json({
      success: true,
      overview: {
        totalUsers,
        totalPets,
        totalHealthChecks,
        criticalCases: criticalCases.length,
        recentUploads,
        commonConditions,
        predictionStats,
      },
    });
  } catch (err) {
    console.error('Health overview error:', err);
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = { getHealthOverview };
