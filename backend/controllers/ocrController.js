const axios = require('axios');
const FormData = require('form-data');
const supabase = require('../config/supabase');
const { uploadFile, deleteFile } = require('../utils/storageUpload');
const { canAccessPet, requirePetAccess, pick } = require('../utils/access');

const FLASK_URL = process.env.FLASK_AI_URL || 'http://localhost:5001';
const OCR_TIMEOUT_MS = 120000; // multi-page PDFs can take a while on CPU

const RECORD_SELECT = '*, pet:pets(id, name, species, breed)';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Flask errors that mean the file itself is unusable (don't store it).
const INVALID_FILE_ERRORS = ['invalid_input', 'empty_file', 'no_file', 'upload_too_large'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// FormData sends missing values as "null"/"undefined" strings.
const normalizeId = (raw) => {
  if (raw === undefined || raw === null) return null;
  const value = String(raw).trim();
  return UUID_RE.test(value) ? value : null;
};

const cleanText = (value, max = 255) => {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (!text || text === 'null' || text === 'undefined') return null;
  return text.slice(0, max);
};

const isValidDate = (value) => {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
};

/**
 * Send a document to the Flask OCR service (same form-data pattern as
 * aiController's callFlaskAI). Returns { ok: true, data } or
 * { ok: false, status, error, code, message }.
 */
const runOcr = async (buffer, mimetype, filename) => {
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const form = new FormData();
      form.append('file', buffer, { filename: filename || 'document', contentType: mimetype });
      const response = await axios.post(`${FLASK_URL}/ocr/extract`, form, {
        headers: form.getHeaders(),
        timeout: OCR_TIMEOUT_MS,
        maxContentLength: Infinity,
        maxBodyLength: Infinity,
      });
      return { ok: true, data: response.data || {} };
    } catch (err) {
      lastError = err;
      const retry = !err.response
        && ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE'].includes(err.code)
        && attempt < 2;
      if (!retry) break;
      await sleep(800);
    }
  }
  const data = lastError?.response?.data;
  if (data && typeof data === 'object' && data.error) {
    return {
      ok: false,
      status: lastError.response.status,
      error: data.error,
      code: data.code || String(data.error).toUpperCase(),
      message: data.message || 'OCR failed.',
    };
  }
  const timedOut = lastError?.code === 'ECONNABORTED';
  return {
    ok: false,
    status: timedOut ? 504 : 502,
    error: timedOut ? 'inference_timeout' : 'ai_service_unavailable',
    code: timedOut ? 'INFERENCE_TIMEOUT' : 'AI_SERVICE_UNAVAILABLE',
    message: timedOut
      ? 'Text extraction timed out. You can retry later.'
      : 'Text extraction service is unavailable. You can retry later.',
  };
};

/** Map an OCR result to the medical_records columns it fills. */
const ocrFields = (ocr) => {
  if (!ocr.ok) return { ocr_status: 'failed' };
  const structured = ocr.data.structured && typeof ocr.data.structured === 'object' ? ocr.data.structured : {};
  return {
    extracted_text: ocr.data.text || '',
    structured_data: {
      ...structured,
      _meta: { confidence: ocr.data.confidence ?? null, pages: ocr.data.pages ?? null },
    },
    summary: ocr.data.summary || null,
    ocr_status: 'completed',
  };
};

const ocrInfo = (ocr) => (ocr.ok
  ? { status: 'completed', confidence: ocr.data.confidence ?? null, pages: ocr.data.pages ?? null }
  : { status: 'failed', error: ocr.error, code: ocr.code, message: ocr.message });

/** Prefill vet_name / visit_date from structured data when the user left them blank. */
const prefill = (row, structured) => {
  if (!structured) return row;
  const out = { ...row };
  if (!out.vet_name && structured.vet_name) out.vet_name = String(structured.vet_name).slice(0, 255);
  if (!out.visit_date && structured.visit_date && isValidDate(structured.visit_date)) {
    out.visit_date = structured.visit_date;
  }
  return out;
};

/**
 * Load a record and check the user may see it (read) or change it (write).
 * Read: uploader, or anyone with pet access (owner, admin, vet with an appointment).
 * Write: uploader, admin, or the pet's owner.
 * Sends 404 and returns null when not allowed.
 */
