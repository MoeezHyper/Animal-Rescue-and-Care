const express = require('express');
const router = express.Router();
const { addLog, deleteLog, getLogs, getCalorieSummary, searchFood } = require('../controllers/nutritionController');
const { verifyToken } = require('../middleware/auth');

router.use(verifyToken);
router.get('/foods', searchFood);
router.delete('/log/:id', deleteLog);
router.get('/:pet_id', getLogs);
router.get('/:pet_id/summary', getCalorieSummary);
router.post('/', addLog);

module.exports = router;
