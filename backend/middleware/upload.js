const multer = require("multer");
const path = require("path");

const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  const allowedTypes = [
    "image/jpeg",
    "image/png",
    "image/gif",
    "image/webp",
    "audio/mpeg",
    "audio/wav",
    "audio/x-wav",
    "audio/wave",
    "audio/ogg",
    "audio/mp4",
    "audio/webm",
    "audio/m4a",
    "audio/x-m4a",
    "audio/aac",
    // Other formats phone recorders / browsers produce; ai-services decodes
    // them with librosa or its ffmpeg fallback.
    "audio/mp3",
    "audio/x-mp3",
    "audio/x-aac",
    "audio/3gpp",
    "audio/amr",
    "audio/flac",
    "audio/x-flac",
    "application/pdf",
  ];
  if (allowedTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    // app.js maps errors starting with "Unsupported file type" to a 400.
    cb(new Error(`Unsupported file type: ${file.mimetype}`), false);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 20 * 1024 * 1024 }, // 20MB max
});

module.exports = upload;
