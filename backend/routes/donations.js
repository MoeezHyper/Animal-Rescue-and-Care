const express = require('express');
const router = express.Router();
const { createDonation, getAllDonations, getMyDonations, getDonationStats } = require('../controllers/donationController');
const { verifyToken, authorizeRoles } = require('../middleware/auth');

router.use(verifyToken);
router.get('/mine', getMyDonations);
router.get('/stats', authorizeRoles('admin'), getDonationStats);
router.get('/', authorizeRoles('admin'), getAllDonations);
router.post('/', createDonation);

module.exports = router;
