// AI controllers. Decisions run every few ticks (staggered); steering runs every tick and
// only writes fighter.intent, exactly like the player's input does.
import { AI, ATTACKS, GATE, GOLDEN, LIFE, LIVES, SIM, WORLD } from '../config.js'
import { TAU, angleDiff } from '../core/math.js'
import { BASES, localU, localV, regionOf, worldX, worldZ } from './layout.js'
import { ACT } from './fighter.js'
import { MAX_CAPACITY } from './base.js'
import { clearBetween, nextWaypoint, reachable } from './nav.js'

const MAXF = SIM.maxFighters
// Room for every hero and a full army at every base comes first.
const MAX_BRAWLERS = MAXF - WORLD.bases * (1 + MAX_CAPACITY)
export const HERO_MODE = { MUSTER: 0, RAID: 1, RETREAT: 2 }
const wp = { x: 0, z: 0 }
const near = new Int16Array(MAXF)

export class AIController {
  constructor(sim) {
    this.sim = sim
    this.attackers = new Int8Array(MAXF) // attack tokens in use per target
    this.wake = new Uint8Array(MAXF)
    this.brawlerT = 0
    this.golden = null // { f, uid } of the Golden Brawler on the field
    this.goldenT = this.goldenWait() // s to the next one
    for (let i = 1; i < sim.teams.length; i++) {
      const h = sim.fighters[sim.teams[i].hero]
      h.ai.modeT = i * -1.5 // stagger the opening sorties
    }
  }

  wakeTeam(team) {
    for (const f of this.sim.fighters) if (f.active && f.team === team) this.wake[f.id] = 1
  }

  update(dt) {
    const { sim } = this
    const F = sim.fighters
    this.attackers.fill(0)
    for (let i = 0; i < MAXF; i++) {
      const f = F[i]
      if (f.active && !f.player && f.standing && f.ai.token && f.ai.target >= 0) this.attackers[f.ai.target]++
    }
    for (let i = 0; i < MAXF; i++) {
      const f = F[i]
      if (!f.active || f.player || f.state === LIFE.DEAD) continue
      const a = f.ai
      a.cool -= dt
      a.modeT += dt
      a.wait -= dt
      a.detourT -= dt
      if (this.wake[i] || (sim.tick + i) % SIM.thinkEvery === 0) {
        this.wake[i] = 0
        this.think(f, SIM.thinkEvery * dt)
      }
      this.steer(f, dt)
    }
    this.populate(dt)
  }

  // --- Neutral Brawlers ----------------------------------------------------------------
  goldenWait() {
    const [min, max] = GOLDEN.every
    return min + this.sim.rng() * (max - min)
  }
  populate(dt) {
    const { sim } = this
    const g = this.golden
    if (g && !(g.f.alive && g.f.uid === g.uid)) {
      this.golden = null
      this.goldenT = this.goldenWait()
    }
    if (!this.golden && sim.director.tutorialDone) this.goldenT -= dt
    this.brawlerT -= dt
    if (this.brawlerT > 0) return
    let n = 0
    for (const f of sim.fighters) if (f.active && f.kind === 'brawler' && !f.tutorial) n++
    if (n >= Math.min(AI.brawlers, MAX_BRAWLERS)) return
    this.brawlerT = n < 3 ? 0.3 : AI.brawlerRespawn
    for (let tries = 0; tries < 8; tries++) {
      const a = sim.rng() * TAU
      const r = 4 + sim.rng() * (WORLD.centreRadius - 5)
      const x = Math.cos(a) * r
      const z = Math.sin(a) * r
      if (sim.fighters.some((p) => p.active && p.player && Math.hypot(x - p.x, z - p.z) < 9)) continue // never pop in on a player
      const b = sim.spawn('brawler', -1, x, z, sim.rng() * TAU)
      if (!b) return
      b.act = ACT.SPAWN
      b.protect = 0.5
      sim.emit('brawlerIn', b, null, x, 0, z)
      if (!this.golden && this.goldenT <= 0) this.gild(b)
      return
    }
  }

