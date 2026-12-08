const express = require('express');
const router = express.Router();
const { getMyPets, getPet, createPet, updatePet, deletePet } = require('../controllers/petController');
const { verifyToken } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { uuidParam } = require('../utils/validation');

router.use(verifyToken);
router.param('id', uuidParam('Pet not found'));
router.get('/', getMyPets);
router.get('/:id', getPet);
router.post('/', upload.single('avatar'), createPet);
router.put('/:id', upload.single('avatar'), updatePet);
router.delete('/:id', deletePet);

module.exports = router;
