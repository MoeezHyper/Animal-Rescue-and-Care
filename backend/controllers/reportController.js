const supabase = require('../config/supabase');
const { uploadFile } = require('../utils/storageUpload');

// Create a street animal report
const createReport = async (req, res) => {
  try {
    const { species, description, latitude, longitude, address } = req.body;
    let image_url = null;

    if (req.file) {
      const result = await uploadFile(req.file.buffer, 'reports', req.file.mimetype);
      image_url = result.secure_url;
    }

    const { data, error } = await supabase.from('street_reports')
      .insert({ reporter_id: req.user.id, species, description, latitude, longitude, address, image_url })
      .select('*').single();
    if (error) throw error;
    res.status(201).json({ success: true, report: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Get all reports (admin/ngo) or only own reports
const getReports = async (req, res) => {
  try {
    let query = supabase.from('street_reports').select('*, users(name, email)').order('created_at', { ascending: false });
    if (req.user.role === 'user') query = query.eq('reporter_id', req.user.id);
    const { data, error } = await query;
    if (error) throw error;
    res.json({ success: true, reports: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Get single report
const getReport = async (req, res) => {
  try {
    const { data, error } = await supabase.from('street_reports')
      .select('*, users(name, email)').eq('id', req.params.id).single();
    if (error) return res.status(404).json({ success: false, message: 'Report not found' });
    res.json({ success: true, report: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Update report status (admin/ngo)
const updateReportStatus = async (req, res) => {
  try {
    const { status, assigned_to } = req.body;
    const { data, error } = await supabase.from('street_reports')
      .update({ status, assigned_to, updated_at: new Date().toISOString() })
      .eq('id', req.params.id).select('*').single();
    if (error) throw error;
    res.json({ success: true, report: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = { createReport, getReports, getReport, updateReportStatus };
