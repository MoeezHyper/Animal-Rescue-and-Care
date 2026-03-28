const express = require('express');
const router = express.Router();
const { uploadRecord, getRecords } = require('../controllers/ocrController');
const { verifyToken } = require('../middleware/auth');
const upload = require('../middleware/upload');

router.use(verifyToken);
router.get('/:pet_id', getRecords);
router.post('/upload', upload.single('document'), uploadRecord);

module.exports = router;
