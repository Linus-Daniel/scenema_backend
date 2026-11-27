# Frontend contract: public screenings and unlisted invites

Paths below include `/api` (omit it if your HTTP client already uses `/api` as its base). All bodies are JSON. Errors generally return `{message}`; always handle the HTTP status even if a proxy returns no JSON. Anonymous and authenticated **viewing** use a separate audience HTTP client; do not attach the account interceptor, store audience credentials under the account `token` key, or pass them to Socket.IO. A standard account token is required for routes marked **member** or **host**. A **viewer** is a short-lived bearer token for exactly one screening or invite. Session creation returns `201 {token, expiresAt}`; all `expiresAt`, `startsAt` and `endsAt` values are ISO timestamps. Never put bearer tokens, passcodes or analytics IDs in URLs, share links or logs. No new cross-origin cookie requirement.

## Public discovery and viewing

| Method and path | Auth / input | Output |
| --- | --- | --- |
| `GET /api/screenings/programme` | None | `{series, serverNow, live, next}`. `live` and `next` are event metadata or `null`; `series` may also be `null`. Not a directory. |
| `GET /api/screenings/:slug` | None | `{event, serverNow}`; an individual event may be upcoming, live or ended. `404` unknown. |
| `POST /api/screenings/:slug/sessions` | None; `{}` or `{via:"share", analyticsId?: UUIDv4}` | Viewer credential. `409` not started; `410` ended. `via` is optional. Do not require analytics consent to join. |
| `GET /api/screenings/:slug/state` | Viewer | `{phase, filmIndex, programmeSeconds, state, reactions, questions}`. Poll every ~4 seconds while watching (immediately on reconnect/visibility). No viewer socket. |
| `POST /api/screenings/:slug/reactions` | Viewer; `{kind:"clap"\|"heart"\|"laugh"}` | `204`; one reaction per session per 3 seconds. |
| `POST /api/screenings/:slug/questions` | Viewer; `{text}` 1–300 chars | `202 {status:"pending"}`; one submission per session per 30 seconds. Never optimistically publish. |
| `POST /api/screenings/:slug/activity` | Viewer; `{event:"playing"\|"stop"\|"share"}` | `204`. See measurement below. |

Event metadata: `{slug,title,description,partner,hostName,startsAt,endsAt,status,films:[{title,credit,durationSeconds}]}`. No host account ID, permission records or media URLs in discovery. `serverNow` is **epoch milliseconds**. `phase` is `film` or `discussion`; `filmIndex` is zero-based or `null` in discussion. Films roll in programme order, starting at `startsAt`. At the end of the playlist the player yields to moderated discussion until `endsAt`. Hard cutoff wins over host pauses. No on-demand replay implied.

`state` is `{roomId,url,playing,seconds,updatedAt,revision,serverNow}` (`roomId` is the public slug here). Use **film-relative** `seconds` for the current player; `programmeSeconds` includes earlier films. For viewers project `seconds + max(0, serverNow - updatedAt + elapsedSinceReceiptMs)/1000` only while `playing`; use a monotonic clock for elapsed time. Unlike a normal room, a public screening can switch films automatically with **no revision change**. Apply each fresh snapshot, check `filmIndex`/`url`/`phase` as well as revision, and discard out-of-order poll responses. `reactions` is `{clap,heart,laugh}`; `questions` contains at most 50 approved `{id,text,answer:string|null}` in chronological order. This is moderated text Q&A, not open chat. No `call:*`, public `chat:*`, publisher, arbitrary video URL or upload endpoint exists.

## Assigned screening host

All routes below are under `/api/screenings/:slug/host`, with the **member account bearer**, never the audience bearer. A signed-in moderator who is also watching has two distinct sessions. `GET` on the prefix gives `{canModerate:true}` to the assigned account only; `401/403` means no host UI. Do not probe this route for signed-out viewers.

| Suffix | Body / output |
| --- | --- |
| `POST /playback` | `{playing:boolean,programmeSeconds:number}` → `{phase,filmIndex,programmeSeconds,state}`. Absolute position across cleared films. For next film use the sum of preceding durations; for discussion use total duration. No source URL accepted as a selection mechanism. |
| `GET /questions` | `{questions:[{id,text,answer}]}`; up to 50 pending, oldest first. Poll only with moderation tools open. |
| `PATCH /questions/:id` | `{status:"approved"\|"rejected",answer?:string}` → `204`. Optional plain-text answer ≤600 chars. Rejecting an already-approved item removes it from subsequent public snapshots. |
| `GET /metrics` | `{admissions,starts,tenMinuteSessions,shares,referredStarts,consentingStartedBrowsers,returningBrowsers}`; aggregate numbers only. Available after the event while its configuration remains. |

