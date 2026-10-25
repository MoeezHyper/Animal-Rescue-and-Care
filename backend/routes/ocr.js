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

router.use(verifyToken);

router.get('/', listRecords); // ?pet_id= optional
router.post('/upload', upload.single('document'), uploadRecord);

// /record/:id routes must come before /:pet_id.
router.get('/record/:id', getRecord);
router.patch('/record/:id', updateRecord);
router.post('/record/:id/reprocess', reprocessRecord);
router.delete('/record/:id', deleteRecord);

router.get('/:pet_id', getRecords);

module.exports = router;
