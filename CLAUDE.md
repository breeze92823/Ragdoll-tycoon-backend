# Ragdoll Tycoon — BACKEND (game server)

Frontend lives at `../Ragdoll-tycoon`. Colyseus 0.18, Node >= 22. `npm start` (port 2567), `npm run build`, `npm test`.

- One room, `ragdoll` (`src/rooms/BattleRoom.ts`), 5 players, one per base; bots play the empty bases. The server runs the game's simulation (`src/game/`) and sends a binary snapshot 20 times a second; players move themselves (bounded) and everything else is decided here.
- `src/game/` is a COPY of the frontend's `config.js`, `core/math.js` and `sim/`. Never edit it here: change the frontend, then `npm run sync` and commit both.
- Base purchases (`evolve`, `buy`, `train`, `assign`) are only requests: `src/game/sim/base.js` checks cash, level, ownership and slot. The reply is a `base` message.
- Daily chest (`chest` message) and quests: the rules are in `src/game/sim/daily.js`, the day is this server's UTC clock, and only a player whose save can be stored (`member`) gets the chest. It is saved the moment it is opened.
- Wire format: `src/game/sim/protocol.js`. Frontend and server must be deployed together when it changes. Each client sees the world turned so its own base is base 0.
- `ROOM_MAX_CLIENTS` in `src/constants.ts` is read by the deploy workflow as `roomSize`.
- `src/db.ts`: saves signed-in players (verified Bloxity id) when `MONGODB_URI` is set. Guests are not stored. A Bloxity guest's save (`carriedFrom`) is copied into one account only (`usedBy`).
- Progress is never accepted from a page (only `tutorialDone`, worth a new base). `src/resume.ts` holds a dropped player's progress in memory for 5 minutes; the page gets it back with a ticket. Signing in or out is the `auth` message on the same connection, so nobody changes room.
- `src/bloxity.ts`: token and ad verification, stats, leaderboards, badges, events, video rewards, room list. Reporting is off without `BLOXITY_REPORT_TOKEN` + `BLOXITY_GAME_ID` (injected by hosting). Outside production the ad token `dev` and `devId` are accepted for testing.
- Deploy: push to `main` (prod) or `dev`. Needs the `LEGION_GAME_ID` (`ragdoll-tycoon`) repo variable or secret and the `LEGION_DEPLOY_TOKEN` secret.
