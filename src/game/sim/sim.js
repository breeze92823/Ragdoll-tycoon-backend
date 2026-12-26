// The game simulation: no rendering, no DOM, fixed timestep. Controllers (player input, AI,
// later network peers) only write `fighter.intent`; everything the presentation needs comes
// from fighter state plus the event queue.
import { ATTACKS, BODY, CLONE_TYPES, COMBAT, FROST_SLOW, GATE, KINDS, LIFE, LIVES, MACHINE, MOVE, PHYSICS, PLAYER_HP, REGEN, SIM, TEAMS, WEAPONS, WORLD } from '../config.js'
import { angleDiff, clamp, damp, makeRng, TAU } from '../core/math.js'
import { BASES, localU, localV, regionOf, worldX, worldZ } from './layout.js'
import { ACT, Fighter } from './fighter.js'
import { clearBetween, collide } from './nav.js'
import { AIController } from './ai.js'
import { Director } from './director.js'
import { clearBase, cloneName, nearBoard, nearChest, checkEvolve, refreshBlocks, rollMutation, SLOTS, teamPadAt, trainingOf, TYPE_KEYS, usedCapacity } from './base.js'
import { isGolden } from './rewards.js'

const CELL = 4
const GRID = 48
const HALF = (GRID * CELL) / 2
const MAXF = SIM.maxFighters

export class Sim {
  constructor({ seed = 1, save = null } = {}) {
    this.net = false // true on a client of a server room: nothing is decided here (see netgame.js)
    this.cashMult = 1 // server events (Double Coins weekends)
    this.privs = [] // [seat, event] for one player only (server)
    this.fighters = Array.from({ length: MAXF }, (_, i) => new Fighter(i))
    this.head = new Int16Array(GRID * GRID)
    this.next = new Int16Array(MAXF)
    this.found = new Int16Array(MAXF) // result buffer of query()
    this.events = Array.from({ length: 256 }, () => ({ type: '' }))
    this.teams = TEAMS.map((t, i) => ({ index: i, name: t.name, hero: -1, cash: 0, kills: 0, level: 0, capacity: 0, owned: 0, cauldron: false, brews: -1, training: new Uint8Array(TYPE_KEYS.length), spree: 0 }))
    this.crown = -1 // team whose hero has the longest kill spree
    this.gates = BASES.map(() => ({}))
    this.machines = BASES.map(() => Array.from({ length: SLOTS }, () => ({}))) // [team][slot]
    this.blocks = BASES.map(() => [])
    this.load(seed, save)
  }

  // Starts a fresh match in place: views keep their references to fighters, gates and machines.
  load(seed = 1, save = null) {
    this.net = false
    this.rng = makeRng(seed)
    this.time = 0
    this.tick = 0
    this.acc = 0
    this.alpha = 0
    this.uid = (this.uid ?? 0) + 1
    this.swing = (this.swing ?? 0) + 1
    this.eventCount = 0
    this.privs.length = 0
    this.stats = { stuck: 0, gateLeaks: 0, dropped: 0 }
    for (const f of this.fighters) {
      f.reset('clone', -1, 0, 0, 0, 1)
      f.active = false
    }
    for (const [i, t] of this.teams.entries()) Object.assign(t, { name: TEAMS[i].name, cash: 0, kills: 0, spree: 0 })
    this.crown = -1
    for (const g of this.gates) Object.assign(g, { want: false, p: 0, solid: true, latched: true, locked: false, closedFor: 0 })
    for (let i = 0; i < this.teams.length; i++) clearBase(this, i)

    for (let i = 0; i < this.teams.length; i++) {
      const b = BASES[i]
      const s = i === 0 ? WORLD.playerSpawn : WORLD.heroSpawn
      const h = this.spawn('hero', i, worldX(b, s.u, s.v), worldZ(b, s.u, s.v), i === 0 ? b.yaw + Math.PI : b.yaw)
      this.teams[i].hero = h.id
      if (i === 0) h.player = true
    }
    this.player = this.fighters[this.teams[0].hero]
    this.player.hp = this.player.maxHp = PLAYER_HP

    this.ai = new AIController(this)
    this.director = new Director(this, save)
    this.buildGrid() // queries must work before the first step
  }

  // A message for one player only (server rooms).
  priv(team, event) {
    this.privs.push([team, event])
  }

  // Back up where they fell (rewarded revive).
  reviveAt(f, x, z) {
    this.respawn(f)
    f.x = f.px = x
    f.z = f.pz = z
    f.protect = LIVES.respawnProtect + 1
  }

  // --- Events ------------------------------------------------------------------
  emit(type, a = null, b = null, x = 0, y = 0, z = 0, dx = 0, dz = 0, v = 0, flag = false, text = '') {
    if (this.eventCount >= this.events.length) {
      this.stats.dropped++
      return
    }
    const e = this.events[this.eventCount++]
    e.type = type
    e.a = a
    e.b = b
    e.x = x
    e.y = y
    e.z = z
    e.dx = dx
    e.dz = dz
    e.v = v
    e.flag = flag
    e.text = text
  }

