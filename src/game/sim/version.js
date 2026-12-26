// The version of the game rules and network format, shared by the page and the server (the backend's
// `npm run sync` copies it). A page joins a room only with the server's own number: one from another
// build is refused and reloads (docs/updates/safe-updates.md, section 4).
// Raise it by one whenever anything in src/sim, config.js or core/math.js changes; a test in
// test/safety.test.js fails until it is raised.
export const GAME_VERSION = 1 // release 0B

// The close code of a join refused for its version.
export const VERSION_REFUSED = 4426

// Should a page that says it is `v` be refused? Pages from before 0B send no number: refused in
// production; outside it, local tools and tests that join without one are let in.
export function refuseVersion(v, production) {
  if (v === undefined || v === null) return production
  return v !== GAME_VERSION
}
