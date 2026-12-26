// The rules of a base: its level, Clone Machines, owned clone types, cauldron and mutations.
// Every purchase, evolution, assignment and mutation roll happens here, in solo play and on the
// server alike; a client in a room only asks for them.
import { BASE_LEVELS, BODY, BOT_LEVELS, CLONE_TYPES, FIRST_MUTANT, GOLDEN, KINDS, LIFE, MUTATIONS, TRAINING, WORLD } from '../config.js'
import { BASES, localU, localV, regionOf, worldX, worldZ } from './layout.js'

export const TYPE_KEYS = Object.keys(CLONE_TYPES)
export const MUT_KEYS = Object.keys(MUTATIONS)
export const MAX_LEVEL = BASE_LEVELS.length - 1
export const SLOTS = Math.max(...BASE_LEVELS.map((l) => l.machines))
export const MAX_TRAINING = TRAINING.prices.length
export const MAX_CAPACITY = Math.max(...BASE_LEVELS.map((l) => l.capacity))

const known = (type) => typeof type === 'string' && Object.hasOwn(CLONE_TYPES, type)
const bit = (type) => 1 << TYPE_KEYS.indexOf(type)
export const levelOf = (team) => BASE_LEVELS[team.level]
export const owns = (team, type) => known(type) && (team.owned & bit(type)) !== 0
// The base level that opens a clone type or a machine slot.
export const unlockLevel = (type) => BASE_LEVELS.findIndex((l) => l.unlocks.includes(type))
export const slotLevel = (slot) => BASE_LEVELS.findIndex((l) => l.machines > slot)

// --- Fighting stats ---------------------------------------------------------------------------
const cache = new Map()
// level: how far this clone type is trained.
export function statsOf(kind, type = '', mut = '', level = 0) {
  const key = `${kind}/${type}/${mut}/${level}`
  let s = cache.get(key)
  if (s) return s
  const k = KINDS[kind]
  const t = CLONE_TYPES[type] ?? {}
  const m = (kind === 'brawler' && mut ? GOLDEN : MUTATIONS[mut]) ?? {}
  const trained = 1 + TRAINING.step * level
  const x = (name) => (t[name] ?? 1) * (m[name] ?? 1)
  const size = m.size ?? 1
  s = {
    hp: Math.round(k.hp * x('hp') * trained), damage: k.damage * x('damage') * trained, speed: k.speed * x('speed'), reach: x('reach') * (1 + (size - 1) * 0.6),
    attack: x('attack'), knock: x('knock'), revive: x('revive'), arc: t.arc ?? 1, style: t.style ?? '',
    type, mut, slow: m.slow ?? 0, w: (t.w ?? 1) * size, h: (t.h ?? 1) * size,
  }
  s.radius = BODY.radius * Math.min(1.6, s.w)
  cache.set(key, s)
  return s
}
export const cloneName = (f) => `${f.mut ? `${MUTATIONS[f.mut].name} ` : ''}${CLONE_TYPES[f.type]?.name ?? 'Clone'}`

// --- State ------------------------------------------------------------------------------------
export function clearBase(sim, i) {
  Object.assign(sim.teams[i], { owned: bit('clone'), cauldron: false, brews: -1 })
  sim.teams[i].training.fill(0)
  for (const m of sim.machines[i]) Object.assign(m, { type: '', built: false, solid: false, buildT: -1, progress: 0, claim: false, hold: false, fast: false, last: 0 })
  sim.machines[i][0].type = 'clone'
  setLevel(sim, i, 0)
}
export function setLevel(sim, i, level) {
  const t = sim.teams[i]
  t.level = level
  t.capacity = levelOf(t).capacity
  refreshBlocks(sim, i)
}

// What stands in the way inside and at the corners of a base, for collision, paths and the camera.
export function refreshBlocks(sim, i) {
  const list = []
  const t = sim.teams[i]
  sim.machines[i].forEach((m, s) => m.solid && list.push({ ...WORLD.machines[s], r: WORLD.machine.r, h: 4.4 }))
  const c = WORLD.cauldron
  if (t.cauldron) list.push({ u: c.u, v: c.v, r: c.r, h: 0 }, { u: c.u, v: c.v + c.stirrer, r: 0.55, h: 0 })
  const r = levelOf(t).tower
  if (r) for (const [u, v] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) list.push({ u: u * (WORLD.halfW + 0.3), v: v * (WORLD.halfD + 0.3), r, h: 0, wall: true })
  sim.blocks[i] = list
}

