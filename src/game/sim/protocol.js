// The server room's wire format, shared by both ends (the backend copies src/sim). One binary
// snapshot per tick of the network: every fighter, the gates and machines, and the events since
// the last one. About 1.2 KB with a full map.
import { SIM } from '../config.js'
import { MUT_KEYS, SLOTS, TYPE_KEYS } from './base.js'
import { isGolden } from './rewards.js'

export const NET_RATE = 20 // snapshots and pose reports per second
export const ROOM_SIZE = 5
export const ROOM_NAME = 'ragdoll'

export const EVENT_TYPES = [
  'gateOpen', 'gateClose', 'gateLatch', 'buildStart', 'buildDone', 'cloneOut', 'brawlerIn', 'jump', 'land', 'windup', 'swing', 'blocked',
  'hit', 'injured', 'limb', 'down', 'death', 'respawn', 'home', 'reviveStart', 'reviveStop', 'revived', 'kick', 'evolve', 'brew',
  'golden', 'spree', 'crown', 'train',
]
const EVENT_ID = Object.fromEntries(EVENT_TYPES.map((t, i) => [t, i]))
export const KIND_NAMES = ['hero', 'clone', 'brawler']
export const WEAPON_IDS = ['longsword', 'katana', 'club']
const TEAM_EVENTS = new Set(['gateOpen', 'gateClose', 'gateLatch', 'buildStart', 'buildDone', 'cloneOut', 'evolve', 'brew', 'crown', 'train']) // v is a team

const TAU = Math.PI * 2
const wrap = (a) => a - Math.round(a / TAU) * TAU
const i16 = (v) => Math.max(-32767, Math.min(32767, Math.round(v)))
const u8 = (v) => Math.max(0, Math.min(255, Math.round(v)))
const u16 = (v) => Math.max(0, Math.min(65535, Math.round(v)))

const buffer = new ArrayBuffer(16384)
const view = new DataView(buffer)
const bytes = new Uint8Array(buffer)
const encoder = new TextEncoder()
const decoder = new TextDecoder()

// events: [{ type, a, b, x, y, z, dx, dz, v, flag, text }] with a/b fighter ids (-1 = none).
export function copyEvent(e) {
  return { type: e.type, a: e.a ? e.a.id : -1, b: e.b ? e.b.id : -1, x: e.x, y: e.y, z: e.z, dx: e.dx, dz: e.dz, v: e.v, flag: e.flag, text: e.text }
}

export function encodeSnapshot(sim, events) {
  let o = 0
  const B = (v) => view.setUint8(o++, v)
  const C = (v) => view.setInt8(o++, v)
  const S = (v) => (view.setInt16(o, i16(v)), (o += 2))
  const W = (v) => (view.setUint16(o, u16(v)), (o += 2))
  view.setFloat64(o, sim.time)
  o += 8
  for (const g of sim.gates) {
    B((g.want ? 1 : 0) | (g.solid ? 2 : 0) | (g.latched ? 4 : 0) | (g.locked ? 8 : 0))
    B(u8(g.p * 255))
  }
  // Bases: level and cauldron, then a byte per machine slot, and its progress once it stands.
  sim.teams.forEach((t, i) => {
    B(t.level | (t.cauldron ? 128 : 0))
    for (const m of sim.machines[i]) {
      const building = m.buildT >= 0
      B((m.built ? 1 : 0) | (m.solid ? 2 : 0) | (building ? 4 : 0) | ((TYPE_KEYS.indexOf(m.type) + 1) << 3))
      if (building) B(u8(m.buildT * 50))
      else if (m.built) B(u8(m.progress * 255))
    }
  })
  B(sim.crown + 1)
  const countAt = o++
  let n = 0
  for (const f of sim.fighters) {
    if (!f.active) continue
    n++
    B(f.id)
    W(f.uid & 0xffff)
    B(KIND_NAMES.indexOf(f.kind) | (isGolden(f) ? 128 : 0))
    C(f.team)
    B((f.grounded ? 1 : 0) | (f.sprinting ? 2 : 0) | (f.tutorial ? 4 : 0) | (f.player ? 8 : 0) | (f.ai.target >= 0 ? 16 : 0) | (f.intent.useFace ? 32 : 0) | (Math.hypot(f.kx, f.kz) > 2.5 ? 64 : 0) | (f.slowT > 0 ? 128 : 0))
    if (f.kind === 'clone') B(TYPE_KEYS.indexOf(f.type) | ((MUT_KEYS.indexOf(f.mut) + 1) << 5))
    S(f.x * 100)
    S(f.z * 100)
    S(f.y * 100)
    S(wrap(f.yaw) * 10000)
    S(f.vx * 100)
    S(f.vz * 100)
    S(f.vy * 100)
    W(f.hp * 10)
    W(f.maxHp * 10)
    B(f.state | (f.shield << 4))
    B(f.act)
    W(f.actT * 1000)
    B(f.attack)
    S(f.bladeAngle * 10000)
    B(WEAPON_IDS.indexOf(f.weapon))
    B(u8(f.protect * 20))
    B(u8(f.stun * 100))
    B(u8(f.hitstop * 500))
    B(f.armLost | (f.legLost << 4))
    B(u8(f.downT * 20))
    C(f.reviver)
    C(f.reviving)
    B(u8(f.reviveP * 255))
    B(u8(f.respawnT * 20))
    B(u8(f.hurtT * 20))
  }
  view.setUint8(countAt, n)
  const events8 = o++
  let ne = 0
  for (const e of events) {
    const id = EVENT_ID[e.type]
    if (id === undefined || ne >= 255 || o > buffer.byteLength - 128) continue
    ne++
    B(id)
    C(e.a)
    C(e.b)
    S(e.x * 100)
    S(e.y * 100)
    S(e.z * 100)
    C(Math.max(-127, Math.min(127, Math.round(e.dx * 100))))
    C(Math.max(-127, Math.min(127, Math.round(e.dz * 100))))
    S(e.v * 100)
    B(e.flag ? 1 : 0)
    const text = e.text ? encoder.encode(e.text).subarray(0, 48) : null
    B(text ? text.length : 0)
    if (text) {
      bytes.set(text, o)
      o += text.length
    }
  }
  view.setUint8(events8, ne)
  return bytes.slice(0, o)
}

