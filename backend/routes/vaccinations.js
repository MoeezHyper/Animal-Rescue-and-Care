const express = require('express');
const router = express.Router();
const { addVaccination, getVaccinations, getUpcomingVaccinations } = require('../controllers/vaccinationController');
const { verifyToken } = require('../middleware/auth');

router.use(verifyToken);
router.get('/upcoming', getUpcomingVaccinations);
router.get('/:pet_id', getVaccinations);
router.post('/', addVaccination);

module.exports = router;
