const router = require('express').Router();
const { verifyToken, authorizeRoles } = require('../middleware/auth');
const { getHealthOverview } = require('../controllers/adminController');

// All admin routes require authentication + admin role
router.use(verifyToken, authorizeRoles('admin'));

router.get('/health-overview', getHealthOverview);

module.exports = router;
