# WatchParty API and calls

Use Node.js 22, npm 10, and a running MongoDB. From this directory run `npm ci`, set the variables below in the environment or `.env`, then run `npm start`. `npm run dev` enables file watching. `GET /api/health` is available after database initialization.

On Render, connect the standalone `scenema_backend` repository and leave **Root Directory** blank. Set **Build Command** to `npm ci`, **Start Command** to `npm start`, and **Health Check Path** to `/api/health`. The backend uses the committed `package-lock.json`; neither command should invoke Yarn.

| Variable | Purpose |
| --- | --- |
| `MONGO_URI` | Required. Use a dedicated database, e.g. `mongodb://127.0.0.1:27017/watchparty`. |
| `JWT_SECRET` | Required. Generate a random secret, e.g. `openssl rand -hex 32`; keep it on the server. |
| `JWT_EXPIRE` | Session lifetime; defaults to `1d`. |
| `PORT` | HTTP and Socket.IO port; defaults to `5000`. |
| `CLIENT_ORIGINS` | Comma-separated frontend origins. Defaults to localhost and 127.0.0.1 on port 3000. Set the actual HTTPS origin in production. |
| `STUN_URL` | Optional ICE discovery endpoint. |
| `TURN_URLS` | Comma-separated relay addresses, e.g. `turn:relay.example.org:3478?transport=udp,turns:relay.example.org:5349?transport=tcp`. |
| `TURN_SECRET` | TURN REST shared secret matching the relay configuration. The API returns time-limited credentials to admitted callers, not the shared secret. |

Run one backend instance with the current in-memory Socket.IO adapter. The host shares the public room ID and, for private rooms, a separately chosen passcode. Capacity counts admitted accounts, not connected tabs. Socket disconnects do not surrender membership. Only the creator controls playback and deletes the room.

Rooms expire 12 hours after creation. A startup and periodic job finishes pending deletions, removes messages and legacy user references, then removes the room. Startup replaces the old standalone room TTL index so MongoDB does not remove the room before cleanup. The database account needs index-management permissions.

Calls are opt-in and use a separate peer connection per remote caller. Deploy over HTTPS and configure a reachable TURN relay for networks where direct WebRTC connections are unavailable. To validate a deployment, place callers on different networks and verify both media directions with a relay candidate selected. Local browser regressions do not exercise an external relay.

Run `npm test` to exercise the API, room admission, playback, chat, reconnects, and cleanup against a temporary standalone MongoDB. A `mongod` executable must be on `PATH` (or set `MONGOD_BIN`). Tests use generated credentials and ephemeral databases, never the deployment database.

## Public pilot and unlisted guest invites

The existing member rooms stay unlisted. Guest admission is off by default, separate from the passcode setting. Hosts can explicitly enable watch-only guest invites. Anonymous seats share room capacity and lapse after two minutes without a state refresh. The public pilot is a **different** API: one operator-curated series, no public room creation, no WebRTC, no unmoderated chat. See `SCREENINGS_API.md` for the frontend contract and `tests/screenings.test.js` for executable examples.

To schedule the pilot, set `PILOT_SCHEDULE_FILE` to an operator-managed JSON file **outside the frontend/public and source-control directories**, then restart the API. With no file the programme is genuinely empty, even if users have created passcode-free rooms. Invalid files fail startup. Keep at most three non-overlapping occurrences in the pilot and retain the three slugs through the final metrics review. Never reuse a slug. Use explicit time zones, list film durations in seconds, allow space for Q&A, and assign the verified partner's existing MongoDB user ID (not just a claimed email). Record and verify actual public screening permission for every film and the audience, territory and window you intend to serve. The backend validates that a reference exists; it does not verify licences, restrict territories, proxy media, or revoke a provider URL. Use a provider with suitable playback controls where required. Do not activate geographically restricted material without appropriate enforcement.

Example **shape only**; placeholders are deliberately not a deployable event:

```json
{
  "series": "Friday Frights",
  "events": [{
    "slug": "friday-frights-opening", "title": "Two shorts and a filmmaker Q&A",
    "description": "An evening hosted by the partner film club.", "partner": "PARTNER_NAME",
    "hostName": "HOST_DISPLAY_NAME", "hostUserId": "VERIFIED_24_HEX_ACCOUNT_ID",
    "startsAt": "ISO_8601_WITH_TIME_ZONE", "endsAt": "ISO_8601_WITH_TIME_ZONE",
    "films": [{ "title": "FILM_TITLE", "credit": "FILMMAKER", "durationSeconds": 480,
      "playbackUrl": "CLEARED_HTTPS_MEDIA_URL", "rightsReference": "PRIVATE_PERMISSION_RECORD" }]
  }]
}
```

The backend uses IP admission limits and per-session interaction cooldowns. If deployed behind a reverse proxy, set `TRUSTED_PROXY_CIDRS` only to the known proxy addresses/subnets and configure that proxy to overwrite forwarded addresses. Do not blindly trust all incoming headers. Use a single backend instance for this pilot. Screening state, visits and questions have 90-day post-event TTL indexes. `npm test` exercises the pilot with synthetic schedules in a temporary database; it never publishes an event or touches the configured production programme.
