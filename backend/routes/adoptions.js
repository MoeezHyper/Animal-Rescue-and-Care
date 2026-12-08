const express = require('express');
const router = express.Router();
const {
  getListings, getListing, getMyListings, createListing, updateListing, deleteListing,
  applyToListing, submitRequest, getMyRequests, withdrawRequest, getRequests, updateRequestStatus,
} = require('../controllers/adoptionController');
const { verifyToken, authorizeRoles } = require('../middleware/auth');
const upload = require('../middleware/upload');

router.use(verifyToken);

// Static paths first — they would otherwise be captured by /:id.
router.get('/', getListings);
router.get('/mine', getMyListings);
router.get('/requests/mine', getMyRequests);
router.post('/', authorizeRoles('user', 'ngo', 'admin'), upload.array('images', 5), createListing);
router.post('/request', submitRequest);
router.post('/request/:id/withdraw', withdrawRequest);
router.patch('/request/:id', updateRequestStatus);

router.get('/:id/requests', getRequests);
router.post('/:id/apply', applyToListing);
router.get('/:id', getListing);
router.patch('/:id', upload.array('images', 5), updateListing);
router.delete('/:id', deleteListing);

module.exports = router;
