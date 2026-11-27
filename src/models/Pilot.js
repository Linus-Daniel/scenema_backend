const mongoose = require('mongoose');
const { Schema } = mongoose;
const counters = { type: Number, default: 0 };
const state = new Schema({ _id: String, position: Number, playing: Boolean, anchorAt: Number, revision: counters, clap: counters, heart: counters, laugh: counters, expiresAt: { type: Date, expires: 0 } });
const visit = new Schema({ _id: String, slug: { type: String, required: true, index: true }, viewerKey: String, viaShare: Boolean, startedAt: Date, lastTick: Date, watched: counters, shared: Boolean, lastReaction: Date, lastQuestion: Date, expiresAt: { type: Date, expires: 0 } });
visit.index({ slug: 1, viewerKey: 1, startedAt: 1 });
const question = new Schema({ slug: String, text: String, answer: String, status: { type: String, default: 'pending' }, expiresAt: { type: Date, expires: 0 } }, { timestamps: true });
question.index({ slug: 1, status: 1, _id: -1 });
module.exports = { State: mongoose.model('PilotState', state), Visit: mongoose.model('PilotVisit', visit), Question: mongoose.model('PilotQuestion', question) };
