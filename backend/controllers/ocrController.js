const axios = require('axios');
const supabase = require('../config/supabase');
const { uploadFile, removeStoredFile } = require('../utils/storageUpload');
const { storagePathFromUrl } = require('../utils/storagePath');
const { canAccessPet, requirePetAccess, pick } = require('../utils/access');
const { handleError } = require('../utils/http');
const { isUuid, isValidDate, cleanText } = require('../utils/validation');
const flask = require('../services/flaskClient');
const device = require('../utils/deviceResults');
const clientScan = require('../utils/clientScan');
const { knownCountry, isMonthFirst } = require('../utils/region');

const OCR_TIMEOUT_MS = 120000; // multi-page PDFs can take a while on CPU
const DOWNLOAD_TIMEOUT_MS = 30000;
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

const RECORD_SELECT = '*, pet:pets(id, name, species, breed)';
// Flask errors that mean the file itself is unusable (don't store it).
const INVALID_FILE_ERRORS = ['invalid_input', 'empty_file', 'no_file', 'upload_too_large'];

// FormData sends missing values as "null"/"undefined" strings.
const normalizeId = (raw) => {
  if (raw === undefined || raw === null) return null;
  const value = String(raw).trim();
  return isUuid(value) ? value : null;
};

/**
 * Send a document to the Flask OCR service. Returns { ok: true, data } or
 * { ok: false, status, error, code, message }. Never throws.
 * opts.dateOrder 'mdy' reads 03/04/2026 as 4 March (US); anything else keeps
 * the default day-first reading and sends no extra field.
 */
const runOcr = async (buffer, mimetype, filename, { dateOrder } = {}) => {
  let err;
  try {
    const data = await flask.postFile('/ocr/extract', buffer, {
      mimetype,
      filename: filename || 'document',
      timeout: OCR_TIMEOUT_MS,
      ...(dateOrder === 'mdy' ? { fields: { date_order: 'mdy' } } : {}),
    });
    return { ok: true, data: data && typeof data === 'object' ? data : {} };
  } catch (e) {
    err = e;
  }
  const data = err?.response?.data;
  if (data && typeof data === 'object' && data.error) {
    return {
      ok: false,
      status: err.response.status,
      error: data.error,
      code: data.code || String(data.error).toUpperCase(),
      message: data.message || 'OCR failed.',
    };
  }
  if (flask.isTimeout(err)) {
    return {
      ok: false,
      status: 504,
      error: 'inference_timeout',
      code: 'INFERENCE_TIMEOUT',
      message: 'Text extraction timed out. You can retry later.',
    };
  }
  console.error('OCR service call failed:', err?.code || err?.response?.status || '', err?.message);
  return {
    ok: false,
    status: flask.isUnreachable(err) ? 503 : 502,
    error: 'ai_service_unavailable',
    code: 'AI_SERVICE_UNAVAILABLE',
    message: 'Text extraction service is unavailable. You can retry later.',
  };
};

// OCR done on the phone is marked engine:'device' (server OCR carries no engine key).
const engineMark = (ocr) => (ocr.engine ? { engine: ocr.engine } : {});

/** Map an OCR result to the medical_records columns it fills. */
const ocrFields = (ocr) => {
  if (!ocr.ok) return { ocr_status: 'failed' };
  const structured = ocr.data.structured && typeof ocr.data.structured === 'object' ? ocr.data.structured : {};
  return {
    extracted_text: ocr.data.text || '',
    structured_data: {
      ...structured,
      _meta: { confidence: ocr.data.confidence ?? null, pages: ocr.data.pages ?? null, ...engineMark(ocr) },
    },
    summary: ocr.data.summary || null,
    ocr_status: 'completed',
  };
};

