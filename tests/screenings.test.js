const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { fixture } = require('./fixture');
const { parseProgramme, describe, timeline, loadProgramme } = require('../src/services/programme');
const { Visit } = require('../src/models/Pilot');
const User = require('../src/models/User');
const Room = require('../src/models/Room');

const hostId = '000000000000000000000123';
function event(slug, start) {
  return { slug, title: 'Fixture only', partner: 'Test club', description: 'Two test shorts and discussion.', hostName: 'Presenter', hostUserId: hostId, startsAt: new Date(start).toISOString(), endsAt: new Date(start + 1800000).toISOString(), films: [1, 2].map(number => ({ title: `Fixture ${number}`, credit: 'Test filmmaker', durationSeconds: 600, playbackUrl: `https://media.example.test/${number}.mp4`, rightsReference: 'automated-test-only' })) };
}
test('one operator programme, cleared films, no fabricated listings', () => {
  assert.deepEqual(loadProgramme(''), { series: null, events: [] });
  const start = Date.now(); const first = event('first', start);
  assert.throws(() => parseProgramme({ series: 'Club', events: [first, event('second', start + 1000)] }));
  const parsed = parseProgramme({ series: 'Club', events: [first] }).events[0];
  assert.equal(describe(parsed, start - 1).status, 'upcoming'); assert.equal(describe(parsed, parsed.endsAt).status, 'ended');
  assert.equal(timeline(parsed, null, start + 601000).filmIndex, 1); assert.equal(timeline(parsed, null, start + 601000).state.seconds, 1);
  assert.equal(timeline(parsed, null, start + 1200000).phase, 'discussion');
  first.films[0].rightsReference = ''; assert.throws(() => parseProgramme({ series: 'Club', events: [first] }));
});

