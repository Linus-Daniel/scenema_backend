const { createHmac, randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const { rateLimit } = require('express-rate-limit');
const { fail } = require('../services/room');

const key = label => createHmac('sha256', process.env.JWT_SECRET).update(`watchparty:${label}`).digest();
const issue = (scope, expiresAt, id = randomUUID()) => ({ token: jwt.sign({ scope, sub: id, exp: Math.floor(+expiresAt / 1000) }, key('viewer'), { audience: 'watch-only', algorithm: 'HS256' }), expiresAt: new Date(expiresAt).toISOString() });
function viewer(req, scope) {
  try {
    const claims = jwt.verify((req.get('authorization') || '').replace(/^Bearer /, ''), key('viewer'), { audience: 'watch-only', algorithms: ['HS256'] });
    if (claims.scope === scope && typeof claims.sub === 'string') return claims.sub;
  } catch {}
  throw fail(401, 'Viewer session expired or invalid');
}
const analyticsKey = value => createHmac('sha256', key('pilot-analytics')).update(value).digest('hex');
const limit = (max, windowMs = 60000) => rateLimit({ windowMs, limit: max, standardHeaders: 'draft-7', legacyHeaders: false, message: { message: 'Too many requests. Please try again later.' } });
const route = handler => (req, res, next) => Promise.resolve().then(() => handler(req, res)).catch(next);
module.exports = { issue, viewer, analyticsKey, limit, route };
