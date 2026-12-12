const express = require('express');
const router = express.Router();
const {
  getRescuers,
  createReport,
  getReports,
  getReportStats,
  getReport,
  trackReport,
  updateReportStatus,
  assignReport,
  addReportNote,
} = require('../controllers/reportController');
const { verifyToken, authorizeRoles } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { reportLimiter } = require('../middleware/rateLimits');
const { uuidParam } = require('../utils/validation');

router.use(verifyToken);
router.param('id', uuidParam('Report not found'));
router.get('/', getReports);
// Static paths must come before /:id
router.get('/stats', getReportStats);
router.get('/rescuers', authorizeRoles('admin'), getRescuers);
router.get('/track/:report_number', trackReport);
router.get('/:id', getReport);
router.post('/', reportLimiter, upload.single('image'), createReport);
router.patch('/:id/status', authorizeRoles('admin', 'ngo'), updateReportStatus);
router.post('/:id/assign', authorizeRoles('admin', 'ngo'), assignReport);
router.post('/:id/notes', addReportNote);

module.exports = router;