export function usedCapacity(sim, i) {
  let n = 0
  for (const f of sim.fighters) if (f.active && f.kind === 'clone' && f.team === i && f.state !== LIFE.DEAD) n += CLONE_TYPES[f.type].capacity
  return n
}

// --- What a base owner may do. Each returns '' when done, or the reason it was refused. -----------
export function checkEvolve(sim, i) {
  const t = sim.teams[i]
  if (t.level >= MAX_LEVEL) return 'max'
  if (!sim.director.open(i)) return 'early'
  return t.cash < BASE_LEVELS[t.level + 1].cost ? 'cash' : ''
}
export function evolve(sim, i) {
  const no = checkEvolve(sim, i)
  if (no) return no
  const t = sim.teams[i]
  t.cash -= BASE_LEVELS[t.level + 1].cost
  const had = levelOf(t).machines
  setLevel(sim, i, t.level + 1)
  for (let s = had; s < levelOf(t).machines; s++) sim.startBuild(i, s)
  sim.emit('evolve', null, null, BASES[i].cx, 0, BASES[i].cz, 0, 0, i)
  return ''
}

export function checkBuy(sim, i, type) {
  const t = sim.teams[i]
  if (!known(type)) return 'unknown'
  if (owns(t, type)) return 'owned'
  if (!sim.director.open(i)) return 'early'
  if (unlockLevel(type) > t.level) return 'locked'
  return t.cash < CLONE_TYPES[type].price ? 'cash' : ''
}
// One payment, owned for good. A new type goes straight into an empty machine if there is one.
export function buyClone(sim, i, type) {
  const no = checkBuy(sim, i, type)
  if (no) return no
  const t = sim.teams[i]
  t.cash -= CLONE_TYPES[type].price
  t.owned |= bit(type)
  const empty = sim.machines[i].findIndex((m, s) => s < levelOf(t).machines && !m.type)
  if (empty >= 0) assignClone(sim, i, empty, type)
  return ''
}
export function assignClone(sim, i, slot, type) {
  const t = sim.teams[i]
  if (!Number.isInteger(slot) || slot < 0 || slot >= SLOTS) return 'unknown'
  if (slot >= levelOf(t).machines) return 'locked'
  if (!owns(t, type)) return 'unowned'
  const m = sim.machines[i][slot]
  if (m.type !== type) Object.assign(m, { type, progress: 0, claim: false })
  return ''
}
// --- Clone Training ---
export const trainingOf = (team, type) => team.training[TYPE_KEYS.indexOf(type)] ?? 0
export const trainingPrice = (team, type) => TRAINING.prices[trainingOf(team, type)] ?? 0
export function checkTrain(sim, i, type) {
  const t = sim.teams[i]
  if (!known(type)) return 'unknown'
  if (!owns(t, type)) return 'unowned'
  if (!sim.director.open(i)) return 'early'
  if (trainingOf(t, type) >= MAX_TRAINING) return 'max'
  return t.cash < trainingPrice(t, type) ? 'cash' : ''
}
export function trainClone(sim, i, type) {
  const no = checkTrain(sim, i, type)
  if (no) return no
  const t = sim.teams[i]
  t.cash -= trainingPrice(t, type)
  const level = ++t.training[TYPE_KEYS.indexOf(type)]
  // The clones already out there improve too, and feel it at once.
  for (const f of sim.fighters) {
    if (!f.active || f.kind !== 'clone' || f.team !== i || f.type !== type || f.state === LIFE.DEAD) continue
    f.setType(type, f.mut, level)
    if (f.state !== LIFE.DOWNED) f.hp += f.stats.hp - f.maxHp
    f.maxHp = f.stats.hp
  }
  sim.emit('train', null, null, BASES[i].cx, 0, BASES[i].cz, 0, 0, i, false, type)
  return ''
}
// The training of every type as one short word ("0a30000"), for the wire.
export const trainingCode = (team) => Array.from(team.training, (n) => n.toString(36)).join('')
export const readTraining = (team, code) => [...code].forEach((c, k) => (team.training[k] = parseInt(c, 36) || 0))