const ocrInfo = (ocr) => (ocr.ok
  ? { status: 'completed', confidence: ocr.data.confidence ?? null, pages: ocr.data.pages ?? null, ...engineMark(ocr) }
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
  if (!isUuid(id)) {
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
        const { data: pet, error: petErr } = await supabase
          .from('pets').select('owner_id').eq('id', record.pet_id).maybeSingle();
        if (petErr) throw petErr;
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

/**
 * OCR the app already ran on the phone: optional multipart text field
 * `device_ocr` (JSON) holding the /ocr/extract payload, or a device failure
 * { error: 'no_text' | 'invalid_input', message }. Returns undefined when
 * absent, otherwise the same { ok, ... } shape runOcr() returns.
 * Throws DeviceResultError when invalid.
 */
const readDeviceOcr = (req) => {
  const raw = device.parseDeviceField(req.body?.device_ocr, 'device_ocr');
  if (raw === undefined) return undefined;
  const ocr = device.validateOcr(raw);
  return ocr.ok ? { ok: true, data: ocr.data, engine: device.DEVICE_ENGINE } : ocr;
};

/** OCR info for a record saved earlier (a duplicate upload answers with this). */
const ocrInfoFromRecord = (record) => {
  if (record.ocr_status === 'failed') return { status: 'failed' };
  const meta = record.structured_data?._meta || {};
  return {
    status: 'completed',
    confidence: meta.confidence ?? null,
    pages: meta.pages ?? null,
    ...(meta.engine ? { engine: meta.engine } : {}),
  };
};

/** The user's record uploaded earlier with this client_scan_id, or null. */
/** Date order for scanned dates: 'mdy' only where the viewer's country writes month first. */
const ocrDateOrder = (req) => (isMonthFirst(knownCountry(req)) ? 'mdy' : 'dmy');

const findRecordByClientScanId = async (userId, clientScanId) => {
  const { data, error } = await supabase.from('medical_records')
    .select(RECORD_SELECT)
    .eq('user_id', userId)
    .eq('structured_data->_meta->>client_scan_id', clientScanId)
    .order('created_at', { ascending: true })
    .limit(1);
  if (error) throw error;
  return data?.[0] || null;
};

// POST /api/ocr/upload - upload a vet report (image/PDF), OCR it, save the record.
// With `device_ocr` the Flask call is skipped and the phone's OCR is stored.
// An optional `client_scan_id` (UUID) makes the upload idempotent per user:
// re-sending it returns the record saved the first time (utils/clientScan.js).
const uploadRecord = async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded' });

    let deviceOcr;
    try {
      deviceOcr = readDeviceOcr(req);
    } catch (err) {
      if (err instanceof device.DeviceResultError) {
        return res.status(400).json(device.invalidDeviceBody('device_ocr', err));
      }
      throw err;
    }

    let clientScanId;
    try {
      clientScanId = clientScan.parseClientScanId(req.body?.client_scan_id);
    } catch (err) {
      if (err instanceof clientScan.ClientScanIdError) {
        return res.status(400).json(clientScan.invalidClientScanBody(err));
      }
      throw err;
    }

    if (!clientScanId) return await saveUploadedRecord(req, res, deviceOcr, null);
    return await clientScan.withScanLock(`ocr:${req.user.id}:${clientScanId}`, async () => {
      const existing = await findRecordByClientScanId(req.user.id, clientScanId);
      if (existing) {
        return res.status(200).json({ success: true, record: existing, ocr: ocrInfoFromRecord(existing), duplicate: true });
      }
      return saveUploadedRecord(req, res, deviceOcr, clientScanId);
    });
  } catch (err) {
    handleError(res, err, 'uploadRecord');
  }
};

const saveUploadedRecord = async (req, res, deviceOcr, clientScanId) => {
  const pet_id = normalizeId(req.body?.pet_id);
  if (pet_id && !(await requirePetAccess(pet_id, req.user, res))) return undefined;

  const visitDateInput = cleanText(req.body.visit_date, 10);
  if (visitDateInput && !isValidDate(visitDateInput)) {
    return res.status(400).json({ success: false, message: 'visit_date must be YYYY-MM-DD' });
  }

  // OCR first, so an unreadable/corrupt file is rejected without being stored.
  const ocr = deviceOcr || await runOcr(req.file.buffer, req.file.mimetype, req.file.originalname, { dateOrder: ocrDateOrder(req) });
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
  if (clientScanId) {
    // Kept with the OCR metadata so a retried upload finds this record.
    const structured = row.structured_data || {};
    row.structured_data = { ...structured, _meta: { ...(structured._meta || {}), client_scan_id: clientScanId } };
  }

  const { data, error } = await supabase.from('medical_records')
    .insert(row).select(RECORD_SELECT).single();
  if (error) {
    removeStoredFile(row.document_url, { prefix: 'medical-records/', label: 'Medical record file' });
    throw error;
  }
  return res.status(201).json({ success: true, record: data, ocr: ocrInfo(ocr) });
};

// GET /api/ocr?pet_id= - my records (uploaded by me or for my pets), newest visit first.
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
    handleError(res, err, 'listRecords');
  }
};

