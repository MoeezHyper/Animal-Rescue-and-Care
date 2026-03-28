const supabase = require('../config/supabase');
const crypto = require('crypto');

/**
 * Upload a buffer to Supabase Storage
 * @param {Buffer} buffer - file buffer
 * @param {string} folder - Storage folder prefix
 * @param {string} mimetype - mime type of the file
 * @returns {Promise<object>} Object containing secure_url and public_id
 */
const uploadFile = async (buffer, folder = 'misc', mimetype = 'application/octet-stream') => {
  const fileName = `${folder}/${Date.now()}-${crypto.randomUUID()}`;
  const bucketName = process.env.SUPABASE_BUCKET || 'animal-rescue';
  
  const { data, error } = await supabase.storage
    .from(bucketName)
    .upload(fileName, buffer, { contentType: mimetype });
    
  if (error) throw error;
  
  const { data: urlData } = supabase.storage
    .from(bucketName)
    .getPublicUrl(fileName);
    
  // Return an object that matches the old Cloudinary response structure to minimize refactoring upstream
  return { secure_url: urlData.publicUrl, public_id: fileName };
};

/**
 * Delete a file from Supabase Storage by public_id (filename)
 */
const deleteFile = async (publicId) => {
  const bucketName = process.env.SUPABASE_BUCKET || 'animal-rescue';
  const { data, error } = await supabase.storage
    .from(bucketName)
    .remove([publicId]);
    
  if (error) throw error;
  return data;
};

module.exports = { uploadFile, deleteFile };
