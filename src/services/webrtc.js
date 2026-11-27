const { createHmac } = require('node:crypto');
const { fail } = require('./room');

const callChannel = roomId => `call:${roomId}`;
const peer = socket => ({ id: socket.id, session: socket.data.callSession, name: socket.data.name });
function leaveCall(socket) {
  if (!socket.data.callSession) return;
  const roomId = socket.data.roomId;
  socket.to(callChannel(roomId)).emit('call:left', { roomId, peer: peer(socket) });
  socket.leave(callChannel(roomId));
  delete socket.data.callSession;
}

function iceServers(userId) {
  const servers = [{ urls: process.env.STUN_URL || 'stun:stun.l.google.com:19302' }];
  if (process.env.TURN_URLS && process.env.TURN_SECRET) {
    const username = `${Math.floor(Date.now() / 1000) + 43200}:${userId}`;
    servers.push({ urls: process.env.TURN_URLS.split(',').map(url => url.trim()), username, credential: createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64') });
  }
  return servers;
}

function bindCalls(socket, io, onRoom) {
  onRoom('call:join', ({ roomId, session }) => {
    if (typeof session !== 'string' || !/^[\w-]{1,64}$/.test(session)) throw fail(400, 'Invalid call session');
    leaveCall(socket);
    const channel = callChannel(roomId);
    const peers = Array.from(io.sockets.adapter.rooms.get(channel) || [], id => peer(io.sockets.sockets.get(id)));
    socket.data.callSession = session;
    socket.join(channel);
    return { peers, iceServers: iceServers(socket.userId) };
  });
  onRoom('call:leave', ({ session }) => {
    if (session === socket.data.callSession) leaveCall(socket);
  });
  onRoom('call:signal', ({ roomId, session, target, signal }) => {
    const recipient = io.sockets.sockets.get(target?.id);
    if (!session || session !== socket.data.callSession || !recipient || recipient === socket || recipient.data.roomId !== roomId || !recipient.data.callSession || recipient.data.callSession !== target.session) throw fail(409, 'Peer left the call');
    if (!signal || !((['offer', 'answer'].includes(signal.description?.type) && typeof signal.description.sdp === 'string') || typeof signal.candidate?.candidate === 'string')) throw fail(400, 'Invalid signal');
    recipient.emit('call:signal', { roomId, session: target.session, from: peer(socket), signal });
  });
}

module.exports = { bindCalls, leaveCall };
