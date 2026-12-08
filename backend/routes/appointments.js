const express = require('express');
const router = express.Router();
const {
  createAppointment, getAppointments, getAppointment, updateAppointment, getHistory, getVets,
} = require('../controllers/appointmentController');
const { verifyToken } = require('../middleware/auth');
const { uuidParam } = require('../utils/validation');

router.use(verifyToken);
router.param('id', uuidParam('Appointment not found'));
// Fixed paths before '/:id'
router.get('/vets', getVets);
router.get('/history', getHistory);
router.get('/', getAppointments);
router.post('/', createAppointment);
router.get('/:id', getAppointment);
router.patch('/:id', updateAppointment);

module.exports = router;