// --- What to save up for: { name, price, ready }, or null when everything is bought -----------------
// The cheapest thing still out of reach: base levels and clones first, training once those are all
// owned. ready: how many of them the player can pay for now.
export function nextUnlock(sim, i) {
  const t = sim.teams[i]
  let list = TYPE_KEYS.filter((k) => !owns(t, k) && unlockLevel(k) <= t.level).map((k) => ({ name: `${CLONE_TYPES[k].name} Clone`, price: CLONE_TYPES[k].price }))
  if (t.level < MAX_LEVEL) list.push({ name: BASE_LEVELS[t.level + 1].name, price: BASE_LEVELS[t.level + 1].cost })
  if (!list.length) list = TYPE_KEYS.filter((k) => trainingOf(t, k) < MAX_TRAINING).map((k) => ({ name: `${CLONE_TYPES[k].name} Training ${trainingOf(t, k) + 1}`, price: trainingPrice(t, k) }))
  if (!list.length) return null
  list.sort((a, b) => a.price - b.price)
  const ready = list.filter((o) => o.price <= t.cash).length
  return { ...(list[ready] ?? list[ready - 1]), ready }
}

export function buildCauldron(sim, i) {
  const t = sim.teams[i]
  if (t.cauldron || !sim.director.open(i)) return
  t.cauldron = true
  t.brews = 0
  refreshBlocks(sim, i)
  sim.emit('brew', null, null, worldX(BASES[i], WORLD.cauldron.u, WORLD.cauldron.v), 0, worldZ(BASES[i], WORLD.cauldron.u, WORLD.cauldron.v), 0, 0, i)
}
export function rollMutation(sim, i) {
  const t = sim.teams[i]
  if (!t.cauldron) return ''
  // brews: plain clones since the cauldron was built, -1 once the first mutant is out.
  const lucky = sim.rng() < levelOf(t).mutation || t.brews >= FIRST_MUTANT - 1
  if (t.brews >= 0) t.brews = lucky ? -1 : t.brews + 1
  if (!lucky) return ''
  let r = sim.rng() * MUT_KEYS.reduce((n, k) => n + MUTATIONS[k].share, 0)
  for (const k of MUT_KEYS) if ((r -= MUTATIONS[k].share) < 0) return k
  return MUT_KEYS[0]
}

// --- Where a hero stands ------------------------------------------------------------------------
const from = (f, u, v) => Math.hypot(localU(BASES[f.team], f.x, f.z) - u, localV(BASES[f.team], f.x, f.z) - v)
export function onCauldronPad(f, slack = 0) {
  return f.standing && from(f, WORLD.cauldron.padU, WORLD.cauldron.padV) < WORLD.cauldron.padR + slack
}
// The machine whose TEAM pad this hero stands on, or -1.
export function teamPadAt(sim, f) {
  if (!f.standing || !sim.director.open(f.team)) return -1
  const { dv, half } = WORLD.teamPad
  const u = localU(BASES[f.team], f.x, f.z)
  const v = localV(BASES[f.team], f.x, f.z)
  return sim.machines[f.team].findIndex((m, s) => m.built && Math.abs(u - WORLD.machines[s].u) < half + 0.15 && Math.abs(v - WORLD.machines[s].v - dv) < half + 0.15)
}
export function nearBoard(f, range = 5.2) {
  return f.standing && regionOf(f.x, f.z) === f.team && from(f, WORLD.board.u, WORLD.board.v) < range
}

export function nearChest(f, slack = 0) {
  return f.standing && regionOf(f.x, f.z) === f.team && from(f, WORLD.chest.u, WORLD.chest.v) < WORLD.chest.reach + slack
}

