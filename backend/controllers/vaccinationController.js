const supabase = require('../config/supabase');

// Add vaccination record
const addVaccination = async (req, res) => {
  try {
    const { pet_id, vaccine_name, administered_date, next_due_date, batch_number, notes } = req.body;
    const { data, error } = await supabase.from('vaccinations')
      .insert({ pet_id, vaccine_name, administered_date, next_due_date, vet_id: req.user.id, batch_number, notes })
      .select('*').single();
    if (error) throw error;
    res.status(201).json({ success: true, vaccination: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Get vaccinations for a pet
const getVaccinations = async (req, res) => {
  try {
    const { pet_id } = req.params;
    const { data, error } = await supabase.from('vaccinations')
      .select('*').eq('pet_id', pet_id).order('administered_date', { ascending: false });
    if (error) throw error;
    res.json({ success: true, vaccinations: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Get upcoming vaccinations for current user's pets
const getUpcomingVaccinations = async (req, res) => {
  try {
    const { data: pets } = await supabase.from('pets').select('id').eq('owner_id', req.user.id);
    const petIds = pets.map(p => p.id);
    const today = new Date().toISOString().split('T')[0];
    const { data, error } = await supabase.from('vaccinations')
      .select('*, pets(name)').in('pet_id', petIds)
      .gte('next_due_date', today).order('next_due_date', { ascending: true });
    if (error) throw error;
    res.json({ success: true, vaccinations: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = { addVaccination, getVaccinations, getUpcomingVaccinations };
