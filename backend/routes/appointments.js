const express = require('express');
const router = express.Router();
const { createAppointment, getAppointments, updateAppointment, getVets } = require('../controllers/appointmentController');
const { verifyToken, authorizeRoles } = require('../middleware/auth');

router.use(verifyToken);
router.get('/vets', getVets);
router.get('/', getAppointments);
router.post('/', createAppointment);
router.patch('/:id', updateAppointment);

module.exports = router;
