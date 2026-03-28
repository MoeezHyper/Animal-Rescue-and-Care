const supabase = require('../config/supabase');
const { uploadFile } = require('../utils/storageUpload');
const axios = require('axios');

// Upload veterinary document and run OCR
const uploadRecord = async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded' });

    const { pet_id, record_type, vet_name, visit_date } = req.body;

    // Upload to Supabase Storage
    const cloudResult = await uploadFile(req.file.buffer, 'medical-records', req.file.mimetype);
    const document_url = cloudResult.secure_url;

    // Send to Flask OCR service
    let extracted_text = '';
    let structured_data = {};
    try {
      const formData = new FormData();
      const blob = new Blob([req.file.buffer], { type: req.file.mimetype });
      formData.append('file', blob, req.file.originalname);
      const ocrResponse = await axios.post(`${process.env.FLASK_AI_URL}/ocr/extract`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 30000,
      });
      extracted_text = ocrResponse.data.text || '';
      structured_data = ocrResponse.data.structured || {};
    } catch (ocrErr) {
      console.warn('OCR service unavailable:', ocrErr.message);
    }

    const { data, error } = await supabase.from('medical_records')
      .insert({ pet_id, user_id: req.user.id, record_type, document_url, extracted_text, structured_data, vet_name, visit_date })
      .select('*').single();
    if (error) throw error;
    res.status(201).json({ success: true, record: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// Get medical records for a pet
const getRecords = async (req, res) => {
  try {
    const { pet_id } = req.params;
    const { data, error } = await supabase.from('medical_records')
      .select('*').eq('pet_id', pet_id).order('visit_date', { ascending: false });
    if (error) throw error;
    res.json({ success: true, records: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = { uploadRecord, getRecords };
