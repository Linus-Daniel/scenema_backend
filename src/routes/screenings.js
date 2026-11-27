const express = require('express');
const { randomUUID } = require('node:crypto');
const { protect } = require('../utils/auth');
const { issue, viewer, analyticsKey, limit, route } = require('../utils/viewer');
const { describe, timeline } = require('../services/programme');
const { fail } = require('../services/room');
const { State, Visit, Question } = require('../models/Pilot');

const router = express.Router();
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.get('/programme', (req, res) => {
  const { series, events } = req.app.locals.programme; const now = Date.now();
  res.json({ series, serverNow: now, live: describe(events.find(event => event.startsAt <= now && now < event.endsAt), now), next: describe(events.find(event => now < event.startsAt), now) });
});
router.param('slug', (req, _res, next, slug) => {
  req.screening = req.app.locals.programme.events.find(event => event.slug === slug);
  next(req.screening ? undefined : fail(404, 'Screening not found'));
});
router.get('/:slug', (req, res) => { const now = Date.now(); res.json({ event: describe(req.screening, now), serverNow: now }); });
const scope = req => `screening:${req.screening.slug}`;
const live = (req, _res, next) => {
  const now = Date.now();
  next(now < req.screening.startsAt ? fail(409, 'Screening has not started') : now >= req.screening.endsAt ? fail(410, 'Screening has ended') : undefined);
};
const audience = (req, _res, next) => { req.visitId = viewer(req, scope(req)); next(); };
const host = (req, _res, next) => next(req.user.id === req.screening.hostUserId ? undefined : fail(403, 'Only the assigned screening host can do that'));
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const expiry = event => new Date(event.endsAt + 90 * 86400000);
const questionView = question => ({ id: question._id, text: question.text, answer: question.answer || null });

