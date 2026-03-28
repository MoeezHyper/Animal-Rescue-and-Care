const express = require('express');
const router = express.Router();
const { getListings, getMyListings, createListing, submitRequest, getRequests, updateRequestStatus } = require('../controllers/adoptionController');
const { verifyToken } = require('../middleware/auth');
const upload = require('../middleware/upload');

router.use(verifyToken);
router.get('/', getListings);
router.get('/mine', getMyListings);
router.post('/', upload.array('images', 5), createListing);
router.post('/request', submitRequest);
router.get('/:listing_id/requests', getRequests);
router.patch('/request/:id', updateRequestStatus);

module.exports = router;
