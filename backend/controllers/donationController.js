const supabase = require('../config/supabase');

// Create donation
const createDonation = async (req, res) => {
  try {
    const { amount, currency = 'USD', purpose, payment_method, transaction_id, message, is_anonymous } = req.body;
    const { data, error } = await supabase.from('donations')
      .insert({ donor_id: req.user.id, amount, currency, purpose, payment_method, transaction_id, message, is_anonymous, status: 'completed' })
      .select('*').single();
    if (error) throw error;
    res.status(201).json({ success: true, donation: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Get all donations (admin)
const getAllDonations = async (req, res) => {
  try {
    const { data, error } = await supabase.from('donations')
      .select('*, users!donor_id(name, email)').order('created_at', { ascending: false });
    if (error) throw error;
    res.json({ success: true, donations: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Get my donations
const getMyDonations = async (req, res) => {
  try {
    const { data, error } = await supabase.from('donations')
      .select('*').eq('donor_id', req.user.id).order('created_at', { ascending: false });
    if (error) throw error;
    res.json({ success: true, donations: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Get donation stats (admin)
const getDonationStats = async (req, res) => {
  try {
    const { data, error } = await supabase.from('donations')
      .select('amount, purpose, created_at').eq('status', 'completed');
    if (error) throw error;
    const total = data.reduce((sum, d) => sum + parseFloat(d.amount), 0);
    const byPurpose = data.reduce((acc, d) => {
      acc[d.purpose || 'General'] = (acc[d.purpose || 'General'] || 0) + parseFloat(d.amount);
      return acc;
    }, {});
    res.json({ success: true, stats: { total, count: data.length, byPurpose } });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = { createDonation, getAllDonations, getMyDonations, getDonationStats };
