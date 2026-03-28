const express = require('express');
const router = express.Router();
const { createReport, getReports, getReport, updateReportStatus } = require('../controllers/reportController');
const { verifyToken, authorizeRoles } = require('../middleware/auth');
const upload = require('../middleware/upload');

router.use(verifyToken);
router.get('/', getReports);
router.get('/:id', getReport);
router.post('/', upload.single('image'), createReport);
router.patch('/:id/status', authorizeRoles('admin', 'ngo'), updateReportStatus);

module.exports = router;
