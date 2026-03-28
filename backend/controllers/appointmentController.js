const supabase = require('../config/supabase');

// Book an appointment
const createAppointment = async (req, res) => {
  try {
    const { pet_id, vet_id, appointment_date, duration_minutes, reason } = req.body;
    const { data, error } = await supabase.from('appointments')
      .insert({ pet_id, owner_id: req.user.id, vet_id, appointment_date, duration_minutes, reason })
      .select('*, pets(name), users!vet_id(name, email)').single();
    if (error) throw error;
    res.status(201).json({ success: true, appointment: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Get appointments (owner sees their own; vet sees assigned; admin sees all)
const getAppointments = async (req, res) => {
  try {
    let query = supabase.from('appointments')
      .select('*, pets(name, species), users!owner_id(name, email), users!vet_id(name, email)')
      .order('appointment_date', { ascending: true });
    if (req.user.role === 'user') query = query.eq('owner_id', req.user.id);
    else if (req.user.role === 'vet') query = query.eq('vet_id', req.user.id);
    const { data, error } = await query;
    if (error) throw error;
    res.json({ success: true, appointments: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Update appointment status
const updateAppointment = async (req, res) => {
  try {
    const { status, notes } = req.body;
    const { data, error } = await supabase.from('appointments')
      .update({ status, notes }).eq('id', req.params.id).select('*').single();
    if (error) throw error;
    res.json({ success: true, appointment: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Get list of vets for booking
const getVets = async (req, res) => {
  try {
    const { data, error } = await supabase.from('users')
      .select('id, name, email, avatar_url').eq('role', 'vet');
    if (error) throw error;
    res.json({ success: true, vets: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = { createAppointment, getAppointments, updateAppointment, getVets };