  // The next Brawler to arrive becomes the golden one.
  gild(b) {
    b.setType('', 'golden')
    b.hp = b.maxHp = b.stats.hp
    b.bait = this.sim.time + GOLDEN.grace
    this.golden = { f: b, uid: b.uid }
    this.sim.emit('golden', b, null, b.x, 1, b.z)
  }

  // --- Targets ----------------------------------------------------------------------------
  allowed(f, t) {
    // Until the tutorial is over the outside world leaves the player's team alone.
    const { director } = this.sim
    if (!director.tutorialDone) {
      if (t.team === 0 && !f.tutorial && f.lastAttacker !== t.id) return false
      if (f.team === 0 && !t.tutorial && t.lastAttacker !== this.sim.player.id) return false
    }
    // The Golden Brawler is the players' to find first; bots only defend themselves.
    if (t.bait > this.sim.time && f.team >= 0 && director.isBot(f.team) && f.lastAttacker !== t.id) return false
    return true
  }
  pickTarget(f, range, leader) {
    const { sim } = this
    let best = null
    let bs = Infinity
    const n = sim.query(f.x, f.z, range)
    for (let k = 0; k < n; k++) {
      const t = sim.fighters[sim.found[k]]
      if (!sim.canHurt(f, t) || t.protect > 0.6) continue
      const d = Math.hypot(t.x - f.x, t.z - f.z)
      if (d > range) continue
      if (leader && Math.hypot(t.x - leader.x, t.z - leader.z) > AI.leash) continue
      if (!reachable(f.x, f.z, t.x, t.z, sim.gates) || !this.allowed(f, t)) continue
      let s = d + this.attackers[t.id] * 1.6
      if (t.state === LIFE.DOWNED) s += t.reviver >= 0 ? 4 : 9
      if (t.id === f.ai.target) s -= 2.5
      if (t.id === f.lastAttacker) s -= 1.5
      if (s < bs) {
        bs = s
        best = t
      }
    }
    return best
  }
  enemiesNear(f, x, z, r) {
    const { sim } = this
    const n = sim.query(x, z, r)
    for (let k = 0; k < n; k++) {
      const t = sim.fighters[sim.found[k]]
      if (sim.canHurt(f, t) && t.state < LIFE.DOWNED && this.allowed(t, f) && Math.hypot(t.x - x, t.z - z) < r && reachable(t.x, t.z, x, z, sim.gates)) return true
    }
    return false
  }

  // --- Decisions ---------------------------------------------------------------------------------
  think(f, dt) {
    const { sim } = this
    const a = f.ai
    f.intent.useFace = false
    f.intent.reviveId = -1
    a.sprint = a.hurry = false
    if (f.state === LIFE.DOWNED) return this.crawl(f)

    this.unstick(f, dt)
    const hero = f.team >= 0 ? sim.fighters[sim.teams[f.team].hero] : null
    const leader = f.kind === 'clone' && hero && hero.active && hero.state !== LIFE.DEAD ? hero : null

    if (f.team >= 0 && this.reviveJob(f)) {
      this.dropTarget(f)
      return
    }
    if (f.kind === 'hero') this.heroMode(f)

    let range = AI.aggro[f.kind]
    if (f.tutorial) range = 60
    if (f.kind === 'hero' && a.mode === HERO_MODE.RETREAT) range = 2.6
    // Called back: a clone that has fallen too far behind breaks off.
    const lost = leader && Math.hypot(f.x - leader.x, f.z - leader.z) > AI.leash && reachable(f.x, f.z, leader.x, leader.z, sim.gates)
    const t = lost ? null : this.pickTarget(f, range, leader && reachable(f.x, f.z, leader.x, leader.z, sim.gates) ? leader : null)
    if (t) {
      if (a.target !== t.id || a.targetUid !== t.uid) {
        a.target = t.id
        a.targetUid = t.uid
        a.token = false
      }
      this.engage(f, t)
      return
    }
    this.dropTarget(f)
    if (f.kind === 'clone') this.follow(f, leader)
    else if (f.kind === 'hero') this.heroGoal(f)
    else this.roam(f)
  }

