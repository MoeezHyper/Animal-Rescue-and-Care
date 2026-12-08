const express = require('express');
const router = express.Router();
const {
  addVaccination,
  updateVaccination,
  deleteVaccination,
  getVaccinationRecord,
  getVaccinations,
  getSchedule,
  getSuggestion,
  getUpcomingVaccinations,
} = require('../controllers/vaccinationController');
const { verifyToken } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { uuidParam } = require('../utils/validation');

router.use(verifyToken);
router.param('id', uuidParam('Vaccination record not found'));
router.param('pet_id', uuidParam('Pet not found'));

// Fixed paths first so they are never captured by /:pet_id.
router.get('/upcoming', getUpcomingVaccinations);
router.get('/record/:id', getVaccinationRecord);
router.patch('/record/:id', upload.single('certificate'), updateVaccination);
router.delete('/record/:id', deleteVaccination);
router.post('/', upload.single('certificate'), addVaccination);

router.get('/:pet_id/schedule', getSchedule);
router.get('/:pet_id/suggest', getSuggestion);
router.get('/:pet_id', getVaccinations);

module.exports = router;
