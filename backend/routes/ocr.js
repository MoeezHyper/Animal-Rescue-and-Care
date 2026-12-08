const express = require('express');
const router = express.Router();
const {
  uploadRecord,
  listRecords,
  getRecords,
  getRecord,
  updateRecord,
  reprocessRecord,
  deleteRecord,
} = require('../controllers/ocrController');
const { verifyToken } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { ocrLimiter } = require('../middleware/rateLimits');
const { uuidParam } = require('../utils/validation');

router.use(verifyToken);
router.param('id', uuidParam('Record not found'));
router.param('pet_id', uuidParam('Pet not found'));

router.get('/', listRecords); // ?pet_id= optional
router.post('/upload', ocrLimiter, upload.single('document'), uploadRecord);

// /record/:id routes must come before /:pet_id.
router.get('/record/:id', getRecord);
router.patch('/record/:id', updateRecord);
router.post('/record/:id/reprocess', ocrLimiter, reprocessRecord);
router.delete('/record/:id', deleteRecord);

router.get('/:pet_id', getRecords);

module.exports = router;