  dropTarget(f) {
    f.ai.target = -1
    f.ai.token = false
  }

  goal(f, x, z, stop, sprint = false) {
    const a = f.ai
    a.goalX = x
    a.goalZ = z
    a.stop = stop
    a.sprint = sprint
    a.hasGoal = nextWaypoint(f.x, f.z, x, z, this.sim.gates, wp, this.sim.blocks)
    a.wx = wp.x
    a.wz = wp.z
    return a.hasGoal
  }

  engage(f, t) {
    const { sim } = this
    const a = f.ai
    const dx = t.x - f.x
    const dz = t.z - f.z
    const d = Math.hypot(dx, dz) || 0.01
    const reach = sim.reachOf(f) + 0.1
    const clear = clearBetween(f.x, f.z, t.x, t.z, sim.gates)
    if (!a.token && a.cool <= 0 && this.attackers[t.id] < AI.maxAttackers && d < 7) {
      a.token = true
      a.chain = 1 + Math.floor(sim.rng() * AI.chain[f.kind])
      this.attackers[t.id]++
    }
    if (d < 5 && clear) {
      f.intent.useFace = true
      f.intent.faceYaw = Math.atan2(dx, dz)
    }
    if (a.token || d > 5) {
      // Aim for a spot at sword range on our own side of the target.
      const keep = Math.min(d, f.type ? 1.45 * Math.max(0.8, f.stats.reach) : 1.45)
      this.goal(f, t.x - (dx / d) * keep, t.z - (dz / d) * keep, 0.35, d > 7 && f.kind !== 'brawler')
      if (a.token && d < reach && clear && f.act === ACT.NONE && f.stun <= 0 && Math.abs(angleDiff(f.yaw, Math.atan2(dx, dz))) < 0.7) {
        f.intent.attack = true
        a.chain--
        if (a.chain <= 0) {
          const c = AI.cooldown[f.kind]
          a.token = false
          a.cool = c[0] + sim.rng() * (c[1] - c[0]) + ATTACKS[0].recover
        }
      }
      // A chained swing is asked for while the previous one is still finishing.
      else if (a.token && f.act === ACT.ATTACK && d < reach + 0.4 && a.chain > 0 && f.bufferT <= 0) {
        f.intent.attack = true
        a.chain--
      }
    } else {
      // Wait for a turn on a ring around the target, drifting sideways.
      const ang = Math.atan2(-dx, -dz) + a.strafe * 0.35
      if (sim.rng() < 0.03) a.strafe = -a.strafe
      const gx = t.x + Math.sin(ang) * AI.ringRadius
      const gz = t.z + Math.cos(ang) * AI.ringRadius
      if (regionOf(gx, gz) === regionOf(f.x, f.z)) this.goal(f, gx, gz, 0.4)
      else a.hasGoal = false
    }
  }