  nameOf(f) {
    if (!f) return ''
    if (f.kind === 'brawler') return isGolden(f) ? 'Golden Brawler' : 'Brawler'
    if (f.kind === 'hero') return this.teams[f.team].name
    return f.team === 0 ? `Your ${cloneName(f)}` : `${this.teams[f.team].name}'s ${cloneName(f)}`
  }

  // --- Main step -----------------------------------------------------------------
  update(dt) {
    this.acc = Math.min(this.acc + dt, SIM.step * SIM.maxSteps)
    while (this.acc >= SIM.step) {
      this.acc -= SIM.step
      this.step(SIM.step)
    }
    this.alpha = this.acc / SIM.step
  }

  step(dt) {
    this.tick++
    this.time += dt
    this.buildGrid()
    this.director.update(dt)
    this.updateGates(dt)
    this.updateMachines(dt)
    this.ai.update(dt)
    const F = this.fighters
    for (let i = 0; i < MAXF; i++) {
      const f = F[i]
      if (!f.active) continue
      f.px = f.x
      f.pz = f.z
      f.py = f.y
      f.pyaw = f.yaw
      this.updateFighter(f, dt)
    }
    this.separate()
    for (let i = 0; i < MAXF; i++) {
      const f = F[i]
      if (f.active && f.state !== LIFE.DEAD) collide(f, f.px, f.pz, this.gates, this.blocks, dt)
    }
  }

  // --- Spatial grid ------------------------------------------------------------------
  buildGrid() {
    this.head.fill(-1)
    for (let i = 0; i < MAXF; i++) {
      const f = this.fighters[i]
      if (!f.active || f.state === LIFE.DEAD) continue
      const c = clamp(((f.x + HALF) / CELL) | 0, 0, GRID - 1) + clamp(((f.z + HALF) / CELL) | 0, 0, GRID - 1) * GRID
      this.next[i] = this.head[c]
      this.head[c] = i
    }
  }
  // Fills this.found with living fighters whose cell touches the circle; returns the count.
  query(x, z, r) {
    const x0 = clamp(((x - r + HALF) / CELL) | 0, 0, GRID - 1)
    const x1 = clamp(((x + r + HALF) / CELL) | 0, 0, GRID - 1)
    const z0 = clamp(((z - r + HALF) / CELL) | 0, 0, GRID - 1)
    const z1 = clamp(((z + r + HALF) / CELL) | 0, 0, GRID - 1)
    let n = 0
    for (let cz = z0; cz <= z1; cz++)
      for (let cx = x0; cx <= x1; cx++) for (let i = this.head[cx + cz * GRID]; i >= 0; i = this.next[i]) this.found[n++] = i
    return n
  }

  // --- Spawning ---------------------------------------------------------------------------
  spawn(kind, team, x, z, yaw) {
    const f = this.fighters.find((q) => !q.active)
    if (!f) return null
    f.reset(kind, team, x, z, yaw, KINDS[kind].hp)
    f.active = true
    f.uid = this.uid++
    f.weapon = kind === 'brawler' ? 'club' : 'longsword'
    f.look = team >= 0 ? TEAMS[team].look : 5
    f.ai.strafe = this.rng() < 0.5 ? -1 : 1
    return f
  }

  cloneCount(team) {
    let n = 0
    for (const f of this.fighters) if (f.active && f.kind === 'clone' && f.team === team && f.state !== LIFE.DEAD) n++
    return n
  }

