const Message = require('../models/Message');
const rooms = require('./room');
const { bindCalls, leaveCall } = require('./webrtc');

const channel = roomId => `room:${roomId}`;
function leaveRoom(socket) {
  socket.data.joinVersion++;
  leaveCall(socket);
  if (socket.data.roomId) socket.leave(channel(socket.data.roomId));
  delete socket.data.roomId;
  delete socket.data.pendingRoom;
}

function bindRoom(socket, io) {
  socket.data.joinVersion = 0;
  function on(event, handler) {
    socket.on(event, async (body, ack) => {
      const respond = typeof ack === 'function' ? ack : () => {};
      try {
        if (!body || typeof body.roomId !== 'string' || !/^[a-f0-9]{16}$/.test(body.roomId)) throw rooms.fail(400, 'Invalid room ID');
        const data = await handler(body);
        respond({ ok: true, data });
      } catch (error) {
        if (!error.statusCode) console.error(error);
        respond({ ok: false, message: error.statusCode ? error.message : 'Room request failed' });
      }
    });
  }
  function onRoom(event, handler) {
    on(event, body => {
      if (socket.data.roomId !== body.roomId || Date.now() >= socket.data.expiresAt) throw rooms.fail(403, 'Not active in this room');
      return handler(body);
    });
  }
  on('room:join', async ({ roomId }) => {
    leaveRoom(socket);
    socket.data.pendingRoom = roomId;
    const version = socket.data.joinVersion;
    const room = await rooms.member(roomId, socket.userId);
    if (!socket.connected || version !== socket.data.joinVersion) throw rooms.fail(409, 'Room changed');
    socket.data.roomId = roomId;
    delete socket.data.pendingRoom;
    socket.data.expiresAt = +room.createdAt + rooms.lifetime;
    socket.join(channel(roomId));
    const current = await rooms.member(roomId, socket.userId);
    if (version !== socket.data.joinVersion) throw rooms.fail(409, 'Room changed');
    return { roomName: current.roomName, hostId: current.creator.toString(), state: rooms.playback(current) };
  });
  on('room:leave', ({ roomId }) => {
    if ([socket.data.roomId, socket.data.pendingRoom].includes(roomId)) leaveRoom(socket);
  });
  onRoom('playback:control', async body => {
    const state = await rooms.control(body.roomId, socket.userId, body);
    io.to(channel(body.roomId)).emit('playback:state', state);
  });
  onRoom('chat:history', async ({ roomId, before }) => {
    const query = { roomId };
    if (before) {
      const time = new Date(before.time);
      if (!Number.isFinite(+time) || !/^[a-f0-9]{24}$/.test(before.id)) throw rooms.fail(400, 'Invalid cursor');
      query.$or = [{ timestamp: { $lt: time } }, { timestamp: time, _id: { $lt: before.id } }];
    }
    const page = await Message.find(query).sort({ timestamp: -1, _id: -1 }).limit(51).populate('sender', 'name').lean();
    const more = page.length > 50;
    const messages = page.slice(0, 50).reverse();
    return { messages, before: more ? { time: messages[0].timestamp, id: messages[0]._id } : null };
  });
  onRoom('chat:send', async ({ roomId, content }) => {
    if (typeof content !== 'string' || !content.trim() || content.length > 2000) throw rooms.fail(400, 'Messages must contain 1–2000 characters');
    const message = await Message.create({ roomId, sender: socket.userId, content: content.trim() });
    try { await rooms.member(roomId, socket.userId); } catch (error) { await Message.deleteOne({ _id: message._id }); throw error; }
    io.to(channel(roomId)).emit('chat:message', { ...message.toObject(), sender: { _id: socket.userId, name: socket.data.name } });
  });
  bindCalls(socket, io, onRoom);
  socket.on('disconnecting', () => leaveRoom(socket));
}

module.exports = { channel, leaveRoom, bindRoom };