  follow(f, leader) {
    const { sim } = this
    const a = f.ai
    const b = BASES[f.team]
    const s = a.slot
    const inside = regionOf(f.x, f.z) === f.team
    if (leader && reachable(f.x, f.z, leader.x, leader.z, sim.gates)) {
      const row = 1 + ((s / 3) | 0)
      const col = (s % 3) - 1
      const back = AI.followGap * row + (col === 0 ? 1 : 0)
      const c = Math.cos(leader.yaw)
      const n = Math.sin(leader.yaw)
      let gx = leader.x - n * back + c * col * 1.9
      let gz = leader.z - c * back - n * col * 1.9
      if (regionOf(gx, gz) !== regionOf(leader.x, leader.z)) {
        gx = leader.x
        gz = leader.z
      }
      const d = Math.hypot(gx - f.x, gz - f.z)
      this.goal(f, gx, gz, a.moving ? 0.5 : 1.5, d > 6 || leader.sprinting)
      a.hurry = d > 6 // the hero is faster: clones left behind get a burst to catch up
      if (d < 1.5) {
        f.intent.useFace = true
        f.intent.faceYaw = leader.yaw
      }
      return
    }
    // Cut off from the hero (or the hero is dead): hold a calm line by our gate.
    const u = ((s % 3) - 1) * 1.9
    const v = inside ? WORLD.halfD - 3 - ((s / 3) | 0) * 1.6 : WORLD.halfD + 4.2 + ((s / 3) | 0) * 1.6
    this.goal(f, worldX(b, u, v), worldZ(b, u, v), a.moving ? 0.35 : 1.1)
    if (Math.hypot(worldX(b, u, v) - f.x, worldZ(b, u, v) - f.z) < 1.1) {
      f.intent.useFace = true
      f.intent.faceYaw = b.yaw
    }
  }

  roam(f) {
    const a = f.ai
    if (f.tutorial) {
      const p = this.sim.player
      if (p.alive) this.goal(f, p.x, p.z, 2)
      else a.hasGoal = false
      return
    }
    // A Brawler that wandered into a base leaves again; if the gate is shut it waits by it.
    if (a.wait > 0) return
    const ang = this.sim.rng() * TAU
    const r = Math.sqrt(this.sim.rng()) * WORLD.centreRadius
    a.wait = 2.5 + this.sim.rng() * 3
    if (!this.goal(f, Math.cos(ang) * r, Math.sin(ang) * r, 0.8)) this.waitAtGate(f)
  }
  waitAtGate(f) {
    const rg = regionOf(f.x, f.z)
    if (rg < 0) return
    const b = BASES[rg]
    const u = ((f.id % 5) - 2) * 1.5
    this.goal(f, worldX(b, u, WORLD.halfD - 3.4), worldZ(b, u, WORLD.halfD - 3.4), 0.9)
  }

  // --- Rival heroes ---------------------------------------------------------------------------------
  heroMode(f) {
    const { sim } = this
    const a = f.ai
    const gate = sim.gates[f.team]
    const home = regionOf(f.x, f.z) === f.team
    const clones = sim.cloneCount(f.team)
    const set = (m) => {
      a.mode = m
      a.modeT = 0
      a.wait = 0
    }
    if (!home && !gate.want) {
      this.operate(f, true) // eased out of the doorway as it shut: open up again
      return
    }
    if (a.mode === HERO_MODE.RAID) {
      const weak = f.hp < f.maxHp * 0.3
      if (a.modeT > 9 && (weak || clones === 0) && !home) set(HERO_MODE.RETREAT)
    } else if (a.mode === HERO_MODE.RETREAT) {
      if (home && localV(BASES[f.team], f.x, f.z) < WORLD.halfD - 1.5) set(HERO_MODE.MUSTER)
      else if (a.modeT > 16) set(HERO_MODE.RAID)
    } else {
      const ready = clones >= 2 && a.modeT > 3
      if (!home) set(HERO_MODE.RAID)
      else if (ready || a.modeT > AI.musterMax || (gate.solid && gate.closedFor > AI.closedMax)) {
        if (!gate.want) this.operate(f, true)
        else if (!gate.solid) set(HERO_MODE.RAID)
      } else if (this.outsiderInside(f.team)) {
        if (!gate.want) this.operate(f, true) // never lock somebody in
      } else if (gate.want && a.modeT < 4 && gate.p >= 1 && localV(BASES[f.team], f.x, f.z) < WORLD.halfD - 1.2 && this.threatOutside(f)) this.operate(f, false)
    }
  }
  operate(f, open) {
    const b = BASES[f.team]
    if (Math.hypot(localU(b, f.x, f.z), localV(b, f.x, f.z) - WORLD.halfD) < GATE.range) this.sim.useGate(f, open)
    else f.ai.wait = 0
  }
  outsiderInside(team) {
    for (const f of this.sim.fighters) if (f.alive && f.team !== team && regionOf(f.x, f.z) === team) return true
    return false
  }
  threatOutside(f) {
    const b = BASES[f.team]
    const { sim } = this
    const n = sim.query(worldX(b, 0, WORLD.halfD + 5), worldZ(b, 0, WORLD.halfD + 5), 9)
    for (let k = 0; k < n; k++) {
      const t = sim.fighters[sim.found[k]]
      if (sim.canHurt(f, t) && t.standing) return true
    }
    return false
  }
  heroGoal(f) {
    const { sim } = this
    const a = f.ai
    const b = BASES[f.team]
    if (!sim.gates[f.team].want && regionOf(f.x, f.z) !== f.team) {
      this.goal(f, worldX(b, 0, WORLD.halfD + 1.9), worldZ(b, 0, WORLD.halfD + 1.9), 0.6)
      return
    }
    if (a.mode === HERO_MODE.RAID) {
      if (a.wait > 0) {
        this.goal(f, a.goalX, a.goalZ, 1)
        return
      }
      a.wait = 5 + sim.rng() * 5
      const ang = sim.rng() * TAU
      const r = 3 + sim.rng() * (WORLD.centreRadius - 6)
      this.goal(f, Math.cos(ang) * r, Math.sin(ang) * r, 1)
      return
    }
    // Muster and retreat both head for the post just inside the gate.
    this.goal(f, worldX(b, 1.1, WORLD.halfD - 2.3), worldZ(b, 1.1, WORLD.halfD - 2.3), a.moving ? 0.35 : 0.8, a.mode === HERO_MODE.RETREAT)
    if (a.mode === HERO_MODE.MUSTER) {
      f.intent.useFace = !a.moving
      f.intent.faceYaw = b.yaw
    }
  }