  // --- Gates --------------------------------------------------------------------------------
  // Only the owner's hero, standing near the gate, may move it.
  canUseGate(f) {
    if (!f.standing || f.kind !== 'hero' || this.gates[f.team].locked) return false
    const b = BASES[f.team]
    return Math.hypot(localU(b, f.x, f.z), localV(b, f.x, f.z) - WORLD.halfD) < GATE.range
  }
  useGate(f, open = !this.gates[f.team].want) {
    if (!this.canUseGate(f)) return false
    this.setGate(f.team, open)
    return true
  }
  setGate(team, open) {
    const g = this.gates[team]
    if (g.want === open) return
    g.want = open
    const b = BASES[team]
    this.emit(open ? 'gateOpen' : 'gateClose', null, null, worldX(b, 0, WORLD.halfD), 1, worldZ(b, 0, WORLD.halfD), 0, 0, team)
    if (open) this.ai.wakeTeam(team)
  }
  updateGates(dt) {
    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i]
      const b = BASES[i]
      g.closedFor = g.want ? 0 : g.closedFor + dt
      if (g.want) {
        if (g.p < 1) {
          g.p = Math.min(1, g.p + dt / GATE.time)
          g.latched = false
          if (g.solid && g.p > GATE.solidAbove) g.solid = false
        }
      } else if (g.p > 0) {
        g.solid = true // the moment it starts to swing nobody may enter; anyone inside is eased out
        g.p -= dt / GATE.time
        if (g.p < 0.3 && this.doorwayBusy(b)) g.p = 0.3
        if (g.p <= 0) {
          g.p = 0
          g.latched = true
          this.emit('gateLatch', null, null, worldX(b, 0, WORLD.halfD), 1, worldZ(b, 0, WORLD.halfD), 0, 0, i)
        }
      }
    }
  }
  doorwayBusy(b) {
    const n = this.query(worldX(b, 0, WORLD.halfD), worldZ(b, 0, WORLD.halfD), 3)
    for (let k = 0; k < n; k++) {
      const f = this.fighters[this.found[k]]
      if (Math.abs(localU(b, f.x, f.z)) < WORLD.gateHalf + 0.3 && Math.abs(localV(b, f.x, f.z) - WORLD.halfD) < BODY.radius + WORLD.fenceThick - 0.02) return true
    }
    return false
  }

  // --- Clone Machines ---------------------------------------------------------------------------
  startBuild(team, slot = 0) {
    const m = this.machines[team][slot]
    if (m.built || m.buildT >= 0) return
    m.buildT = 0
    m.solid = true
    refreshBlocks(this, team)
    this.machineEvent('buildStart', team, slot)
  }
  finishBuild(team, slot = 0) {
    const m = this.machines[team][slot]
    m.buildT = -1
    m.built = m.solid = true
    refreshBlocks(this, team)
  }
  // flag: an extra machine, not the base's first.
  machineEvent(type, team, slot) {
    const b = BASES[team]
    const { u, v } = WORLD.machines[slot]
    this.emit(type, null, null, worldX(b, u, v), 0, worldZ(b, u, v), 0, 0, team, slot > 0)
  }
  updateMachines(dt) {
    for (let i = 0; i < this.machines.length; i++) {
      const slots = this.machines[i]
      for (let s = 0; s < slots.length; s++) {
        const m = slots[s]
        if (m.buildT < 0) continue
        m.buildT += dt
        if (m.buildT < MACHINE.buildAnim) continue
        this.finishBuild(i, s)
        this.machineEvent('buildDone', i, s)
      }
      this.shareCapacity(i)
      for (let s = 0; s < slots.length; s++) {
        const m = slots[s]
        if (!m.built || m.hold) continue
        if (!m.claim) {
          m.progress = 0
          continue
        }
        m.progress += dt / (m.fast ? MACHINE.firstCloneTime : CLONE_TYPES[m.type].buildTime)
        if (m.progress >= 1) this.stepOut(i, s)
      }
    }
  }
  // The base's machines share its capacity. One starts only when its clone will fit (downed clones
  // still hold their place), and a machine with none of its clones alive has the first call, so a
  // Sumo gets its two places instead of being crowded out by quicker machines.
  shareCapacity(i) {
    const slots = this.machines[i]
    let free = this.teams[i].capacity - usedCapacity(this, i)
    alive.fill(0)
    for (const f of this.fighters) if (f.active && f.kind === 'clone' && f.team === i && f.state !== LIFE.DEAD) alive[f.machine]++
    waiting.length = 0
    for (let s = 0; s < slots.length; s++) {
      const m = slots[s]
      m.claim = m.claim && m.built && !m.hold && !!m.type && CLONE_TYPES[m.type].capacity <= free
      if (m.claim) free -= CLONE_TYPES[m.type].capacity
      else if (m.built && !m.hold && m.type) waiting.push(s)
    }
    if (free <= 0) return
    waiting.sort((a, b) => alive[a] - alive[b] || slots[a].last - slots[b].last || a - b)
    for (const s of waiting) {
      const need = CLONE_TYPES[slots[s].type].capacity
      if (need <= free) {
        slots[s].claim = true
        free -= need
      } else if (!alive[s]) return
    }
  }
  stepOut(i, s) {
    const m = this.machines[i][s]
    const b = BASES[i]
    const u = WORLD.machines[s].u
    const v = WORLD.machines[s].v + WORLD.machine.r + 0.5
    const c = this.spawn('clone', i, worldX(b, u, v), worldZ(b, u, v), b.yaw)
    if (!c) {
      m.progress = 1 // pool momentarily full: retry next tick
      return
    }
    c.setType(m.type, rollMutation(this, i), trainingOf(this.teams[i], m.type))
    c.hp = c.maxHp = c.stats.hp
    c.machine = s
    m.progress = 0
    m.claim = false
    m.last = this.time
    c.act = ACT.SPAWN
    c.protect = MACHINE.protect
    c.ai.slot = this.freeSlot(i, c)
    c.kx = b.fx * 5
    c.kz = b.fz * 5
    this.emit('cloneOut', c, null, c.x, 1, c.z, 0, 0, i)
    if (c.mut) this.director.onDeed(i, 'mutants')
  }
  freeSlot(team, me) {
    for (let s = 0; ; s++) {
      let taken = false
      for (const f of this.fighters) if (f !== me && f.active && f.kind === 'clone' && f.team === team && f.ai.slot === s) taken = true
      if (!taken) return s
    }
  }

  // --- Per-fighter update ---------------------------------------------------------------------------
  updateFighter(f, dt) {
    if (f.state === LIFE.DEAD) {
      if (this.net) return
      f.respawnT -= dt // only heroes keep their slot once dead
      if (f.respawnT <= 0 && !(f.hold > this.time)) this.respawn(f)
      return
    }
    if (f.hitstop > 0) {
      f.hitstop -= dt
      return
    }
    f.protect = Math.max(0, f.protect - dt)
    f.hurtT += dt
    f.stun = Math.max(0, f.stun - dt)
    if (f.slowT > 0) f.slowT -= dt
    if (f.bufferT > 0) f.bufferT -= dt
    const it = f.intent
    if (f.state === LIFE.DOWNED) {
      const r = f.reviver >= 0 ? this.fighters[f.reviver] : null
      if (!r || r.reviving !== f.id) f.reviver = -1
      else {
        this.moveFighter(f, dt, 0)
        return // the timer waits while someone is helping
      }
      f.downT -= dt
      if (f.downT <= 0 && !this.net) {
        this.kill(f, null, 0, 0, 0, false)
        return
      }
      this.moveFighter(f, dt, MOVE.crawl)
      it.attack = it.jump = it.kick = false
      return
    }
    if (f.state === LIFE.HEALTHY && f.hurtT > REGEN.delay && f.hp < f.maxHp) f.hp = Math.min(f.maxHp, f.hp + REGEN.perSecond * dt)

    if (it.attack) {
      f.bufferT = COMBAT.buffer
      it.attack = false
    }
    if (it.kick) {
      it.kick = false
      this.startKick(f)
    }
    if (it.jump) {
      it.jump = false
      f.jumpT = f.player ? PHYSICS.jumpBuffer : 0.001
    }
    f.airT = f.grounded ? 0 : f.airT + dt
    if (f.jumpT > 0) {
      f.jumpT -= dt
      if ((f.grounded || (f.player && f.airT <= PHYSICS.coyoteTime && f.vy <= 0)) && f.stun <= 0 && !f.legLost && f.act !== ACT.REVIVE) {
        f.jumpT = 0
        f.vy = f.player ? PHYSICS.jumpSpeed : MOVE.jump
        f.grounded = false
        this.emit('jump', f, null, f.x, 0, f.z)
      }
    }

    let factor = 1
    if (f.act === ACT.ATTACK) factor = this.updateAttack(f, dt)
    else {
      if (f.act !== ACT.NONE) {
        f.actT += dt
        if (f.act === ACT.KICK) {
          factor = 0.3
          this.updateKick(f)
        } else if (f.act === ACT.GETUP) factor = f.actT < 0.45 ? 0 : 1
        else if (f.act === ACT.SPAWN) factor = 0
        const len = f.act === ACT.KICK ? 0.42 : f.act === ACT.SPAWN ? MACHINE.stepOut : f.act === ACT.GETUP ? 0.6 : f.act === ACT.VICTORY ? 2.2 : 1e9
        const moved = f.act === ACT.VICTORY && (it.mx || it.mz || f.bufferT > 0)
        if (f.actT >= len || moved) f.act = ACT.NONE
      }
      if (f.comboT > 0) {
        f.comboT -= dt
        if (f.comboT <= 0) f.combo = 0
      }
      if (f.bufferT > 0 && f.stun <= 0 && (f.act === ACT.NONE || f.act === ACT.VICTORY)) this.startAttack(f)
      else this.updateRevive(f, dt)
      if (f.act === ACT.REVIVE) factor = 0
    }
    if (f.stun > 0) factor = 0
    const run = it.sprint && !f.legLost && f.state === LIFE.HEALTHY
    let speed = f.player ? (run ? PHYSICS.sprintSpeed : PHYSICS.walkSpeed) * factor : (run ? MOVE.sprint : MOVE.walk) * f.stats.speed * factor
    if (f.ai.hurry) speed *= MOVE.hurry
    if (f.slowT > 0) speed *= FROST_SLOW[f.kind]
    if (f.state === LIFE.INJURED) speed *= f.legLost ? MOVE.limp * MOVE.legLost : f.player ? 0.85 : MOVE.limp + 0.14
    f.sprinting = run && speed > (f.player ? PHYSICS.walkSpeed : MOVE.walk)
    this.moveFighter(f, dt, speed)
  }

  moveFighter(f, dt, speed) {
    if (f.remote) return this.moveRemote(f, dt)
    const it = f.intent
    let mx = it.mx
    let mz = it.mz
    const len = Math.hypot(mx, mz)
    if (len > 1) {
      mx /= len
      mz /= len
    }
    // Walking up the rim gets heavier until it stops: the edge reads as a hill, not a wall.
    const r = Math.hypot(f.x, f.z)
    if (r > WORLD.radius - WORLD.rimSoft) {
      const out = (mx * f.x + mz * f.z) / r
      if (out > 0) {
        const cut = out * clamp((r - WORLD.radius + WORLD.rimSoft) / WORLD.rimSoft, 0, 1)
        mx -= (f.x / r) * cut
        mz -= (f.z / r) * cut
      }
    }
    const a = dt * (f.player ? (!f.grounded ? PHYSICS.airAccel : len > 0.01 ? PHYSICS.accel : PHYSICS.decel) : MOVE.accel * (f.grounded ? 1 : 0.35))
    const dvx = mx * speed - f.vx
    const dvz = mz * speed - f.vz
    const dv = Math.hypot(dvx, dvz)
    const s = dv > a ? a / dv : 1
    f.vx += dvx * s
    f.vz += dvz * s
    f.x += (f.vx + f.kx) * dt
    f.z += (f.vz + f.kz) * dt
    const kd = damp(f.state === LIFE.DOWNED ? 2.6 : COMBAT.knockDamp, dt)
    f.kx -= f.kx * kd
    f.kz -= f.kz * kd
    if (!f.grounded) {
      f.vy += (f.player ? PHYSICS.gravity : SIM.gravity) * dt
      f.y += f.vy * dt
      if (f.y <= 0) {
        f.y = 0
        this.emit('land', f, null, f.x, 0, f.z, 0, 0, -f.vy)
        f.vy = 0
        f.grounded = true
      }
    }
    if (f.act !== ACT.ATTACK || f.actT < 0) {
      let want = f.yaw
      if (it.useFace) want = it.faceYaw
      else if (len > 0.1 && speed > 0.1) want = Math.atan2(mx, mz)
      const d = angleDiff(f.yaw, want)
      if (f.player && f.state < LIFE.DOWNED) f.yaw += clamp(d, -PHYSICS.turnSpeed * dt, PHYSICS.turnSpeed * dt)
      else f.yaw += d * damp(f.state === LIFE.DOWNED ? 3 : MOVE.turn, dt)
    }
  }

  // A player on another machine moves themselves; the server only bounds how far.
  moveRemote(f, dt) {
    const r = f.report
    f.kx = f.kz = 0
    if (!r) return
    const dx = r.x - f.x
    const dz = r.z - f.z
    const d = Math.hypot(dx, dz)
    const max = 22 * dt // m: above sprinting, far below teleporting
    const k = d > max ? max / d : 1
    f.x += dx * k
    f.z += dz * k
    f.y = r.y
    f.vx = r.vx
    f.vz = r.vz
    f.vy = r.vy
    f.grounded = r.grounded
    if (f.act !== ACT.ATTACK) f.yaw = r.yaw
  }

  // --- Attacks -----------------------------------------------------------------------------------------
  canHurt(a, b) {
    return a !== b && b.active && b.state !== LIFE.DEAD && a.team !== b.team
  }
  attackSpeed(f) {
    return WEAPONS[f.weapon].speed * f.stats.attack * (f.state === LIFE.INJURED ? LIVES.injuredAttackSpeed : 1)
  }
  reachOf(f) {
    return WEAPONS[f.weapon].reach * f.stats.reach
  }
  startAttack(f) {
    if (f.reviving >= 0) this.stopRevive(f)
    f.bufferT = 0
    f.attack = f.combo
    f.combo = (f.combo + 1) % ATTACKS.length
    f.act = ACT.ATTACK
    f.actT = 0
    f.swing = this.swing++
    const atk = ATTACKS[f.attack]
    f.bladeAngle = atk.from * f.stats.arc
    // Light aim assist: turn to the best target near where the fighter is looking.
    const it = f.intent
    const moving = Math.hypot(it.mx, it.mz) > 0.2
    const look = it.useFace ? it.faceYaw : moving ? Math.atan2(it.mx, it.mz) : f.yaw
    let best = null
    let bestScore = Infinity
    const n = this.query(f.x, f.z, COMBAT.aimRange)
    for (let k = 0; k < n; k++) {
      const t = this.fighters[this.found[k]]
      if (!this.canHurt(f, t)) continue
      const dx = t.x - f.x
      const dz = t.z - f.z
      const d = Math.hypot(dx, dz)
      if (d > COMBAT.aimRange) continue
      const off = Math.abs(angleDiff(look, Math.atan2(dx, dz)))
      if (off > COMBAT.aimCone && d > 1.6) continue
      const score = d + off * 1.4 + (t.state === LIFE.DOWNED ? 2.5 : 0)
      if (score < bestScore && clearBetween(f.x, f.z, t.x, t.z, this.gates)) {
        bestScore = score
        best = t
      }
    }
    f.yaw = best ? Math.atan2(best.x - f.x, best.z - f.z) : look
    const gap = best ? Math.hypot(best.x - f.x, best.z - f.z) - (f.type ? 0.6 * this.reachOf(f) : 1.35) : 0.5
    const push = clamp(gap * 5, 0, atk.lunge)
    f.kx += Math.sin(f.yaw) * push
    f.kz += Math.cos(f.yaw) * push
    this.emit('windup', f, null, f.x, 1, f.z, 0, 0, f.attack)
  }
  updateAttack(f, dt) {
    const atk = ATTACKS[f.attack]
    const sp = this.attackSpeed(f)
    const before = f.actT
    f.actT += dt * sp
    const w = atk.windup * (f.player ? 1 : COMBAT.aiWindup)
    const end = w + atk.strike
    if (before < w && f.actT >= w) this.emit('swing', f, null, f.x, 1, f.z, 0, 0, f.attack)
    if (f.actT >= w && before < end) {
      const t = clamp((f.actT - w) / atk.strike, 0, 1)
      const prev = f.bladeAngle
      f.bladeAngle = (atk.from + (atk.to - atk.from) * (1 - (1 - t) * (1 - t))) * f.stats.arc
      this.sweep(f, atk, prev, f.bladeAngle)
    }
    const total = end + atk.recover
    if (f.actT >= end + atk.recover * COMBAT.chainAt && f.bufferT > 0) {
      this.startAttack(f)
      return 0.3
    }
    if (f.actT >= total) {
      f.act = ACT.NONE
      f.comboT = COMBAT.comboReset
    }
    return f.player ? (f.actT < end ? 0.55 : 0.85) : f.actT < end ? 0.35 : 0.6
  }
  // Hits everything the blade passed over since the last tick, at most once per swing.
  sweep(f, atk, a0, a1) {
    if (this.net) return
    const reach = this.reachOf(f) * atk.reach
    const lo = Math.min(a0, a1)
    const hi = Math.max(a0, a1)
    const n = this.query(f.x, f.z, reach + 1)
    const cx = f.x
    const cz = f.z
    // query() results are copied because kill() may query again.
    for (let k = 0; k < n; k++) hitList[k] = this.found[k]
    for (let k = 0; k < n; k++) {
      const t = this.fighters[hitList[k]]
      if (!this.canHurt(f, t) || t.hitBy[f.id] === f.swing) continue
      const dx = t.x - cx
      const dz = t.z - cz
      const d = Math.hypot(dx, dz)
      if (d > reach + t.radius || Math.abs(t.y - f.y) > 1.7) continue
      const bearing = angleDiff(f.yaw, Math.atan2(dx, dz))
      const margin = d < 0.7 ? Math.PI : Math.asin(Math.min(1, t.radius / d))
      if (bearing < lo - margin || bearing > hi + margin) continue
      if (!clearBetween(cx, cz, t.x, t.z, this.gates)) continue
      t.hitBy[f.id] = f.swing
      this.hit(f, t, atk, d > 0.05 ? dx / d : Math.sin(f.yaw), d > 0.05 ? dz / d : Math.cos(f.yaw))
    }
  }
  hit(f, t, atk, dx, dz) {
    let dmg = WEAPONS[f.weapon].damage * atk.damage * f.stats.damage * (0.9 + this.rng() * 0.2)
    if (f.state === LIFE.INJURED) dmg *= LIVES.injuredDamage
    if (f.armLost === 2) dmg *= LIVES.armLostDamage
    dmg = Math.max(1, Math.round(dmg))
    // Blend the push with the direction the blade was travelling.
    const side = Math.sign(atk.to - atk.from) * (atk.style === 1 ? 0 : 0.45)
    const c = Math.cos(f.yaw)
    const s = Math.sin(f.yaw)
    let kx = dx + c * side
    let kz = dz - s * side
    const kl = Math.hypot(kx, kz) || 1
    this.damage(f, t, dmg, kx / kl, kz / kl, atk.knock * f.stats.knock, !!atk.heavy)
  }

  // All damage goes through here.
  damage(att, t, dmg, dx, dz, knock, heavy) {
    if (att.shield) this.director.endShield(att.team, 'attack')
    if (t.protect > 0) {
      this.emit('blocked', t, att, t.x, 1.1, t.z)
      return
    }
    t.hurtT = 0
    t.lastAttacker = att.id
    if (t.reviving >= 0) {
      this.stopRevive(t)
      t.stun = Math.max(t.stun, 0.35)
      this.emit('reviveStop', t, null, t.x, 1.5, t.z)
    }
    if (t.state === LIFE.DOWNED) {
      if (LIVES.downTime - t.downT < LIVES.downGrace && t.downT > 0) return
      this.emit('hit', t, att, t.x, 0.5, t.z, dx, dz, dmg, true)
      att.hitstop = Math.max(att.hitstop, COMBAT.hitStopKill)
      this.kill(t, att, dx, dz, knock * 1.3, true)
      return
    }
    t.hp -= dmg
    if (att.stats.slow) t.slowT = Math.max(t.slowT, att.stats.slow)
    const fatal = t.hp <= 0
    const stop = fatal ? COMBAT.hitStopKill : heavy ? COMBAT.hitStopHeavy : COMBAT.hitStop
    att.hitstop = Math.max(att.hitstop, stop)
    t.hitstop = Math.max(t.hitstop, stop)
    t.kx += dx * knock
    t.kz += dz * knock
    if (t.remote) this.priv(t.team, { type: 'knock', dx: dx * knock, dz: dz * knock })
    t.hurtDir = angleDiff(t.yaw, Math.atan2(dx, dz))
    this.emit('hit', t, att, t.x, 1.15 + t.y, t.z, dx, dz, dmg, heavy)
    if (fatal) {
      t.hp = 0
      const power = heavy ? LIVES.heavyKillChance : 0
      if (this.rng() < power || this.rng() > LIVES.downChance[t.kind]) this.kill(t, att, dx, dz, knock * 1.5, false)
      else this.down(t, att)
      return
    }
    // Stagger. The player only staggers on heavy hits, so control never feels stolen.
    const poise = t.player ? heavy : t.kind === 'hero' ? heavy || this.rng() < 0.4 : true
    if (poise) {
      t.stun = Math.max(t.stun, t.player ? 0.16 : COMBAT.stun * (heavy ? 1.6 : 1))
      if (t.act === ACT.ATTACK || t.act === ACT.KICK) t.act = ACT.NONE
    }
    if (t.state === LIFE.HEALTHY && t.hp < t.maxHp * LIVES.injuredAt) {
      t.state = LIFE.INJURED
      this.emit('injured', t, att, t.x, 1.6, t.z)
    }
    if (heavy && t.state === LIFE.INJURED && !(t.armLost && t.legLost) && this.rng() < LIVES.limbChance) {
      const arm = t.legLost || (!t.armLost && this.rng() < 0.5)
      const side = this.rng() < 0.5 ? 1 : 2
      if (arm) t.armLost = side
      else t.legLost = side
      this.emit('limb', t, att, t.x, 1.4, t.z, 0, 0, 0, arm, `${side === 1 ? 'LEFT' : 'RIGHT'} ${arm ? 'ARM' : 'LEG'} DISABLED!`)
    }
  }

  down(t, att) {
    t.state = LIFE.DOWNED
    t.act = ACT.NONE
    t.stun = 0
    t.bufferT = 0
    t.combo = 0
    t.sprinting = false
    t.downT = LIVES.downTime
    t.downedBy = att.uid
    t.downedTeam = att.team
    t.downedByHero = att.kind === 'hero'
    t.reviver = -1
    t.reviveP = 0
    this.emit('down', t, att, t.x, 0.5, t.z)
  }

  // Fully dead: one way. Rewards are paid here and nowhere else.
  kill(t, att, dx, dz, knock, finished) {
    if (this.net || t.state === LIFE.DEAD) return
    const team = att ? att.team : t.downedTeam
    const byHero = att ? att.kind === 'hero' : t.downedByHero
    t.state = LIFE.DEAD
    t.act = ACT.NONE
    if (t.reviving >= 0) this.stopRevive(t)
    if (t.reviver >= 0) this.stopRevive(this.fighters[t.reviver])
    this.emit('death', t, att, t.x, t.y, t.z, dx, dz, knock, finished, '')
    this.director.onDeath(t, att, team, byHero, finished)
    if (t.kind === 'hero') t.respawnT = LIVES.respawnTime
    else t.active = false // the ragdoll belongs to the presentation; the slot is free
  }

  respawn(f) {
    const b = BASES[f.team]
    const { weapon, look, player, remote } = f
    const s = player ? WORLD.playerSpawn : WORLD.heroSpawn
    f.reset('hero', f.team, worldX(b, s.u, s.v), worldZ(b, s.u, s.v), b.yaw, player ? PLAYER_HP : KINDS.hero.hp)
    f.weapon = weapon
    f.look = look
    f.player = player
    f.remote = remote
    f.uid = this.uid++
    f.protect = LIVES.respawnProtect
    f.act = ACT.GETUP
    this.emit('respawn', f, null, f.x, 0, f.z)
  }

  // The player's own respawn control (R): back to base, health and injuries unchanged.
  sendHome(f) {
    if (!f.standing) return
    const b = BASES[f.team]
    if (f.reviving >= 0) this.stopRevive(f)
    f.x = f.px = worldX(b, WORLD.playerSpawn.u, WORLD.playerSpawn.v)
    f.z = f.pz = worldZ(b, WORLD.playerSpawn.u, WORLD.playerSpawn.v)
    f.y = f.py = f.vx = f.vz = f.vy = f.kx = f.kz = 0
    f.grounded = true
    f.act = ACT.NONE
    f.yaw = f.pyaw = b.yaw
    this.emit('home', f, null, f.x, 0, f.z)
  }

  // --- Reviving -----------------------------------------------------------------------------------------
  canRevive(f, t) {
    return (
      t && t !== f && t.active && t.state === LIFE.DOWNED && t.team === f.team && f.standing &&
      (t.reviver < 0 || t.reviver === f.id) &&
      Math.hypot(t.x - f.x, t.z - f.z) < LIVES.reviveRange &&
      clearBetween(f.x, f.z, t.x, t.z, this.gates)
    )
  }
  updateRevive(f, dt) {
    const id = f.intent.reviveId
    if (id < 0 || f.stun > 0 || (f.act !== ACT.NONE && f.act !== ACT.REVIVE)) {
      if (f.reviving >= 0) this.stopRevive(f)
      return
    }
    const t = this.fighters[id]
    if (!this.canRevive(f, t) || (f.reviving >= 0 && f.reviving !== id)) {
      if (f.reviving >= 0) this.stopRevive(f)
      return
    }
    if (f.reviving < 0) {
      f.reviving = id
      t.reviver = f.id
      t.reviveP = 0
      f.act = ACT.REVIVE
      f.actT = 0
      this.emit('reviveStart', f, t, t.x, 0.5, t.z)
    }
    f.yaw += angleDiff(f.yaw, Math.atan2(t.x - f.x, t.z - f.z)) * damp(12, dt)
    t.reviveP += (dt * f.stats.revive) / LIVES.reviveTime
    if (t.reviveP < 1 || this.net) return
    this.stopRevive(f)
    t.state = LIFE.HEALTHY
    t.hp = t.maxHp * LIVES.reviveHealth
    t.armLost = t.legLost = 0
    t.protect = LIVES.reviveProtect
    t.act = ACT.GETUP
    t.actT = 0
    t.hurtT = 0
    t.kx = t.kz = 0
    this.emit('revived', t, f, t.x, 0.6, t.z)
    if (f.kind === 'hero') this.director.onDeed(f.team, 'revives')
  }
  stopRevive(f) {
    const t = this.fighters[f.reviving]
    f.reviving = -1
    if (f.act === ACT.REVIVE) f.act = ACT.NONE
    if (t && t.reviver === f.id) {
      t.reviver = -1
      t.reviveP = 0
    }
  }

  // --- Kicking downed enemies ----------------------------------------------------------------------------------
  kickTarget(f) {
    let best = null
    let bd = LIVES.kickRange
    const n = this.query(f.x, f.z, LIVES.kickRange)
    for (let k = 0; k < n; k++) {
      const t = this.fighters[this.found[k]]
      if (!this.canHurt(f, t) || t.state !== LIFE.DOWNED) continue
      const d = Math.hypot(t.x - f.x, t.z - f.z)
      if (d < bd && clearBetween(f.x, f.z, t.x, t.z, this.gates)) {
        bd = d
        best = t
      }
    }
    return best
  }
  startKick(f) {
    if (f.stun > 0 || (f.act !== ACT.NONE && f.act !== ACT.VICTORY)) return
    const t = this.kickTarget(f)
    if (!t) return
    f.act = ACT.KICK
    f.actT = 0
    f.swing = this.swing++
    f.yaw = Math.atan2(t.x - f.x, t.z - f.z)
  }
  updateKick(f) {
    if (f.actT < 0.14 || f.kicked === f.swing) return
    f.kicked = f.swing // connects once
    const t = this.kickTarget(f)
    const dx = Math.sin(f.yaw)
    const dz = Math.cos(f.yaw)
    this.emit('kick', f, t, f.x + dx, 0.4, f.z + dz, dx, dz)
    if (!t) return
    if (f.shield) this.director.endShield(f.team, 'attack')
    t.kx = dx * LIVES.kickSpeed
    t.kz = dz * LIVES.kickSpeed
    if (t.reviver >= 0) this.stopRevive(this.fighters[t.reviver])
  }

  // --- Bodies push each other apart ------------------------------------------------------------------------------
  separate() {
    const F = this.fighters
    for (let i = 0; i < MAXF; i++) {
      const a = F[i]
      if (!a.active || a.state >= LIFE.DOWNED || a.y > 1.4) continue
      for (let j = i + 1; j < MAXF; j++) {
        const b = F[j]
        if (!b.active || b.state >= LIFE.DOWNED || b.y > 1.4 || (a.remote && b.remote)) continue
        const min = a.radius + b.radius
        const dx = b.x - a.x
        const dz = b.z - a.z
        if (dx > min || dx < -min || dz > min || dz < -min) continue
        const d = Math.hypot(dx, dz)
        if (d >= min) continue
        const push = Math.min((min - d) * 0.5, 0.07)
        const nx = d > 1e-3 ? dx / d : Math.cos(i * TAU * 0.13)
        const nz = d > 1e-3 ? dz / d : Math.sin(i * TAU * 0.13)
        const wa = a.remote ? 0 : b.remote ? 2 : a.player ? 0.35 : b.player ? 1.65 : 1
        a.x -= nx * push * wa
        a.z -= nz * push * wa
        b.x += nx * push * (2 - wa)
        b.z += nz * push * (2 - wa)
      }
    }
  }

  // The single prompt for the player: reviving wins over kicking, kicking over the rest.
  playerPrompt(out) {
    const p = this.player
    out.type = ''
    out.id = -1
    if (!p.standing) return out
    let bd = LIVES.reviveRange
    const n = this.query(p.x, p.z, LIVES.reviveRange)
    for (let k = 0; k < n; k++) {
      const t = this.fighters[this.found[k]]
      const d = Math.hypot(t.x - p.x, t.z - p.z)
      if (d < bd && this.canRevive(p, t)) {
        bd = d
        out.type = 'revive'
        out.id = t.id
      }
    }
    if (out.type) return out
    const kick = this.kickTarget(p)
    if (kick) {
      out.type = 'kick'
      out.id = kick.id
    } else if (this.director.daily?.ready && nearChest(p)) out.type = 'chest'
    else if (nearBoard(p) && !checkEvolve(this, p.team)) out.type = 'evolve'
    else if (teamPadAt(this, p) >= 0) out.type = 'team'
    else if (this.canUseGate(p)) out.type = this.gates[0].want ? 'gateClose' : 'gateOpen'
    return out
  }

  aliveCount() {
    let n = 0
    for (const f of this.fighters) if (f.alive) n++
    return n
  }
}
const hitList = new Int16Array(MAXF)
const alive = new Int8Array(SLOTS)
const waiting = []
export { ACT, regionOf }
