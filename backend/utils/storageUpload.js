const supabase = require('../config/supabase');
const crypto = require('crypto');
const { HttpError } = require('./http');
const { bucketName, storagePathFromUrl } = require('./storagePath');

/**
 * Upload a buffer to Supabase Storage
 * @param {Buffer} buffer - file buffer
 * @param {string} folder - Storage folder prefix
 * @param {string} mimetype - mime type of the file
 * @returns {Promise<object>} Object containing secure_url and public_id
 * @throws {HttpError} 502 when storage rejects or cannot be reached
 */
const uploadFile = async (buffer, folder = 'misc', mimetype = 'application/octet-stream') => {
  const fileName = `${folder}/${Date.now()}-${crypto.randomUUID()}`;
  const bucket = bucketName();

  let error;
  try {
    ({ error } = await supabase.storage
      .from(bucket)
      .upload(fileName, buffer, { contentType: mimetype }));
  } catch (err) {
    error = err;
  }
  if (error) {
    console.error(`Storage upload to ${bucket}/${folder} failed:`, error.message || error);
    const e = new HttpError(502, 'Could not save the uploaded file. Please try again.');
    e.expose = true; // safe, explicit message even though it is a 5xx
    e.cause = error;
    throw e;
  }

  const { data: urlData } = supabase.storage
    .from(bucket)
    .getPublicUrl(fileName);

  // Same shape as the old Cloudinary response so callers didn't need to change.
  return { secure_url: urlData.publicUrl, public_id: fileName };
};

/**
 * Delete a file from Supabase Storage by public_id (path inside the bucket).
 */
const deleteFile = async (publicId) => {
  const { data, error } = await supabase.storage
    .from(bucketName())
    .remove([publicId]);

  if (error) throw error;
  return data;
};

/**
 * Best-effort removal of a stored file by its public URL. Never throws — a
 * leftover file is not worth failing a request over. Await it when the
 * response should only go out after the file is gone.
 */
const removeStoredFile = async (url, { prefix, label = 'Storage' } = {}) => {
  const path = storagePathFromUrl(url, { prefix });
  if (!path) return;
  try {
    await deleteFile(path);
  } catch (e) {
    console.warn(`${label} cleanup failed:`, e?.message || e);
  }
};

module.exports = { uploadFile, deleteFile, storagePathFromUrl, removeStoredFile };
