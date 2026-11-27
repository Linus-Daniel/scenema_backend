const bcrypt = require('bcryptjs');
const Room = require('../models/Room');
const User = require('../models/User');
const Message = require('../models/Message');
const { generateRoomId } = require('../utils/helpers');

const lifetime = 12 * 60 * 60 * 1000;
const cutoff = () => new Date(Date.now() - lifetime);
const active = () => ({ deleting: { $ne: true }, createdAt: { $gt: cutoff() } });
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
function mediaUrl(value) {
  if (typeof value === 'string' && value.length <= 2048) {
    try { if (['http:', 'https:'].includes(new URL(value).protocol)) return value; } catch {}
  }
  throw fail(400, 'Enter a valid HTTP or HTTPS video URL');
}

const leasedSeats = { $filter: { input: { $ifNull: ['$guestSeats', []] }, as: 'seat', cond: { $gt: ['$$seat.until', '$$NOW'] } } };
const hasSeat = { $lt: [{ $add: [{ $size: '$participants' }, { $size: leasedSeats }] }, { $ifNull: ['$maxParticipants', 10] }] };

async function create(owner, { roomName, videoUrl, isPrivate = false, passcode, maxParticipants = 10, allowGuestViewers = false }) {
  if (typeof allowGuestViewers !== 'boolean') throw fail(400, 'Invalid guest access setting');
  if (typeof roomName !== 'string' || !roomName.trim() || roomName.trim().length > 100) throw fail(400, 'Enter a room name (1–100 characters)');
  if (!Number.isInteger(maxParticipants) || maxParticipants < 2 || maxParticipants > 50) throw fail(400, 'Capacity must be between 2 and 50');
  if (typeof isPrivate !== 'boolean' || (isPrivate && (typeof passcode !== 'string' || passcode.length < 8 || Buffer.byteLength(passcode) > 72))) throw fail(400, 'Private rooms require a passcode of 8–72 bytes');
  const room = await Room.create({ roomId: generateRoomId(), roomName: roomName.trim(), creator: owner, participants: [owner], videoUrl: videoUrl ? mediaUrl(videoUrl) : '', isPrivate, maxParticipants, allowGuestViewers, passcodeHash: isPrivate ? await bcrypt.hash(passcode, 10) : undefined });
  return { roomId: room.roomId };
}

async function join(roomId, userId, passcode) {
  const room = await Room.findOne({ roomId, ...active() }).select('+passcodeHash');
  if (!room) throw fail(404, 'Room not found or expired');
  if (room.participants.some(id => id.equals(userId))) return;
  if (room.isPrivate && (typeof passcode !== 'string' || Buffer.byteLength(passcode) > 72 || !await bcrypt.compare(passcode, room.passcodeHash))) throw fail(403, 'Room passcode required or incorrect');
  const result = await Room.updateOne({ roomId, ...active(), $or: [{ participants: userId }, { $expr: hasSeat }] }, { $addToSet: { participants: userId } });
  if (!result.matchedCount) throw fail(409, 'Room is full or unavailable');
}

async function member(roomId, userId) {
  const room = await Room.findOne({ roomId, ...active(), participants: userId });
  if (!room) throw fail(403, 'Join this room first, or check whether it expired');
  return room;
}

async function clean(room, notify) {
  notify?.(room.roomId);
  await Message.deleteMany({ roomId: room.roomId });
  await User.updateMany({ rooms: room._id }, { $pull: { rooms: room._id } });
  await Room.deleteOne({ _id: room._id, deleting: true });
}

async function remove(roomId, owner, notify) {
  const room = await Room.findOneAndUpdate({ roomId, creator: owner }, { deleting: true }, { new: true });
  if (room) return clean(room, notify);
  if (await Room.exists({ roomId })) throw fail(403, 'Only the host can delete this room');
}

async function sweep(notify) {
  await Room.updateMany({ createdAt: { $lte: cutoff() } }, { deleting: true });
  for await (const room of Room.find({ deleting: true }).cursor()) await clean(room, notify);
}

function playback(room) {
  return { roomId: room.roomId, url: room.videoUrl, playing: room.isPlaying, seconds: room.currentTime, updatedAt: +new Date(room.lastUpdated), revision: room.revision || 0, serverNow: Date.now() };
}

async function control(roomId, owner, { action, seconds, url }) {
  const changes = { lastUpdated: new Date() };
  if (action === 'source') Object.assign(changes, { videoUrl: mediaUrl(url), currentTime: 0, isPlaying: false });
  else {
    if (!['play', 'pause', 'seek'].includes(action) || !Number.isFinite(seconds) || seconds < 0) throw fail(400, 'Invalid playback command');
    changes.currentTime = seconds;
    if (action !== 'seek') changes.isPlaying = action === 'play';
  }
  const room = await Room.findOneAndUpdate({ roomId, creator: owner, ...active() }, { $set: changes, $inc: { revision: 1 } }, { new: true });
  if (!room) throw fail(403, 'Only the host can change playback');
  return playback(room);
}

module.exports = { active, lifetime, leasedSeats, hasSeat, fail, create, join, member, remove, sweep, playback, control };
