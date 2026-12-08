const express = require('express');
const router = express.Router();
const {
  listVets, getVet, getSlots,
  getMyProfile, updateMyProfile, getMyAvailability, updateMyAvailability,
} = require('../controllers/vetController');
const { verifyToken, authorizeRoles } = require('../middleware/auth');
const { uuidParam } = require('../utils/validation');

router.use(verifyToken);
router.param('id', uuidParam('Vet not found'));

// Vet self-management — must come before '/:id'
router.get('/me/profile', authorizeRoles('vet'), getMyProfile);
router.put('/me/profile', authorizeRoles('vet'), updateMyProfile);
router.get('/me/availability', authorizeRoles('vet'), getMyAvailability);
router.put('/me/availability', authorizeRoles('vet'), updateMyAvailability);

// Public (any signed-in user)
router.get('/', listVets);
router.get('/:id/slots', getSlots);
router.get('/:id', getVet);

module.exports = router;