## Unlisted invitations and existing rooms

All suffixes here are under `/api/rooms/:roomId`. Existing private/member sockets, playback, chat and calls remain unchanged. `isPrivate` controls the passcode; **never** interpret `!isPrivate` as guest-enabled or publicly listed. `POST /api/rooms` accepts an additional `allowGuestViewers:boolean` (default `false`).

| Method and suffix | Auth / response |
| --- | --- |
| `GET /guest-access` | None. `{passcodeRequired:boolean}` only if the active host enabled guest admission. `404` means unavailable, not proof the room does not exist. Preserve normal sign-in return link. |
| `POST /guest-access` | None. `{}` or `{passcode}` → viewer credential. `403` missing/incorrect passcode, `409` full or changed, `404` unavailable. |
| `GET /guest-access/state` | Invite viewer bearer. `{roomName,expiresAt,state}` with normal room playback. Poll ~4s. Polling renews the two-minute seat lease. `410` means closed, lease expired, or access revoked. |
| `DELETE /guest-access` | Invite viewer bearer → `204`. Release on explicit Leave. On transient disconnect, retry state with the existing token; do not allocate seats in a retry loop. |
| `PATCH /guest-access` | Member host; `{enabled:boolean}` → `204`. Disabling revokes outstanding guest seats. |
| `GET /members` | Member. `{hostId,expiresAt,allowGuestViewers,members:[{id,name,online}]}`. These are **member accounts**, not anonymous viewer identities or total connected people. |
| `POST /transfer-host` | Member host; `{userId}` for an admitted account → `204`. Member socket event `room:host` carries `{roomId,hostId}`; update controls on all clients. |
| `POST /leave` | Member; `{}` → `204`. Current host gets `409` until they transfer or delete. Successful leave frees membership and closes this user's sockets' room views (`room:closed`), not everyone else's. Navigation/disconnect alone is not member resignation. |

Guest invite viewing has **no** chat history, message sending, calls, member roster or host powers. Account members in an unlisted party keep the existing features. A guest may choose to sign in separately. Private details and invites must never appear in public discovery or public metrics.

## Measurement, failure handling and tests

- Create one live admission per tab/event landing and reuse the unexpired token in per-tab session storage. Don't mint another on re-render, refresh, timer tick, or React Strict Mode replay; deduplicate in-flight creation. `admissions` measures live viewing-page sessions, **not** home-page impressions or unique people.
- Send `playing` when the visible player actually plays and roughly every 15s while visible, playing and not buffering. Send `stop` on pause, buffering, hidden, end or leave; avoid delayed heartbeat writes after stop. The server credits intervals at most 25s apart and computes the 600-second milestone. A page merely being open is not a start or retention. These are estimates from clients, not proof of attendance.
- Share a public **event URL** with `?via=share`, not credentials. Record `share` after successful copy/native share (not cancel); forward `via:"share"` to session creation on referred arrival. `shares` counts sessions that shared; `referredStarts` counts referred sessions that actually started, not verified friends.
- Only with explicit opt-in, retain a random first-party UUIDv4 and send it as `analyticsId`. Never derive it from identifiers, fingerprinting or account data. With no consent omit it, and still allow everything. API stores a keyed digest. `returningBrowsers` counts consenting browsers that started this and an earlier occurrence in the configured series; not every returning person. Show the consenting denominator. Never gate playback on a telemetry request.
- Treat `401` on the viewer client as viewer-only expiry, never log the account out. `403` denotes an invalid passcode or wrong role; `404` unavailable; `409` upcoming/full/conflict depending on route; `410` ended/revoked; `429` show cooldown/backoff; handle offline/5xx without inventing data. End polling on leave/end. On public `410`, clear the session, fetch the programme again and show the next event if available.
- Runnable examples: `tests/screenings.test.js`. Existing accounts/calls regression: `tests/rooms.test.js` and `../frontend/tests/party.test.mjs`. Operator configuration and content clearance: `README.md`. Use a disposable schedule and database for tests; no event ships live by default.
