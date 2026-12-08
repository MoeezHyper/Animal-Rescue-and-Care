const express = require('express');
const router = express.Router();
const {
  createDonation,
  listCampaigns,
  getCampaign,
  createCampaign,
  updateCampaign,
  addUtilization,
  getMyDonations,
  getReceipt,
  getAllDonations,
  getDonors,
  getDonationStats,
} = require('../controllers/donationController');
const { verifyToken, authorizeRoles } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { donationLimiter } = require('../middleware/rateLimits');

const staffOnly = authorizeRoles('admin', 'ngo');

router.use(verifyToken);

// Static paths must come before /:id
router.get('/campaigns', listCampaigns);
router.post('/campaigns', staffOnly, upload.single('image'), createCampaign);
router.get('/campaigns/:id', getCampaign);
router.patch('/campaigns/:id', staffOnly, upload.single('image'), updateCampaign);
router.post('/campaigns/:id/utilizations', staffOnly, upload.single('receipt'), addUtilization);

router.get('/mine', getMyDonations);
router.get('/donors', staffOnly, getDonors);
router.get('/stats', staffOnly, getDonationStats);

router.get('/', staffOnly, getAllDonations);
router.post('/', donationLimiter, createDonation);
router.get('/:id/receipt', getReceipt);

module.exports = router;
