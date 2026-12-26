// Server switches for features added by updates (docs/updates/safe-updates.md, section 2). Each new
// feature adds one row to SWITCHES and goes live switched off. Off means the game behaves as if the
// feature did not exist: hide it, but keep what players own in their save.
// The server decides; a page uses the values its room sent, and everything is off without a room.

// name -> what it turns on. Release 0B adds the switches themselves and no features.
export const SWITCHES = {}

// The live values, read by the rules and the presentation. Only names in SWITCHES appear.
export const switches = {}
let rev = 0

// Only known names, and only `true` turns one on: missing, unknown or damaged values are off.
export function readSwitches(raw) {
  const out = {}
  for (const name of Object.keys(SWITCHES)) out[name] = !!raw && typeof raw === 'object' && raw[name] === true
  return out
}

// Sets the live values; returns true when any of them changed.
export function setSwitches(raw) {
  const next = readSwitches(raw)
  const changed = Object.keys(next).some((k) => next[k] !== switches[k]) || Object.keys(switches).some((k) => !(k in next))
  if (!changed) return false
  for (const k of Object.keys(switches)) delete switches[k]
  Object.assign(switches, next)
  rev++
  return true
}

export const isOn = (name) => switches[name] === true
// Goes up by one on every change, so a room can tell its players cheaply.
export const switchesRev = () => rev

// A new feature that fails must not stop the game: its part is skipped (fallback) and the error is
// reported once per feature. Runs `fn` only while the feature's switch is on.
let report = (name, err) => console.warn(`[feature ${name}] failed; skipped`, err)
const failed = new Set()
export function setFeatureErrorReporter(fn) {
  report = fn
}
export function feature(name, fn, fallback) {
  if (!isOn(name)) return fallback
  try {
    return fn()
  } catch (err) {
    if (!failed.has(name)) {
      failed.add(name)
      try {
        report(name, err)
      } catch {
        // Reporting must not stop the game either.
      }
    }
    return fallback
  }
}

setSwitches(null)