// GET /api/ocr/:pet_id - records for one pet (kept for backwards compatibility).
const getRecords = async (req, res) => {
  try {
    const { pet_id } = req.params;
    if (!isUuid(pet_id)) return res.status(404).json({ success: false, message: 'Pet not found' });
    if (!(await requirePetAccess(pet_id, req.user, res))) return;
    const { data, error } = await supabase.from('medical_records')
      .select(RECORD_SELECT).eq('pet_id', pet_id)
      .order('visit_date', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(200); // same cap as listRecords
    if (error) throw error;
    res.json({ success: true, records: data || [] });
  } catch (err) {
    handleError(res, err, 'getRecords');
  }
};

// GET /api/ocr/record/:id
const getRecord = async (req, res) => {
  try {
    const record = await loadRecord(req.params.id, req.user, res);
    if (!record) return;
    res.json({ success: true, record });
  } catch (err) {
    handleError(res, err, 'getRecord');
  }
};

// PATCH /api/ocr/record/:id - user corrections.
// Optional `pet_id` moves the record to another pet the caller can access, or
// unlinks it (null / ''). Only the person who added the record (or an admin)
// may unlink it, so a pet owner can't leave someone else's upload orphaned.
const updateRecord = async (req, res) => {
  try {
    const record = await loadRecord(req.params.id, req.user, res, { write: true });
    if (!record) return;

    const body = req.body || {};
    const updates = pick(body, ['record_type', 'vet_name', 'visit_date', 'summary', 'structured_data']);
    const contentEdited = Object.keys(updates).length > 0;
    if ('pet_id' in body) {
      const raw = body.pet_id;
      const blank = raw === null || (typeof raw === 'string' && ['', 'null', 'undefined'].includes(raw.trim()));
      const newPetId = blank ? null : normalizeId(raw);
      if (!blank && !newPetId) return res.status(404).json({ success: false, message: 'Pet not found' });
      if (newPetId !== (record.pet_id || null)) {
        if (newPetId) {
          if (!(await requirePetAccess(newPetId, req.user, res))) return;
        } else if (record.user_id !== req.user.id && req.user.role !== 'admin') {
          return res.status(403).json({
            success: false,
            message: 'Only the person who added this record can remove it from a pet.',
          });
        }
        updates.pet_id = newPetId;
      }
    }
    if (Object.keys(updates).length === 0) {
      // Moving to the pet it is already on is a no-op, not an error.
      if ('pet_id' in body) return res.json({ success: true, record });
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
    // A failed OCR record that the user filled in by hand becomes 'manual'
    // (moving it to another pet alone fills nothing in).
    if (record.ocr_status === 'failed' && contentEdited) updates.ocr_status = 'manual';
    updates.updated_at = new Date().toISOString();

    const { data, error } = await supabase.from('medical_records')
      .update(updates).eq('id', record.id).select(RECORD_SELECT).single();
    if (error) throw error;
    res.json({ success: true, record: data });
  } catch (err) {
    handleError(res, err, 'updateRecord');
  }
};

/** Only fetch documents from our own Supabase Storage (no arbitrary URLs / SSRF). */
const isOwnStorageUrl = (url) => {
  const base = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  return Boolean(base) && typeof url === 'string' && url.startsWith(`${base}/storage/v1/object/`);
};

// POST /api/ocr/record/:id/reprocess - re-run OCR on the stored document.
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
        responseType: 'arraybuffer', timeout: DOWNLOAD_TIMEOUT_MS, maxContentLength: MAX_DOWNLOAD_BYTES,
      });
    } catch (dlErr) {
      console.error('OCR reprocess download failed:', dlErr.code || dlErr.response?.status || '', dlErr.message);
      return res.status(502).json({ success: false, message: 'Could not download the original document' });
    }
    const buffer = Buffer.from(fileRes.data);
    const mimetype = record.file_type || String(fileRes.headers['content-type'] || 'application/octet-stream').split(';')[0];
    const ext = mimetype === 'application/pdf' ? 'pdf' : (mimetype.split('/')[1] || 'bin');

    const ocr = await runOcr(buffer, mimetype, `document.${ext}`, { dateOrder: ocrDateOrder(req) });
    const updates = { ...ocrFields(ocr), updated_at: new Date().toISOString() };
    // Keep the upload's client_scan_id (idempotent retries) across a re-scan.
    const keptScanId = record.structured_data?._meta?.client_scan_id;
    if (keptScanId && updates.structured_data) {
      updates.structured_data._meta = { ...updates.structured_data._meta, client_scan_id: keptScanId };
    }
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
    handleError(res, err, 'reprocessRecord');
  }
};

// DELETE /api/ocr/record/:id
const deleteRecord = async (req, res) => {
  try {
    const record = await loadRecord(req.params.id, req.user, res, { write: true });
    if (!record) return;
    const { error } = await supabase.from('medical_records').delete().eq('id', record.id);
    if (error) throw error;
    removeStoredFile(record.document_url, { label: 'Medical record file' });
    res.json({ success: true, message: 'Record deleted' });
  } catch (err) {
    handleError(res, err, 'deleteRecord');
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
  _internal: { runOcr, ocrDateOrder, prefill, isValidDate, storagePathFromUrl, isOwnStorageUrl, ocrFields, ocrInfo, ocrInfoFromRecord },
};
