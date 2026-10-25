const supabase = require('../config/supabase');
const { uploadFile } = require('../utils/storageUpload');

// List all adoption listings
const getListings = async (req, res) => {
  try {
    const { data, error } = await supabase.from('adoption_listings')
      .select('*, users!posted_by(name, email)').eq('status', 'available')
      .order('created_at', { ascending: false });
    if (error) throw error;
    res.json({ success: true, listings: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// My listings
const getMyListings = async (req, res) => {
  try {
    const { data, error } = await supabase.from('adoption_listings')
      .select('*').eq('posted_by', req.user.id).order('created_at', { ascending: false });
    if (error) throw error;
    res.json({ success: true, listings: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Create listing
const createListing = async (req, res) => {
  try {
    const { pet_name, species, breed, age_years, gender, description, is_vaccinated, is_neutered } = req.body;
    let images = [];

    if (req.files && req.files.length > 0) {
      for (const file of req.files) {
        const result = await uploadFile(file.buffer, 'adoptions', file.mimetype);
        images.push(result.secure_url);
      }
    }

    const { data, error } = await supabase.from('adoption_listings')
      .insert({ posted_by: req.user.id, pet_name, species, breed, age_years, gender, description, images, is_vaccinated, is_neutered })
      .select('*').single();
    if (error) throw error;
    res.status(201).json({ success: true, listing: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Submit adoption request
const submitRequest = async (req, res) => {
  try {
    const { listing_id, message } = req.body;
    const { data, error } = await supabase.from('adoption_requests')
      .insert({ listing_id, requester_id: req.user.id, message })
      .select('*').single();
    if (error) throw error;
    res.status(201).json({ success: true, request: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Get requests for a listing (owner only)
const getRequests = async (req, res) => {
  try {
    const { data: listing } = await supabase.from('adoption_listings')
      .select('posted_by').eq('id', req.params.listing_id).maybeSingle();
    if (!listing || (listing.posted_by !== req.user.id && req.user.role !== 'admin')) {
      return res.status(404).json({ success: false, message: 'Listing not found' });
    }

    const { data, error } = await supabase.from('adoption_requests')
      .select('*, users!requester_id(name, email, avatar_url)')
      .eq('listing_id', req.params.listing_id);
    if (error) throw error;
    res.json({ success: true, requests: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Update request status
const updateRequestStatus = async (req, res) => {
  try {
    const { status } = req.body;
    if (!['pending', 'approved', 'rejected'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status' });
    }

    // Only the person who posted the listing (or an admin) can decide on a request.
    const { data: request } = await supabase.from('adoption_requests')
      .select('id, adoption_listings(posted_by)').eq('id', req.params.id).maybeSingle();
    const postedBy = request?.adoption_listings?.posted_by;
    if (!request || (postedBy !== req.user.id && req.user.role !== 'admin')) {
      return res.status(404).json({ success: false, message: 'Request not found' });
    }

    const { data, error } = await supabase.from('adoption_requests')
      .update({ status }).eq('id', req.params.id).select('*').single();
    if (error) throw error;
    res.json({ success: true, request: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = { getListings, getMyListings, createListing, submitRequest, getRequests, updateRequestStatus };
