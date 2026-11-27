const express = require('express');
const bcrypt = require('bcryptjs');
const { randomUUID } = require('node:crypto');
const { protect } = require('../utils/auth');
const { issue, viewer, limit, route } = require('../utils/viewer');
const Room = require('../models/Room');
const rooms = require('../services/room');

const router = express.Router();
const available = roomId => ({ roomId, allowGuestViewers: true, ...rooms.active() });
const scope = req => `invite:${req.params.roomId}`;
const leaseMs = 120000;
router.use('/:roomId/guest-access', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.get('/:roomId/guest-access', limit(100), route(async (req, res) => {
  const room = await Room.findOne(available(req.params.roomId)).select('isPrivate');
  if (!room) throw rooms.fail(404, 'Guest viewing is unavailable');
  res.json({ passcodeRequired: room.isPrivate });
}));
router.patch('/:roomId/guest-access', protect, route(async (req, res) => {
  const { enabled } = req.body;
  if (typeof enabled !== 'boolean') throw rooms.fail(400, 'Expected enabled boolean');
  const result = await Room.updateOne({ roomId: req.params.roomId, creator: req.user._id, ...rooms.active() }, { $set: { allowGuestViewers: enabled, ...(!enabled && { guestSeats: [] }) } });
  if (!result.matchedCount) throw rooms.fail(403, 'Only the host can change guest access');
  res.sendStatus(204);
}));
router.post('/:roomId/guest-access', limit(20), route(async (req, res) => {
  const filter = available(req.params.roomId);
  const room = await Room.findOne(filter).select('+passcodeHash');
  if (!room) throw rooms.fail(404, 'Guest viewing is unavailable');
  const passcode = req.body.passcode;
  if (room.isPrivate && (typeof passcode !== 'string' || Buffer.byteLength(passcode) > 72 || !await bcrypt.compare(passcode, room.passcodeHash))) throw rooms.fail(403, 'Room passcode required or incorrect');
  const seat = randomUUID();
  const result = await Room.updateOne({ ...filter, $expr: rooms.hasSeat }, [{ $set: { guestSeats: { $concatArrays: [rooms.leasedSeats, [{ id: seat, until: new Date(Date.now() + leaseMs) }]] } } }]);
  if (!result.matchedCount) throw rooms.fail(409, 'Room is full or unavailable');
  res.status(201).json(issue(scope(req), +room.createdAt + rooms.lifetime, seat));
}));
router.get('/:roomId/guest-access/state', limit(600), route(async (req, res) => {
  const id = viewer(req, scope(req));
  const filter = { ...available(req.params.roomId), guestSeats: { $elemMatch: { id, until: { $gt: new Date() } } } };
  const room = await Room.findOne(filter).select('+guestSeats');
  if (!room) throw rooms.fail(410, 'Guest access ended');
  if (+room.guestSeats.find(seat => seat.id === id).until < Date.now() + leaseMs / 2) {
    const renewed = await Room.updateOne(filter, { $set: { 'guestSeats.$.until': new Date(Date.now() + leaseMs) } });
    if (!renewed.matchedCount) throw rooms.fail(410, 'Guest access ended');
  }
  res.json({ roomName: room.roomName, expiresAt: new Date(+room.createdAt + rooms.lifetime), state: rooms.playback(room) });
}));
router.delete('/:roomId/guest-access', route(async (req, res) => {
  const seat = viewer(req, scope(req));
  await Room.updateOne({ roomId: req.params.roomId }, { $pull: { guestSeats: { id: seat } } }); res.sendStatus(204);
}));
router.get('/:roomId/members', protect, route(async (req, res) => {
  const room = await rooms.member(req.params.roomId, req.user._id);
  await room.populate('participants', 'name');
  const online = req.app.locals.onlineMembers(room.roomId);
  res.json({ hostId: room.creator, expiresAt: new Date(+room.createdAt + rooms.lifetime), allowGuestViewers: room.allowGuestViewers, members: room.participants.map(user => ({ id: user.id, name: user.name, online: online.has(user.id) })) });
}));
router.post('/:roomId/transfer-host', protect, route(async (req, res) => {
  const { userId } = req.body;
  if (typeof userId !== 'string' || !/^[a-f\d]{24}$/.test(userId)) throw rooms.fail(400, 'Choose an admitted member');
  const { roomId } = req.params;
  const result = await Room.updateOne({ roomId, creator: req.user._id, participants: userId, ...rooms.active() }, { creator: userId });
  if (!result.matchedCount) throw rooms.fail(403, 'Only the current host can transfer to an admitted member');
  req.app.locals.hostChanged(roomId, userId); res.sendStatus(204);
}));
router.post('/:roomId/leave', protect, route(async (req, res) => {
  const { roomId } = req.params;
  const result = await Room.updateOne({ roomId, creator: { $ne: req.user._id }, participants: req.user._id, ...rooms.active() }, { $pull: { participants: req.user._id } });
  if (!result.matchedCount) throw rooms.fail(409, 'Not a member, or transfer host before leaving');
  req.app.locals.memberLeft(roomId, req.user.id); res.sendStatus(204);
}));
module.exports = router;