router.post('/:slug/sessions', live, limit(30), route(async (req, res) => {
  const { analyticsId, via } = req.body;
  if (analyticsId != null && (typeof analyticsId !== 'string' || !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(analyticsId))) throw fail(400, 'Invalid optional analytics identifier');
  const id = randomUUID();
  await Visit.create({ _id: id, slug: req.screening.slug, viewerKey: analyticsId ? analyticsKey(analyticsId.toLowerCase()) : undefined, viaShare: via === 'share', expiresAt: expiry(req.screening) });
  res.status(201).json(issue(scope(req), req.screening.endsAt, id));
}));
async function snapshot(event) {
  const [state, questions] = await Promise.all([State.findById(event.slug).lean(), Question.find({ slug: event.slug, status: 'approved' }).sort({ _id: -1 }).limit(50).lean()]);
  return { ...timeline(event, state), reactions: { clap: state?.clap || 0, heart: state?.heart || 0, laugh: state?.laugh || 0 }, questions: questions.reverse().map(questionView) };
}
router.get('/:slug/state', live, audience, limit(1200), route(async (req, res) => res.json(await snapshot(req.screening))));
async function throttleVisit(id, field, seconds) {
  const now = new Date();
  const result = await Visit.updateOne({ _id: id, $or: [{ [field]: null }, { [field]: { $lte: new Date(+now - seconds * 1000) } }] }, { $set: { [field]: now } });
  if (!result.matchedCount) throw fail(429, 'Please wait before sending another');
}
router.post('/:slug/reactions', live, audience, limit(180), route(async (req, res) => {
  const { kind } = req.body;
  if (!['clap', 'heart', 'laugh'].includes(kind)) throw fail(400, 'Unknown reaction');
  await throttleVisit(req.visitId, 'lastReaction', 3);
  await State.updateOne({ _id: req.screening.slug }, { $inc: { [kind]: 1 }, $setOnInsert: { expiresAt: expiry(req.screening) } }, { upsert: true });
  res.sendStatus(204);
}));
router.post('/:slug/questions', live, audience, limit(40), route(async (req, res) => {
  if (!text(req.body.text, 300)) throw fail(400, 'Write a question of 1–300 characters');
  await throttleVisit(req.visitId, 'lastQuestion', 30);
  await Question.create({ slug: req.screening.slug, text: req.body.text.trim(), expiresAt: expiry(req.screening) });
  res.status(202).json({ status: 'pending' });
}));
router.post('/:slug/activity', live, audience, limit(600), route(async (req, res) => {
  const { event } = req.body; const now = new Date();
  if (event === 'share') await Visit.updateOne({ _id: req.visitId }, { shared: true });
  else if (event === 'stop') await Visit.updateOne({ _id: req.visitId }, { lastTick: null });
  else if (event === 'playing') {
    const delta = { $divide: [{ $subtract: [now, '$lastTick'] }, 1000] };
    await Visit.updateOne({ _id: req.visitId }, [{ $set: { startedAt: { $ifNull: ['$startedAt', now] }, lastTick: now, watched: { $add: [{ $ifNull: ['$watched', 0] }, { $cond: [{ $and: [{ $ne: [{ $ifNull: ['$lastTick', null] }, null] }, { $gte: [delta, 0] }, { $lte: [delta, 25] }] }, delta, 0] }] } } }]);
  } else throw fail(400, 'Unknown activity');
  res.sendStatus(204);
}));
router.get('/:slug/host', protect, host, (_req, res) => res.json({ canModerate: true }));
router.post('/:slug/host/playback', protect, host, live, route(async (req, res) => {
  const { playing, programmeSeconds } = req.body;
  const duration = req.screening.films.reduce((sum, film) => sum + film.durationSeconds, 0);
  if (typeof playing !== 'boolean' || !Number.isFinite(programmeSeconds) || programmeSeconds < 0 || programmeSeconds > duration) throw fail(400, 'Choose a position in the cleared programme');
  const state = await State.findByIdAndUpdate(req.screening.slug, { $set: { position: programmeSeconds, playing, anchorAt: Date.now() }, $inc: { revision: 1 }, $setOnInsert: { expiresAt: expiry(req.screening) } }, { upsert: true, new: true });
  res.json(timeline(req.screening, state));
}));
router.get('/:slug/host/questions', protect, host, route(async (req, res) => {
  const questions = await Question.find({ slug: req.screening.slug, status: 'pending' }).sort({ _id: 1 }).limit(50).lean();
  res.json({ questions: questions.map(questionView) });
}));
router.patch('/:slug/host/questions/:id', protect, host, live, route(async (req, res) => {
  const { status, answer } = req.body;
  if (!['approved', 'rejected'].includes(status) || (answer != null && !text(answer, 600)) || !/^[a-f\d]{24}$/i.test(req.params.id)) throw fail(400, 'Invalid moderation decision');
  const result = await Question.updateOne({ _id: req.params.id, slug: req.screening.slug }, { status, answer: status === 'approved' ? answer?.trim() || '' : '' });
  if (!result.matchedCount) throw fail(404, 'Question not found');
  res.sendStatus(204);
}));
router.get('/:slug/host/metrics', protect, host, route(async (req, res) => {
  const slug = req.screening.slug;
  const count = filter => Visit.countDocuments({ slug, ...filter });
  const started = { startedAt: { $type: 'date' } };
  const [admissions, starts, tenMinuteSessions, shares, referredStarts, keys] = await Promise.all([count({}), count(started), count({ watched: { $gte: 600 } }), count({ shared: true }), count({ ...started, viaShare: true }), Visit.distinct('viewerKey', { slug, ...started, viewerKey: { $type: 'string' } })]);
  const earlier = req.app.locals.programme.events.filter(event => event.startsAt < req.screening.startsAt).map(event => event.slug);
  const returning = await Visit.distinct('viewerKey', { slug: { $in: earlier }, viewerKey: { $in: keys }, ...started });
  res.json({ admissions, starts, tenMinuteSessions, shares, referredStarts, consentingStartedBrowsers: keys.length, returningBrowsers: returning.length });
}));
module.exports = router;
