const mongoose = require('mongoose');
const Room = require('../models/Room');
const Message = require('../models/Message');
const User = require('../models/User');

module.exports = async function connectDB() {
  await mongoose.connect(process.env.MONGO_URI);
  const pilotModels = Object.values(require('../models/Pilot'));
  await Promise.all([Room, Message, User, ...pilotModels].map(model => model.init()));
  const indexes = await Room.collection.indexes();
  const legacy = indexes.find(index => index.name === 'createdAt_1' && index.expireAfterSeconds != null);
  if (legacy) await Room.collection.dropIndex(legacy.name);
};