  // --- Reviving -----------------------------------------------------------------------------------------
  reviveJob(f) {
    const { sim } = this
    if (f.stun > 0) return false
    const medic = f.stats.revive > 1 // looks further, and goes even when somebody else already is
    let best = null
    let bd = medic ? 20 : 13
    for (const t of sim.fighters) {
      if (!t.active || t.state !== LIFE.DOWNED || t.team !== f.team || t === f) continue
      if (t.reviver >= 0 && t.reviver !== f.id) continue
      const d = Math.hypot(t.x - f.x, t.z - f.z) - (t.kind === 'hero' ? 4 : 0)
      if (d >= bd || t.downT < d / 5) continue
      if (!reachable(f.x, f.z, t.x, t.z, sim.gates)) continue
      if (!medic && this.claimed(f, t)) continue
      bd = d
      best = t
    }
    if (!best || this.enemiesNear(f, best.x, best.z, LIVES.safeRadius)) {
      f.ai.reviveId = -1
      return false
    }
    f.ai.reviveId = best.id
    const dx = best.x - f.x
    const dz = best.z - f.z
    const d = Math.hypot(dx, dz) || 0.01
    if (d < LIVES.reviveRange - 0.3 && clearBetween(f.x, f.z, best.x, best.z, sim.gates)) {
      f.intent.reviveId = best.id
      f.ai.hasGoal = false
    } else this.goal(f, best.x - (dx / d) * 1.1, best.z - (dz / d) * 1.1, 0.3, true)
    return true
  }
  // Another ally is already on the way and closer.
  claimed(f, t) {
    const mine = Math.hypot(t.x - f.x, t.z - f.z)
    for (const o of this.sim.fighters) {
      if (o === f || !o.active || o.team !== f.team || !o.standing || o.player || o.ai.reviveId !== t.id) continue
      if (Math.hypot(t.x - o.x, t.z - o.z) <= mine) return true
    }
    return false
  }

