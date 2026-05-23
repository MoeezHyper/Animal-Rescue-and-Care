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

    if (usersRes.error) {
      console.error("Supabase Error fetching total users:", usersRes.error);
    }
    if (petsRes.error) {
      console.error("Supabase Error fetching total pets:", petsRes.error);
    }
    if (predictionsRes.error) {
      console.error("Supabase Error fetching predictions:", predictionsRes.error);
    }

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

    // ── Most common detected conditions (separated) ────────────────────────────
    const diseaseCounts = {};
    const breedCounts = {};
    const emotionCounts = {};

    predictions.forEach((p) => {
      const result = typeof p.result === 'string' ? JSON.parse(p.result) : p.result;
      const type = p.prediction_type || "";

      if (type.startsWith("eye_disease")) {
        const disease = result?.disease || result?.predicted_class;
        if (disease && disease.toLowerCase() !== "healthy") {
          const key = disease.charAt(0).toUpperCase() + disease.slice(1);
          diseaseCounts[key] = (diseaseCounts[key] || 0) + 1;
        }
      } else if (type.startsWith("breed")) {
        const breed = result?.breed || result?.predicted_class;
        if (breed) {
          const key = breed.charAt(0).toUpperCase() + breed.slice(1);
          breedCounts[key] = (breedCounts[key] || 0) + 1;
        }
      } else if (type.startsWith("emotion")) {
        const emotion = result?.emotion || result?.predicted_class;
        if (emotion) {
          const key = emotion.charAt(0).toUpperCase() + emotion.slice(1);
          emotionCounts[key] = (emotionCounts[key] || 0) + 1;
        }
      }
    });

    const getTopList = (countsObj, limit = 5) => {
      return Object.entries(countsObj)
        .sort((a, b) => b[1] - a[1])
        .slice(0, limit)
        .map(([name, count]) => ({ name, count }));
    };

    const commonDiseases = getTopList(diseaseCounts, 5);
    const commonBreeds = getTopList(breedCounts, 5);
    const commonEmotions = getTopList(emotionCounts, 5);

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
        commonConditions: [],
        commonDiseases,
        commonBreeds,
        commonEmotions,
        predictionStats,
      },
    });
  } catch (err) {
    console.error('Health overview error:', err);
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = { getHealthOverview };
