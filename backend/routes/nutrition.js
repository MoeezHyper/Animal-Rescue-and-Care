const express = require('express');
const router = express.Router();
const { addLog, deleteLog, getLogs, getCalorieSummary, searchFood } = require('../controllers/nutritionController');
const { verifyToken } = require('../middleware/auth');
const { uuidParam } = require('../utils/validation');

router.use(verifyToken);
router.param('id', uuidParam('Log not found'));
router.param('pet_id', uuidParam('Pet not found'));
router.get('/foods', searchFood);
router.delete('/log/:id', deleteLog);
router.get('/:pet_id', getLogs);
router.get('/:pet_id/summary', getCalorieSummary);
router.post('/', addLog);

module.exports = router;
