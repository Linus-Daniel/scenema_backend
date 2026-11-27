const mongoose = require('mongoose');

const roomSchema = new mongoose.Schema({
  roomId: {
    type: String,
    required: true,
    unique: true,
  },
  creator: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  videoUrl: {
    type: String,
    default: '',
  },
  roomName:{
    type: String,
    default: '',
    required: true,
  },
  isPrivate: { type: Boolean, default: false },
  allowGuestViewers: { type: Boolean, default: false },
  guestSeats: { type: [new mongoose.Schema({ id: String, until: Date }, { _id: false })], select: false, default: [] },
  passcodeHash: { type: String, select: false },
  maxParticipants: { type: Number, min: 2, max: 50, default: 10 },
  deleting: { type: Boolean, default: false },
  revision: { type: Number, default: 0 },
  isPlaying: {
    type: Boolean,
    default: false,
  },
  currentTime: {
    type: Number,
    default: 0,
  },
  lastUpdated: {
    type: Date,
    default: Date.now,
  },
  participants: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  }],
  createdAt: {
    type: Date,
    default: Date.now,
  },
}, {
  timestamps: true,
});

roomSchema.index({ createdAt: 1, deleting: 1 });
roomSchema.index({ participants: 1 });
module.exports = mongoose.model('Room', roomSchema);