const loadRecord = async (id, user, res, { write = false } = {}) => {
  if (!UUID_RE.test(String(id))) {
    res.status(404).json({ success: false, message: 'Record not found' });
    return null;
  }
  const { data: record, error } = await supabase
    .from('medical_records').select(RECORD_SELECT).eq('id', id).maybeSingle();
  if (error) throw error;
  let allowed = false;
  if (record) {
    if (record.user_id === user.id || user.role === 'admin') {
      allowed = true;
    } else if (record.pet_id) {
      if (write) {
        const { data: pet } = await supabase
          .from('pets').select('owner_id').eq('id', record.pet_id).maybeSingle();
        allowed = pet?.owner_id === user.id;
      } else {
        allowed = await canAccessPet(record.pet_id, user);
      }
    }
  }
  if (!allowed) {
    res.status(404).json({ success: false, message: 'Record not found' });
    return null;
  }
  return record;
};

// POST /api/ocr/upload — upload a vet report (image/PDF), OCR it, save the record.
const uploadRecord = async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded' });

    const pet_id = normalizeId(req.body.pet_id);
    if (pet_id && !(await requirePetAccess(pet_id, req.user, res))) return;

    const visitDateInput = cleanText(req.body.visit_date, 10);
    if (visitDateInput && !isValidDate(visitDateInput)) {
      return res.status(400).json({ success: false, message: 'visit_date must be YYYY-MM-DD' });
    }

    // OCR first, so an unreadable/corrupt file is rejected without being stored.
    const ocr = await runOcr(req.file.buffer, req.file.mimetype, req.file.originalname);
    if (!ocr.ok && INVALID_FILE_ERRORS.includes(ocr.error)) {
      return res.status(ocr.status === 413 ? 413 : 400).json({
        success: false, error: ocr.error, code: ocr.code, message: ocr.message,
      });
    }
    if (!ocr.ok) console.warn('OCR failed, saving record for retry:', ocr.code, ocr.message);

    const cloudResult = await uploadFile(req.file.buffer, 'medical-records', req.file.mimetype);

    const row = prefill({
      pet_id,
      user_id: req.user.id,
      record_type: cleanText(req.body.record_type, 100) || 'Other',
      document_url: cloudResult.secure_url,
      file_type: req.file.mimetype,
      vet_name: cleanText(req.body.vet_name),
      visit_date: visitDateInput,
      ...ocrFields(ocr),
    }, ocr.ok ? ocr.data.structured : null);

    const { data, error } = await supabase.from('medical_records')
      .insert(row).select(RECORD_SELECT).single();
    if (error) throw error;
    res.status(201).json({ success: true, record: data, ocr: ocrInfo(ocr) });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// GET /api/ocr?pet_id= — my records (uploaded by me or for my pets), newest visit first.