// Heroes sit in fighter slots 0-4, one per seat: a client swaps its own with slot 0, so its hero is
// always fighters[0]. The same swap turns a local id back into the server's.
export const swapSlot = (id, seat) => (id === seat ? 0 : id === 0 ? seat : id)

// A client's x,z (world turned so its own base is base 0) back in the server's frame: the inverse of
// the turn decodeSnapshot() applies. Headings go the other way: server yaw = local yaw + the turn.
export function toServer(x, z, seat) {
  const turn = (seat * TAU) / ROOM_SIZE
  const c = Math.cos(turn)
  const s = Math.sin(turn)
  return [x * c + z * s, z * c - x * s]
}

// data: Uint8Array. `seat` rotates the world so this client's own base is base 0 (team 0).
export function decodeSnapshot(data, seat) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let o = 0
  const B = () => view.getUint8(o++)
  const C = () => view.getInt8(o++)
  const S = () => ((o += 2), view.getInt16(o - 2))
  const W = () => ((o += 2), view.getUint16(o - 2))
  const turn = (seat * TAU) / ROOM_SIZE
  const c = Math.cos(turn)
  const s = Math.sin(turn)
  const team = (t) => (t < 0 ? t : (t - seat + ROOM_SIZE) % ROOM_SIZE)
  const snap = { time: view.getFloat64(0), gates: [], bases: [], machines: [], fighters: new Array(SIM.maxFighters), events: [] }
  o = 8
  for (let i = 0; i < ROOM_SIZE; i++) {
    const bits = B()
    snap.gates[team(i)] = { want: !!(bits & 1), solid: !!(bits & 2), latched: !!(bits & 4), locked: !!(bits & 8), p: B() / 255 }
  }
  for (let i = 0; i < ROOM_SIZE; i++) {
    const base = B()
    snap.bases[team(i)] = { level: base & 127, cauldron: base > 127 }
    snap.machines[team(i)] = Array.from({ length: SLOTS }, () => {
      const bits = B()
      const v = bits & 5 ? B() : 0
      return { built: !!(bits & 1), solid: !!(bits & 2), type: TYPE_KEYS[(bits >> 3) - 1] ?? '', buildT: bits & 4 ? v / 50 : -1, progress: bits & 4 ? 0 : v / 255 }
    })
  }
  snap.crown = team(B() - 1)
  for (let n = B(); n > 0; n--) {
    const id = swapSlot(B(), seat)
    const uid = W()
    const kind = B()
    const f = { id, uid, kind: KIND_NAMES[kind & 127], team: team(C()) }
    const bits = B()
    f.grounded = !!(bits & 1)
    f.sprinting = !!(bits & 2)
    f.tutorial = !!(bits & 4)
    f.player = !!(bits & 8)
    f.targeting = !!(bits & 16)
    f.useFace = !!(bits & 32)
    f.tumbling = !!(bits & 64)
    f.slowed = !!(bits & 128)
    const kit = f.kind === 'clone' ? B() : 0
    f.type = f.kind === 'clone' ? TYPE_KEYS[kit & 31] : ''
    f.mut = kind & 128 ? 'golden' : (MUT_KEYS[(kit >> 5) - 1] ?? '')
    const x = S() / 100
    const z = S() / 100
    f.x = x * c - z * s
    f.z = z * c + x * s
    f.y = S() / 100
    f.yaw = wrap(S() / 10000 - turn)
    const vx = S() / 100
    const vz = S() / 100
    f.vx = vx * c - vz * s
    f.vz = vz * c + vx * s
    f.vy = S() / 100
    f.hp = W() / 10
    f.maxHp = W() / 10
    const life = B()
    f.state = life & 15
    f.shield = life >> 4
    f.act = B()
    f.actT = W() / 1000
    f.attack = B()
    f.bladeAngle = S() / 10000
    f.weapon = WEAPON_IDS[B()]
    f.protect = B() / 20
    f.stun = B() / 100
    f.hitstop = B() / 500
    const lost = B()
    f.armLost = lost & 15
    f.legLost = lost >> 4
    f.downT = B() / 20
    f.reviver = swapSlot(C(), seat)
    f.reviving = swapSlot(C(), seat)
    f.reviveP = B() / 255
    f.respawnT = B() / 20
    f.hurtT = B() / 20
    snap.fighters[id] = f
  }
  for (let n = B(); n > 0; n--) {
    const e = { type: EVENT_TYPES[B()], a: swapSlot(C(), seat), b: swapSlot(C(), seat) }
    const x = S() / 100
    e.y = S() / 100
    const z = S() / 100
    e.x = x * c - z * s
    e.z = z * c + x * s
    const dx = C() / 100
    const dz = C() / 100
    e.dx = dx * c - dz * s
    e.dz = dz * c + dx * s
    e.v = S() / 100
    e.flag = !!B()
    const len = B()
    e.text = len ? decoder.decode(data.subarray(o, o + len)) : ''
    o += len
    if (TEAM_EVENTS.has(e.type)) e.v = team(e.v)
    if (e.type === 'jump' || e.type === 'land' || e.type === 'windup') e.v = Math.round(e.v)
    snap.events.push(e)
  }
  return snap
}