  crawl(f) {
    // Crawl toward the nearest standing ally, else away from trouble.
    const { sim } = this
    this.dropTarget(f)
    f.ai.reviveId = -1
    let best = null
    let bd = 16
    for (const t of sim.fighters) {
      if (t === f || !t.standing || t.team !== f.team || !reachable(f.x, f.z, t.x, t.z, sim.gates)) continue
      const d = Math.hypot(t.x - f.x, t.z - f.z)
      if (d < bd) {
        bd = d
        best = t
      }
    }
    if (best) this.goal(f, best.x, best.z, 1)
    else this.goal(f, f.x + Math.sin(f.yaw) * 2, f.z + Math.cos(f.yaw) * 2, 0.5)
  }

  // --- Steering --------------------------------------------------------------------------------------------
  // If a fighter wants to move but goes nowhere, step around whatever is in the way.
  unstick(f, dt) {
    const a = f.ai
    if (!a.moving || f.stun > 0 || f.act !== ACT.NONE) {
      a.stuckT = 0
      a.sx = f.x
      a.sz = f.z
      return
    }
    a.stuckT += dt
    if (a.stuckT < 0.9) return
    if (Math.hypot(f.x - a.sx, f.z - a.sz) < 0.45) {
      a.detour = -a.detour
      a.detourT = 0.55
      this.sim.stats.stuck++
      // Somebody already stands where we want to be: close enough, so settle down.
      if (a.target < 0 && a.reviveId < 0 && Math.hypot(a.goalX - f.x, a.goalZ - f.z) < 3) a.rest = 1.6
    }
    a.stuckT = 0
    a.sx = f.x
    a.sz = f.z
  }

  steer(f, dt) {
    const it = f.intent
    const a = f.ai
    if (!a.hasGoal) {
      a.moving = false
      it.mx = it.mz = 0
      it.sprint = false
      return
    }
    const gd = Math.hypot(a.goalX - f.x, a.goalZ - f.z)
    if (a.rest > 0) a.rest -= dt
    if (gd < a.stop || (a.rest > 0 && a.target < 0)) {
      a.moving = false
      it.mx = it.mz = 0
      return
    }
    let dx = a.wx - f.x
    let dz = a.wz - f.z
    const d = Math.hypot(dx, dz)
    if (d < 0.12) {
      it.mx = it.mz = 0
      return
    }
    dx /= d
    dz /= d
    if (a.detourT > 0) {
      const c = Math.cos(1.25 * a.detour)
      const s = Math.sin(1.25 * a.detour)
      const nx = dx * c + dz * s
      dz = dz * c - dx * s
      dx = nx
    }
    // Personal space: ease away from neighbours before bodies touch.
    if (f.state < LIFE.DOWNED && (this.sim.tick + f.id) % 3 === 0) {
      a.avx = a.avz = 0
      const n = this.sim.query(f.x, f.z, 1.5)
      for (let k = 0; k < n; k++) near[k] = this.sim.found[k]
      for (let k = 0; k < n; k++) {
        const t = this.sim.fighters[near[k]]
        if (t === f || t.state >= LIFE.DOWNED || t.id === a.target) continue
        const ox = f.x - t.x
        const oz = f.z - t.z
        const od = Math.hypot(ox, oz)
        if (od > 1.5 || od < 1e-3) continue
        const w = (1.5 - od) / 1.5 / od
        a.avx += ox * w
        a.avz += oz * w
      }
    }
    // Neighbours may turn a fighter aside but never hold it back, or two could wait on each other.
    let ax = (a.avx || 0) * 0.9
    let az = (a.avz || 0) * 0.9
    const against = ax * dx + az * dz
    if (against < 0) {
      ax -= dx * against
      az -= dz * against
    }
    dx += ax
    dz += az
    const l = Math.hypot(dx, dz)
    // Slow into the goal so nobody overshoots and wobbles.
    const ease = gd < 1.2 ? Math.max(0.35, gd / 1.2) : 1
    a.moving = true
    if (l > 0.05) {
      const k = (Math.min(1, l) / l) * ease
      it.mx = dx * k
      it.mz = dz * k
    }
    it.sprint = a.sprint && gd > 3
  }
}
