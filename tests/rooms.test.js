const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { io } = require('socket.io-client');
const mongoose = require('mongoose');
const { fixture } = require('./fixture');
const Room = require('../src/models/Room');
const User = require('../src/models/User');
const Message = require('../src/models/Message');
const { sweep } = require('../src/services/room');

test('HTTP, database, and socket room lifecycle', { timeout: 90000 }, async suite => {
  const { api, signup, base, uri } = await fixture(suite);
  await mongoose.connect(uri); suite.after(() => mongoose.disconnect());
  const [host, guest, third] = await Promise.all(['Host', 'Guest', 'Third'].map(signup));
  const create = async fields => {
    const response = await api('POST', '/rooms', host.token, { roomName: 'Test room', ...fields });
    assert.equal(response.status, 201); assert.match(response.body.room.roomId, /^[a-f0-9]{16}$/); return response.body.room.roomId;
  };
  const roomId = await create({ isPrivate: true, passcode: 'shared-pass', maxParticipants: 2 });
  const path = `/rooms/${roomId}`;
  let participant;
  await suite.test('session identity, private admission and atomic last seat', async () => {
    assert.equal((await api('GET', '/auth/me', host.token)).body.user._id, host.user._id);
    assert.equal((await api('GET', path)).status, 401);
    assert.equal((await api('POST', `${path}/join`, guest.token, {})).status, 403);
    const results = await Promise.all([guest, third].map(user => api('POST', `${path}/join`, user.token, { passcode: 'shared-pass' })));
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    participant = [guest, third][results.findIndex(result => result.status === 200)];
    assert.equal((await api('POST', `${path}/join`, participant.token, {})).status, 200);
    assert.equal((await api('DELETE', path, participant.token)).status, 403);
  });
  async function connect(user) {
    const client = io(base, { auth: { token: user.token }, transports: ['websocket'], forceNew: true });
    suite.after(() => client.disconnect()); await once(client, 'connect'); return client;
  }
  const [owner, member] = await Promise.all([connect(host), connect(participant)]);
  const emit = (socket, event, body = {}) => socket.timeout(3000).emitWithAck(event, { roomId, ...body });
  await suite.test('authoritative late-join playback and member-only chat', async () => {
    assert.equal((await emit(member, 'chat:send', { content: 'not joined yet' })).ok, false);
    assert.equal((await emit(owner, 'room:join')).ok, true);
    await emit(owner, 'playback:control', { action: 'source', url: 'https://media.example.test/movie.mp4' });
    await emit(owner, 'playback:control', { action: 'play', seconds: 14 });
    const snapshot = (await emit(member, 'room:join')).data.state;
    assert.equal(snapshot.playing, true); assert.equal(snapshot.seconds, 14); assert.equal(snapshot.revision, 2);
    assert.equal((await emit(member, 'playback:control', { action: 'pause', seconds: 2 })).ok, false);
    const received = once(owner, 'chat:message');
    assert.equal((await emit(member, 'chat:send', { content: 'Hello' })).ok, true);
    assert.equal((await received)[0].sender._id, participant.user._id);
  });
  await suite.test('bounded history, room switching and reconnect', async () => {
    await Message.insertMany(Array.from({ length: 53 }, (_, index) => ({ roomId, sender: host.user._id, content: `Message ${index}`, timestamp: new Date(1000) })));
    const page = (await emit(member, 'chat:history')).data;
    assert.equal(page.messages.length, 50);
    const next = (await emit(member, 'chat:history', { before: page.before })).data;
    assert.equal(next.before, null); assert.equal(new Set([...page.messages, ...next.messages].map(message => message._id)).size, 54);
    const other = await create({}); await emit(owner, 'room:join', { roomId: other });
    assert.equal((await emit(owner, 'chat:history')).ok, false);
    member.disconnect(); const connected = once(member, 'connect'); member.connect(); await connected;
    assert.equal((await emit(member, 'chat:history')).ok, false); assert.equal((await emit(member, 'room:join')).ok, true);
  });
  await suite.test('retryable deletion and expiry clean up chat and legacy references', async () => {
    const room = await Room.findOne({ roomId }); await User.updateOne({ _id: host.user._id }, { $addToSet: { rooms: room._id } });
    const closed = once(member, 'room:closed'); assert.equal((await api('DELETE', path, host.token)).status, 204); await closed;
    assert.equal((await api('DELETE', path, host.token)).status, 204);
    assert.equal(await Message.countDocuments({ roomId }), 0); assert.equal(await User.countDocuments({ rooms: room._id }), 0);
    const expired = await create({}); await Room.collection.updateOne({ roomId: expired }, { $set: { createdAt: new Date(0) } });
    await Message.create({ roomId: expired, sender: host.user._id, content: 'old' }); await sweep();
    assert.equal(await Room.countDocuments({ roomId: expired }), 0); assert.equal(await Message.countDocuments({ roomId: expired }), 0);
  });
});