test('audience pilot and unlisted invitations', { timeout: 90000 }, async suite => {
  const dir = await mkdtemp(path.join(tmpdir(), 'watchparty-programme-'));
  suite.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'schedule.json'); const now = Date.now();
  await writeFile(file, JSON.stringify({ series: 'Fixture Club', events: [event('previous', now - 86400000), event('tonight', now - 300000), event('next', now + 86400000)] }));
  const { api, signup, uri } = await fixture(suite, undefined, file);
  await mongoose.connect(uri); suite.after(() => mongoose.disconnect());
  await User.create({ _id: hostId, name: 'Presenter', email: 'presenter@example.test', password: await bcrypt.hash('test-pass', 4) });
  const host = (await api('POST', '/auth/login', null, { email: 'presenter@example.test', password: 'test-pass' })).body.token;
  const member = await signup('Member');
  const base = '/screenings/tonight';
  const { token } = (await api('POST', `${base}/sessions`, null, { analyticsId: randomUUID(), via: 'share' })).body;
  assert.ok(token);
  await suite.test('public discovery is metadata only; admission is window and role scoped', async () => {
    const listing = (await api('GET', '/screenings/programme')).body;
    assert.equal(listing.live.slug, 'tonight'); assert.equal(listing.next.slug, 'next'); assert.ok(!JSON.stringify(listing).includes('playbackUrl')); assert.ok(!JSON.stringify(listing).includes(hostId));
    assert.equal((await api('POST', '/screenings/previous/sessions', null, {})).status, 410);
    assert.equal((await api('POST', '/screenings/next/sessions', null, {})).status, 409);
    assert.equal((await api('GET', `${base}/state`)).status, 401);
    assert.equal((await api('GET', '/auth/me', token)).status, 401);
    assert.equal((await api('GET', `${base}/host`, member.token)).status, 403);
    assert.equal((await api('GET', `${base}/host`, host)).status, 200);
    const state = (await api('GET', `${base}/state`, token)).body;
    assert.equal(state.filmIndex, 0); assert.ok(state.state.playing && state.state.seconds >= 300);
    assert.equal((await api('POST', `${base}/host/playback`, host, { programmeSeconds: 640, playing: false })).body.state.seconds, 40);
    assert.equal((await api('GET', `${base}/state`, token)).body.state.playing, false);
  });
  await suite.test('only reviewed text reaches the audience; reactions are bounded', async () => {
    assert.equal((await api('POST', `${base}/questions`, token, { text: 'What inspired the film?' })).status, 202);
    assert.deepEqual((await api('GET', `${base}/state`, token)).body.questions, []);
    const [pending] = (await api('GET', `${base}/host/questions`, host)).body.questions;
    assert.equal((await api('PATCH', `${base}/host/questions/${pending.id}`, host, { status: 'approved', answer: 'The sea.' })).status, 204);
    assert.equal((await api('GET', `${base}/state`, token)).body.questions[0].answer, 'The sea.');
    await api('PATCH', `${base}/host/questions/${pending.id}`, host, { status: 'rejected' });
    assert.deepEqual((await api('GET', `${base}/state`, token)).body.questions, []);
    assert.equal((await api('POST', `${base}/reactions`, token, { kind: 'clap' })).status, 204);
    assert.equal((await api('POST', `${base}/reactions`, token, { kind: 'clap' })).status, 429);
    assert.equal((await api('GET', `${base}/state`, token)).body.reactions.clap, 1);
  });
  await suite.test('pilot metrics separate watch time, shares, referrals and returning browsers', async () => {
    const row = await Visit.findOne({ slug: 'tonight' });
    await Visit.create({ _id: randomUUID(), slug: 'previous', startedAt: new Date(now - 86400000), viewerKey: row.viewerKey });
    await api('POST', `${base}/sessions`, null, {});
    const activity = event => api('POST', `${base}/activity`, token, { event });
    assert.equal((await activity('playing')).status, 204);
    await Visit.updateOne({ _id: row._id }, { watched: 599, lastTick: new Date(Date.now() - 5000) });
    await activity('playing'); await activity('stop'); await activity('share'); await activity('share');
    const report = (await api('GET', `${base}/host/metrics`, host)).body;
    assert.deepEqual(report, { admissions: 2, starts: 1, tenMinuteSessions: 1, shares: 1, referredStarts: 1, consentingStartedBrowsers: 1, returningBrowsers: 1 });
  });
  await suite.test('unlisted guest seats preserve passcodes, capacity, isolation and revocation', async () => {
    const roomId = (await api('POST', '/rooms', host, { roomName: 'Private', isPrivate: true, passcode: 'guest-pass', maxParticipants: 2 })).body.room.roomId;
    const room = `/rooms/${roomId}`; const entry = `${room}/guest-access`;
    assert.equal((await api('GET', entry)).status, 404);
    assert.equal((await api('PATCH', entry, host, { enabled: true })).status, 204);
    assert.equal((await api('GET', entry)).body.passcodeRequired, true);
    assert.equal((await api('POST', entry, null, {})).status, 403);
    const seats = await Promise.all([0, 1].map(() => api('POST', entry, null, { passcode: 'guest-pass' })));
    assert.deepEqual(seats.map(result => result.status).sort(), [201, 409]);
    const guest = seats.find(result => result.status === 201).body.token;
    assert.equal((await api('GET', `${entry}/state`, guest)).body.roomName, 'Private');
    assert.equal((await api('GET', `${base}/state`, guest)).status, 401);
    assert.equal((await api('GET', `${entry}/state`, token)).status, 401);
    assert.equal((await api('POST', `${room}/join`, member.token, { passcode: 'guest-pass' })).status, 409);
    await Room.updateOne({ roomId }, { $set: { 'guestSeats.0.until': new Date(0) } });
    assert.equal((await api('GET', `${entry}/state`, guest)).status, 410);
    const fresh = (await api('POST', entry, null, { passcode: 'guest-pass' })).body.token;
    assert.equal((await api('DELETE', entry, fresh)).status, 204);
    const revoked = (await api('POST', entry, null, { passcode: 'guest-pass' })).body.token;
    await api('PATCH', entry, host, { enabled: false });
    assert.equal((await api('GET', `${entry}/state`, revoked)).status, 410);
    await api('POST', `${room}/join`, member.token, { passcode: 'guest-pass' });
    assert.equal((await api('GET', `${room}/members`, member.token)).body.members.length, 2);
    assert.equal((await api('POST', `${room}/leave`, host, {})).status, 409);
    assert.equal((await api('POST', `${room}/transfer-host`, host, { userId: member.user._id })).status, 204);
    assert.equal((await api('POST', `${room}/leave`, host, {})).status, 204);
    assert.equal((await api('GET', `${room}/members`, member.token)).body.members.length, 1);
  });
});
