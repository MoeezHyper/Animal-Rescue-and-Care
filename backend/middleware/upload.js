const multer = require("multer");
const { HttpError } = require("../utils/http");

const MAX_FILE_MB = 20;

const storage = multer.memoryStorage();

// React Native on iOS replaces the type the app sends with Apple's own name for
// the file, so a .wav always arrives as audio/vnd.wave there.
const TYPE_ALIASES = { "audio/vnd.wave": "audio/wav" };

const fileFilter = (req, file, cb) => {
  file.mimetype = TYPE_ALIASES[file.mimetype] || file.mimetype;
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
    // HttpError → 400 with this message from the global error handler.
    cb(new HttpError(400, `Unsupported file type: ${file.mimetype}`), false);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: MAX_FILE_MB * 1024 * 1024,
    files: 10, // per request; routes set their own lower caps
    fields: 50,
    fieldSize: 1024 * 1024, // 1 MB per text field
  },
});

module.exports = upload;
module.exports.MAX_FILE_MB = MAX_FILE_MB;
