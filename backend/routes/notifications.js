const express = require('express');
const router = express.Router();
const { getNotifications } = require('../controllers/notificationController');
const { getReadState, putReadState } = require('../controllers/notificationReadController');
const { verifyToken } = require('../middleware/auth');
const { readStateLimiter } = require('../middleware/rateLimits');

router.use(verifyToken);

// The caller's in-app notifications feed (derived from existing tables).
router.get('/', getNotifications);

// The caller's inbox read state, shared across their devices (migration 005;
// answers { supported: false } before it).
router.get('/read-state', getReadState);
router.put('/read-state', readStateLimiter, putReadState);

module.exports = router;
