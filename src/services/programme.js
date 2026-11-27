const { readFileSync } = require('node:fs');

function parseProgramme(input) {
  const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
  if (!text(input?.series, 100) || !Array.isArray(input.events) || input.events.length > 3) throw new Error('Expected one pilot series with at most three screenings');
  const seen = new Set();
  const events = input.events.map(event => {
    if (!text(event.slug, 64) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(event.slug) || ['programme'].includes(event.slug) || seen.has(event.slug)) throw new Error('Invalid or duplicate screening slug');
    seen.add(event.slug);
    const startsAt = Date.parse(event.startsAt), endsAt = Date.parse(event.endsAt);
    if (![event.startsAt, event.endsAt].every(value => typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value)) || !Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt || endsAt - startsAt > 12 * 3600000) throw new Error('Invalid screening window');
    if (!text(event.title, 160) || !text(event.description, 1000) || !text(event.partner, 120) || !text(event.hostName, 120) || typeof event.hostUserId !== 'string' || !/^[a-f\d]{24}$/.test(event.hostUserId)) throw new Error('Screening requires a title, description, partner and trusted host');
    if (!Array.isArray(event.films) || !event.films.length || event.films.length > 8) throw new Error('A screening needs 1–8 cleared films');
    const films = event.films.map(film => {
      if (!text(film.rightsReference, 300) || !text(film.title, 160) || !text(film.credit, 160) || !Number.isSafeInteger(film.durationSeconds) || film.durationSeconds <= 0) throw new Error('Each film needs a rights reference, title, credit and duration');
      const url = new URL(film.playbackUrl);
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Cleared media must use an HTTPS playback URL');
      return { title: film.title, credit: film.credit, durationSeconds: film.durationSeconds, playbackUrl: url.href };
    });
    if (films.reduce((sum, film) => sum + film.durationSeconds, 0) * 1000 > endsAt - startsAt) throw new Error('Films exceed the screening window');
    return { slug: event.slug, title: event.title, description: event.description, partner: event.partner, hostName: event.hostName, hostUserId: event.hostUserId, startsAt, endsAt, films };
  }).sort((left, right) => left.startsAt - right.startsAt);
  if (events.some((event, index) => index && event.startsAt < events[index - 1].endsAt)) throw new Error('Pilot screenings cannot overlap');
  return { series: input.series, events };
}
function loadProgramme(file) {
  return file ? parseProgramme(JSON.parse(readFileSync(file, 'utf8'))) : { series: null, events: [] };
}
function describe(event, now) {
  if (!event) return null;
  const { slug, title, description, partner, hostName, startsAt, endsAt, films } = event;
  const status = now < startsAt ? 'upcoming' : now < endsAt ? 'live' : 'ended';
  return { slug, title, description, partner, hostName, startsAt: new Date(startsAt), endsAt: new Date(endsAt), status, films: films.map(({ title, credit, durationSeconds }) => ({ title, credit, durationSeconds })) };
}
function timeline(event, stored, now = Date.now()) {
  const total = event.films.reduce((sum, film) => sum + film.durationSeconds, 0);
  const running = stored?.playing ?? true;
  const anchor = stored?.anchorAt ?? event.startsAt;
  const programmeSeconds = Math.min(total, (stored?.position ?? 0) + (running ? Math.max(0, now - anchor) / 1000 : 0));
  let seconds = programmeSeconds;
  const filmIndex = event.films.findIndex(film => { if (seconds < film.durationSeconds) return true; seconds -= film.durationSeconds; return false; });
  return { phase: filmIndex < 0 ? 'discussion' : 'film', filmIndex: filmIndex < 0 ? null : filmIndex, programmeSeconds, state: { roomId: event.slug, url: event.films[filmIndex]?.playbackUrl || '', seconds, playing: running && filmIndex >= 0, serverNow: now, updatedAt: now, revision: stored?.revision || 0 } };
}
module.exports = { parseProgramme, loadProgramme, describe, timeline };