const listRecords = async (req, res) => {
  try {
    const petId = req.query.pet_id ? normalizeId(req.query.pet_id) : null;
    if (req.query.pet_id && !petId) return res.status(404).json({ success: false, message: 'Pet not found' });

    let query = supabase.from('medical_records').select(RECORD_SELECT);
    if (petId) {
      if (!(await requirePetAccess(petId, req.user, res))) return;
      query = query.eq('pet_id', petId);
    } else {
      const { data: pets, error: petErr } = await supabase
        .from('pets').select('id').eq('owner_id', req.user.id);
      if (petErr) throw petErr;
      const ids = (pets || []).map((p) => p.id);
      query = ids.length
        ? query.or(`user_id.eq.${req.user.id},pet_id.in.(${ids.join(',')})`)
        : query.eq('user_id', req.user.id);
    }
    const { data, error } = await query
      .order('visit_date', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw error;
    res.json({ success: true, records: data || [] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// GET /api/ocr/:pet_id — records for one pet (kept for backwards compatibility).
const getRecords = async (req, res) => {
  try {
    const { pet_id } = req.params;
    if (!UUID_RE.test(pet_id)) return res.status(404).json({ success: false, message: 'Pet not found' });
    if (!(await requirePetAccess(pet_id, req.user, res))) return;
    const { data, error } = await supabase.from('medical_records')
      .select(RECORD_SELECT).eq('pet_id', pet_id)
      .order('visit_date', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false });
    if (error) throw error;
    res.json({ success: true, records: data || [] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// GET /api/ocr/record/:id
const getRecord = async (req, res) => {
  try {
    const record = await loadRecord(req.params.id, req.user, res);
    if (!record) return;
    res.json({ success: true, record });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// PATCH /api/ocr/record/:id — user corrections.
const updateRecord = async (req, res) => {
  try {
    const record = await loadRecord(req.params.id, req.user, res, { write: true });
    if (!record) return;

    const body = req.body || {};
    const updates = pick(body, ['record_type', 'vet_name', 'visit_date', 'summary', 'structured_data']);
    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ success: false, message: 'No editable fields provided' });
    }
    if ('record_type' in updates) updates.record_type = cleanText(updates.record_type, 100) || 'Other';
    if ('vet_name' in updates) updates.vet_name = cleanText(updates.vet_name);
    if ('summary' in updates) updates.summary = cleanText(updates.summary, 5000);
    if ('visit_date' in updates) {
      updates.visit_date = cleanText(updates.visit_date, 10);
      if (updates.visit_date && !isValidDate(updates.visit_date)) {
        return res.status(400).json({ success: false, message: 'visit_date must be YYYY-MM-DD' });
      }
    }
    if ('structured_data' in updates) {
      const sd = updates.structured_data;
      if (sd === null) {
        updates.structured_data = {};
      } else if (typeof sd !== 'object' || Array.isArray(sd)) {
        return res.status(400).json({ success: false, message: 'structured_data must be an object' });
      } else if (JSON.stringify(sd).length > 50000) {
        return res.status(400).json({ success: false, message: 'structured_data is too large' });
      } else {
        // Keep OCR metadata the client doesn't manage.
        const meta = record.structured_data?._meta;
        updates.structured_data = meta && !sd._meta ? { ...sd, _meta: meta } : sd;
      }
    }
    // A failed OCR record that the user filled in by hand becomes 'manual'.
    if (record.ocr_status === 'failed') updates.ocr_status = 'manual';
    updates.updated_at = new Date().toISOString();

    const { data, error } = await supabase.from('medical_records')
      .update(updates).eq('id', record.id).select(RECORD_SELECT).single();
    if (error) throw error;
    res.json({ success: true, record: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/** Only fetch documents from our own Supabase Storage (no arbitrary URLs / SSRF). */
const isOwnStorageUrl = (url) => {
  const base = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  return Boolean(base) && typeof url === 'string' && url.startsWith(`${base}/storage/v1/object/`);
};

const storagePathFromUrl = (url) => {
  const bucket = process.env.SUPABASE_BUCKET || 'animal-rescue';
  const marker = `/storage/v1/object/public/${bucket}/`;
  const idx = typeof url === 'string' ? url.indexOf(marker) : -1;
  return idx === -1 ? null : decodeURIComponent(url.slice(idx + marker.length).split('?')[0]);
};

// POST /api/ocr/record/:id/reprocess — re-run OCR on the stored document.
const reprocessRecord = async (req, res) => {
  try {
    const record = await loadRecord(req.params.id, req.user, res, { write: true });
    if (!record) return;
    if (!isOwnStorageUrl(record.document_url)) {
      return res.status(400).json({ success: false, message: 'Original document is not available for reprocessing' });
    }

    let fileRes;
    try {
      fileRes = await axios.get(record.document_url, {
        responseType: 'arraybuffer', timeout: 30000, maxContentLength: 25 * 1024 * 1024,
      });
    } catch (dlErr) {
      return res.status(502).json({ success: false, message: 'Could not download the original document' });
    }
    const buffer = Buffer.from(fileRes.data);
    const mimetype = record.file_type || fileRes.headers['content-type'] || 'application/octet-stream';
    const ext = mimetype === 'application/pdf' ? 'pdf' : (mimetype.split('/')[1] || 'bin');

    const ocr = await runOcr(buffer, mimetype, `document.${ext}`);
    const updates = { ...ocrFields(ocr), updated_at: new Date().toISOString() };
    if (!ocr.ok) {
      // Keep whatever the user entered by hand; only flag the failure.
      if (record.ocr_status === 'manual') delete updates.ocr_status;
    }
    const merged = prefill({ ...updates, vet_name: record.vet_name, visit_date: record.visit_date },
      ocr.ok ? ocr.data.structured : null);

    const { data, error } = await supabase.from('medical_records')
      .update(merged).eq('id', record.id).select(RECORD_SELECT).single();
    if (error) throw error;
    res.json({ success: ocr.ok, record: data, ocr: ocrInfo(ocr), ...(ocr.ok ? {} : { message: ocr.message }) });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// DELETE /api/ocr/record/:id
const deleteRecord = async (req, res) => {
  try {
    const record = await loadRecord(req.params.id, req.user, res, { write: true });
    if (!record) return;
    const { error } = await supabase.from('medical_records').delete().eq('id', record.id);
    if (error) throw error;
    const path = storagePathFromUrl(record.document_url);
    if (path) {
      deleteFile(path).catch((e) => console.warn('Medical record file cleanup failed:', e.message));
    }
    res.json({ success: true, message: 'Record deleted' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = {
  uploadRecord,
  listRecords,
  getRecords,
  getRecord,
  updateRecord,
  reprocessRecord,
  deleteRecord,
  // exported for tests
  _internal: { runOcr, prefill, isValidDate, storagePathFromUrl, isOwnStorageUrl },
};
