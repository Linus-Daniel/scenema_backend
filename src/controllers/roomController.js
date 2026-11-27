const Room = require('../models/Room');
const rooms = require('../services/room');

const route = handler => (req, res, next) => handler(req, res).catch(next);
exports.createRoom = route(async (req, res) => res.status(201).json({ room: await rooms.create(req.user._id, req.body) }));
exports.joinRoom = route(async (req, res) => {
  await rooms.join(req.params.roomId, req.user._id, req.body.passcode);
  res.json({ room: { roomId: req.params.roomId } });
});
exports.getRoom = route(async (req, res) => res.json({ room: await rooms.member(req.params.roomId, req.user._id) }));
exports.getAllUserRooms = route(async (req, res) => {
  if (req.params.userId && req.params.userId !== req.user.id) throw rooms.fail(403, 'Only your own rooms are available');
  res.json({ rooms: await Room.find({ ...rooms.active(), participants: req.user._id }).select('roomId roomName').sort({ createdAt: -1 }).lean() });
});
exports.deleteRoom = route(async (req, res) => {
  await rooms.remove(req.params.roomId, req.user._id, req.app.locals.closeRoom);
  res.sendStatus(204);
});
exports.updateRoomVideo = route(async (req, res) => {
  const state = await rooms.control(req.params.roomId, req.user._id, { action: 'source', url: req.body.videoUrl });
  req.app.locals.broadcastPlayback?.(state);
  res.json({ state });
});
