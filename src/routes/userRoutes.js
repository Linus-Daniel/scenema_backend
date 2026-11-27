const express = require('express');
const router = express.Router();
const {
  getUserProfile,
  updateUserProfile,
  getUserRooms,
} = require('../controllers/userController');
const { protect } = require('../utils/auth');

router.get('/:userId', protect, (req, res, next) => req.params.userId === req.user.id ? next() : res.sendStatus(403), getUserProfile);
router.put('/profile', protect, updateUserProfile);
router.get('/rooms/all', protect, require('../controllers/roomController').getAllUserRooms);

module.exports = router;