// --- Saving -------------------------------------------------------------------------------------
export function packBase(sim, i) {
  const t = sim.teams[i]
  return { baseLevel: t.level, clones: TYPE_KEYS.filter((k) => owns(t, k)), machines: sim.machines[i].map((m) => m.type), cauldron: t.cauldron, brews: t.brews, training: Object.fromEntries(TYPE_KEYS.filter((k) => trainingOf(t, k)).map((k) => [k, trainingOf(t, k)])) }
}
// Saves from before base levels have none of these fields and start as a Camp. Nothing a save says
// is trusted beyond what its level allows.
export function loadBase(sim, i, save) {
  clearBase(sim, i)
  const t = sim.teams[i]
  const level = Number(save?.baseLevel)
  setLevel(sim, i, Number.isFinite(level) ? Math.min(MAX_LEVEL, Math.max(0, Math.floor(level))) : 0)
  if (Array.isArray(save?.clones)) for (const k of save.clones) if (known(k) && unlockLevel(k) <= t.level) t.owned |= bit(k)
  if (Array.isArray(save?.machines)) save.machines.slice(0, levelOf(t).machines).forEach((k, s) => owns(t, k) && (sim.machines[i][s].type = k))
  t.cauldron = save?.cauldron === true
  // A cauldron from before the promised mutant has no count: its owner has long seen some.
  if (t.cauldron && Number.isInteger(save.brews) && save.brews >= 0) t.brews = Math.min(save.brews, FIRST_MUTANT - 1)
  TYPE_KEYS.forEach((k, n) => {
    const level = Number(save?.training?.[k])
    if (owns(t, k) && level > 0) t.training[n] = Math.min(MAX_TRAINING, Math.floor(level))
  })
  finishAll(sim, i)
}
function finishAll(sim, i) {
  for (let s = 0; s < levelOf(sim.teams[i]).machines; s++) sim.finishBuild(i, s)
  refreshBlocks(sim, i)
}

// A solo rival's base: near the player's level.
export function botBase(sim, i, playerLevel) {
  setBotBase(sim, i, Math.min(MAX_LEVEL, Math.max(0, playerLevel + BOT_LEVELS[i])))
}
// A bot's base at this level, with a mix of the clones open to it.
export function setBotBase(sim, i, level) {
  clearBase(sim, i)
  const t = sim.teams[i]
  setLevel(sim, i, level)
  const open = TYPE_KEYS.filter((k) => unlockLevel(k) <= t.level)
  t.owned = open.reduce((n, k) => n | bit(k), 0)
  t.cauldron = t.level > 0
  for (let s = 0; s < levelOf(t).machines; s++) sim.machines[i][s].type = open.splice(Math.floor(sim.rng() * open.length), 1)[0]
  finishAll(sim, i)
}

// --- The guided first steps, read off the state of the base, so any order works --------------------
export const GUIDE = { CAULDRON: 'cauldron', MACHINE: 'machine', BOXER: 'boxer', EVOLVE: 'evolve', SECOND: 'second' }
const GUIDES = new Set(Object.values(GUIDE))
export const isGuide = (stage) => GUIDES.has(stage)
export function guideStage(sim, i) {
  const t = sim.teams[i]
  if (!t.cauldron) return GUIDE.CAULDRON
  if (!owns(t, 'boxer')) return teamPadAt(sim, sim.fighters[t.hero]) >= 0 ? GUIDE.BOXER : GUIDE.MACHINE
  if (t.level < 1) return GUIDE.EVOLVE
  if (!sim.machines[i][1].type) return GUIDE.SECOND
  return ''
}
// Where the guide arrows lead, in base space.
export function guidePoint(stage) {
  const pad = (s) => [WORLD.machines[s].u, WORLD.machines[s].v + WORLD.teamPad.dv]
  if (stage === 'pad') return [WORLD.pad.u, WORLD.pad.v]
  if (stage === GUIDE.CAULDRON) return [WORLD.cauldron.padU, WORLD.cauldron.padV]
  if (stage === GUIDE.MACHINE) return pad(0)
  if (stage === GUIDE.EVOLVE) return [WORLD.board.u + 2.3, WORLD.board.v + 2.3]
  if (stage === GUIDE.SECOND) return pad(1)
  return null
}
