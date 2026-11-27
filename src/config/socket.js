const { Server } = require('socket.io');
const { authenticateSocket } = require('../utils/auth');
const { channel, bindRoom, leaveRoom } = require('../services/socket');
const origins = require('./origins');

function initializeSocket(server, app) {
  const io = new Server(server, { cors: origins, maxHttpBufferSize: 128 * 1024 });
  io.use(authenticateSocket);
  io.on('connection', socket => {
    let timer;
    function expire() {
      const remaining = socket.data.tokenExpires - Date.now();
      if (remaining > 0) timer = setTimeout(expire, Math.min(remaining, 2147483647)).unref();
      else { socket.emit('session:expired'); socket.disconnect(true); }
    }
    expire();
    socket.once('disconnect', () => clearTimeout(timer));
    bindRoom(socket, io);
  });
  app.locals.closeRoom = roomId => {
    io.to(channel(roomId)).emit('room:closed', { roomId });
    for (const socket of io.sockets.sockets.values()) {
      if (socket.data.roomId === roomId || socket.data.pendingRoom === roomId) leaveRoom(socket);
    }
  };
  app.locals.broadcastPlayback = state => io.to(channel(state.roomId)).emit('playback:state', state);
  app.locals.onlineMembers = roomId => new Set(Array.from(io.sockets.adapter.rooms.get(channel(roomId)) || [], id => io.sockets.sockets.get(id)?.userId));
  app.locals.hostChanged = (roomId, hostId) => io.to(channel(roomId)).emit('room:host', { roomId, hostId });
  app.locals.memberLeft = (roomId, userId) => {
    for (const socket of io.sockets.sockets.values()) {
      if (socket.userId === userId && [socket.data.roomId, socket.data.pendingRoom].includes(roomId)) {
        socket.emit('room:closed', { roomId }); leaveRoom(socket);
      }
    }
  };
  return io;
}

module.exports = { initializeSocket };
