// The rules around the fighting in a shared room (server only). Five bases, one seat each: a seat
// is a player or a bot, and a player may take over or hand back a base at any moment. Rewards and
// goals are the single-player ones (director.js), kept per seat.
import { ECONOMY, KINDS, MACHINE, NEWCOMER, PLAYER_HP, ROOM_BOTS, SHIELD, TEAMS, WEAPONS, WORLD } from '../config.js'
import { BASES, localU, localV, regionOf, worldX, worldZ } from './layout.js'
import { STAGE } from './director.js'
import { buildCauldron, clearBase, guideStage, isGuide, levelOf, loadBase, onCauldronPad, packBase, setBotBase, usedCapacity } from './base.js'
import { countGoal, goalProgress, killKinds, settleDeath, updateCrown } from './rewards.js'
import { LIFE } from '../config.js'

export const BOT_NAMES = ['Sir Stumble', ...TEAMS.slice(1).map((t) => t.name)]
// The steps before a player's base is up and running.
const OPENING = new Set([STAGE.PAD, STAGE.BUILD, STAGE.CLONE])
const count = (v) => (Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), 1e12) : 0)

export class MpDirector {
  constructor(sim) {
    this.sim = sim
    this.tutorialDone = true // the tutorial is played before joining; bots never wait for it
    this.stage = STAGE.GOALS
    this.seats = TEAMS.map(() => null)
    this.room = '' // the players' levels the bots last settled on
    this.botCheckT = 0
    this.botsAt = 0 // sim time of the next bot level change
    sim.director = this
    for (let i = 0; i < TEAMS.length; i++) this.bot(i)
  }

  // Base purchases open once the first clone is out.
  open(i) {
    return !this.seats[i] || !OPENING.has(this.seats[i].stage)
  }

  isBot(i) {
    return !this.seats[i]
  }

  // --- Bot levels --------------------------------------------------------------------------
  // The level each bot should have, by seat: around the players' average (rounded down), never above
  // the strongest player. Handed out in order of the bots' present levels, so the fewest change.
  botTargets() {
    const { teams } = this.sim
    const levels = teams.filter((t, i) => this.seats[i]).map((t) => t.level)
    const top = Math.max(0, ...levels)
    const average = Math.floor(levels.reduce((n, l) => n + l, 0) / (levels.length || 1))
    const bots = teams.map((t, i) => i).filter((i) => !this.seats[i])
    const want = bots.map((_, k) => Math.min(top, Math.max(0, average + (ROOM_BOTS.offsets[k] ?? 0)))).sort((a, b) => a - b)
    const out = teams.map(() => -1)
    bots.sort((a, b) => teams[a].level - teams[b].level || a - b).forEach((i, k) => (out[i] = want[k]))
    return out
  }
  updateBots(dt) {
    if ((this.botCheckT -= dt) > 0) return
    this.botCheckT = ROOM_BOTS.check
    const { sim } = this
    const room = this.seats.map((s, i) => (s ? sim.teams[i].level : '-')).join()
    if (room !== this.room) {
      this.room = room
      this.botsAt = sim.time + ROOM_BOTS.settle
    }
    if (sim.time < this.botsAt) return
    const want = this.botTargets()
    const i = want.findIndex((l, k) => l >= 0 && l !== sim.teams[k].level && this.unwatched(k))
    if (i < 0) return
    setBotBase(sim, i, sim.teams[i].level + Math.sign(want[i] - sim.teams[i].level))
    this.botsAt = sim.time + ROOM_BOTS.gap
  }
  // A bot's base may change while its hero is dead and no player is in or right beside it.
  unwatched(i) {
    const { fighters, teams } = this.sim
    if (fighters[teams[i].hero].state !== LIFE.DEAD) return false
    return !this.seats.some((s, k) => {
      const h = fighters[teams[k].hero]
      return s && h.state !== LIFE.DEAD && Math.abs(localU(BASES[i], h.x, h.z)) < WORLD.halfW + ROOM_BOTS.clear && Math.abs(localV(BASES[i], h.x, h.z)) < WORLD.halfD + ROOM_BOTS.clear
    })
  }

  openGate(i) {
    const g = this.sim.gates[i]
    Object.assign(g, { want: true, p: 1, solid: false, latched: false, locked: false, closedFor: 0 })
  }

  // Removes a team's clones and puts its hero fresh on its spawn.
  resetTeam(i, player) {
    const { sim } = this
    for (const f of sim.fighters) if (f.active && f.kind === 'clone' && f.team === i) f.active = false
    const h = sim.fighters[sim.teams[i].hero]
    const b = BASES[i]
    const s = player ? WORLD.playerSpawn : WORLD.heroSpawn
    h.reset('hero', i, worldX(b, s.u, s.v), worldZ(b, s.u, s.v), b.yaw, player ? PLAYER_HP : KINDS.hero.hp)
    h.look = TEAMS[i].look
    h.player = player
    h.remote = player
    h.uid = sim.uid++
    h.protect = 3
    sim.teams[i].spree = 0
    updateCrown(sim)
    return h
  }

  bot(i) {
    const { sim } = this
    this.seats[i] = null
    this.resetTeam(i, false)
    Object.assign(sim.teams[i], { name: BOT_NAMES[i], cash: 0, kills: 0 })
    setBotBase(sim, i, this.botTargets()[i])
    for (const m of sim.machines[i]) m.progress = 0.4
    this.openGate(i)
  }

  // A player takes seat i with their saved progress (null = brand new). Returns the hero.
  join(i, save, name) {
    const { sim } = this
    const h = this.resetTeam(i, true)
    const built = !!save?.tutorialDone
    const s = {
      stage: STAGE.PAD,
      stageT: 0,
      goal: count(save?.goal),
      goalKills: goalProgress(count(save?.goal), count(save?.goalKills)),
      streak: 1,
      streakT: 0,
      multi: 0,
      multiT: 0,
      shield: SHIELD.WAITING,
      shieldT: 0, // s of grace left
      gate: 'closing', // -> 'closed' until the first clone -> '' (the owner's business)
      earned: { kills: 0, cash: 0 }, // gained in this room, for stats and badges
    }
    this.seats[i] = s
    Object.assign(sim.teams[i], { name, cash: built ? count(save.cash) : ECONOMY.startCash, kills: count(save?.kills) })
    h.weapon = WEAPONS[save?.weapon] ? save.weapon : 'longsword'
    if (built) {
      loadBase(sim, i, save)
      for (const m of sim.machines[i]) Object.assign(m, { progress: 0.5, fast: true })
      s.stage = guideStage(sim, i) || STAGE.GOALS
    } else {
      clearBase(sim, i)
      sim.machines[i][0].hold = true
    }
    // The first player in finds the bots at the right level already.
    if (this.seats.every((o, k) => !o || k === i)) this.botTargets().forEach((l, k) => l >= 0 && l !== sim.teams[k].level && setBotBase(sim, k, l))
    this.openGate(i) // updateShield() shuts it as soon as no outsider is inside
    h.shield = s.shield
    return h
  }

  // --- Newcomer Shield ---------------------------------------------------------------------
  updateShield(i, s, dt) {
    const { sim } = this
    if (!s.shield && !s.gate) return
    const h = sim.fighters[sim.teams[i].hero]
    const cloned = sim.cloneCount(i) > 0
    if (cloned) {
      if (s.gate === 'closed') sim.setGate(i, true)
      s.gate = ''
    } else if (s.gate === 'closing') {
      if (!s.shield) s.gate = ''
      else if (!sim.ai.outsiderInside(i)) { // never lock somebody in
        sim.setGate(i, false)
        s.gate = 'closed'
      }
    }
    if (!s.shield) return
    if (regionOf(h.x, h.z) !== i) return this.endShield(i, 'left')
    if (s.shield === SHIELD.WAITING && cloned) {
      s.shield = SHIELD.GRACE
      s.shieldT = NEWCOMER.grace
    } else if (s.shield === SHIELD.GRACE && (s.shieldT -= dt) <= 0) return this.endShield(i, 'over')
    h.shield = s.shield
    h.protect = Math.max(h.protect, NEWCOMER.hold)
  }
  // why: 'left' the base, 'attack'ed someone, or the grace is 'over'.
  endShield(i, why) {
    const s = this.seats[i]
    if (!s?.shield) return
    const h = this.sim.fighters[this.sim.teams[i].hero]
    s.shield = h.shield = SHIELD.NONE
    if (why === 'attack') h.protect = 0 // no hitting from behind a shield
    this.sim.priv(i, { type: 'shield', text: why })
  }

  // Away (hidden tab, ad break): the bot AI fights for them until they are back.
  away(i, on) {
    if (!this.seats[i]) return
    const h = this.sim.fighters[this.sim.teams[i].hero]
    h.player = h.remote = !on
    h.report = null
    h.intent.mx = h.intent.mz = 0
    h.intent.reviveId = -1
    this.seats[i].away = on
  }

  serialize(i) {
    const s = this.seats[i]
    const t = this.sim.teams[i]
    const h = this.sim.fighters[t.hero]
    return { v: 2, tutorialDone: this.sim.machines[i][0].built, cash: t.cash, kills: t.kills, goal: s.goal, goalKills: s.goalKills, weapon: h.weapon, ...packBase(this.sim, i) }
  }

  update(dt) {
    const { sim } = this
    this.updateBots(dt)
    for (let i = 0; i < this.seats.length; i++) {
      const s = this.seats[i]
      if (!s) continue
      s.stageT += dt
      this.updateShield(i, s, dt)
      if (s.streakT > 0 && (s.streakT -= dt) <= 0) {
        s.streak = 1
        sim.priv(i, { type: 'streak', v: 1 })
      }
      if (s.multiT > 0 && (s.multiT -= dt) <= 0) s.multi = 0
      const m = sim.machines[i][0]
      const p = sim.fighters[sim.teams[i].hero]
      const b = BASES[i]
      if (s.stage === STAGE.PAD) {
        if (p.standing && Math.hypot(p.x - worldX(b, WORLD.pad.u, WORLD.pad.v), p.z - worldZ(b, WORLD.pad.u, WORLD.pad.v)) < WORLD.pad.r + 0.6) {
          sim.startBuild(i)
          this.setStage(s, STAGE.BUILD)
        }
      } else if (s.stage === STAGE.BUILD) {
        if (m.built && s.stageT > MACHINE.buildAnim + 0.5) {
          m.hold = false
          m.fast = true
          this.setStage(s, STAGE.CLONE)
        }
      } else if (s.stage === STAGE.CLONE && sim.cloneCount(i) >= 1) {
        m.fast = false
        this.setStage(s, guideStage(sim, i) || STAGE.GOALS)
      } else if (isGuide(s.stage)) {
        if (onCauldronPad(p, 0.4)) buildCauldron(sim, i)
        const next = guideStage(sim, i) || STAGE.GOALS
        if (next !== s.stage) this.setStage(s, next)
      }
      if (this.open(i) && m.fast && usedCapacity(sim, i) >= sim.teams[i].capacity) for (const q of sim.machines[i]) q.fast = false
    }
  }
  setStage(s, stage) {
    s.stage = stage
    s.stageT = 0
  }

  onDeath(t, att, team, byHero, finished) {
    const { sim } = this
    const bonuses = settleDeath(sim, t, team, byHero)
    if (team < 0) return
    const tm = sim.teams[team]
    const s = this.seats[team]
    for (const { text, v } of bonuses) {
      if (s) sim.priv(team, { type: 'bonus', x: t.x, y: 1, z: t.z, v: this.gain(team, v), text })
      else tm.cash += v
    }
    if (byHero) tm.kills++
    const bonus = levelOf(tm).killBonus
    if (!s) {
      tm.cash += (byHero ? ECONOMY.heroKill : ECONOMY.cloneKill) + bonus
      return
    }
    if (byHero) s.earned.kills++
    if (!byHero) {
      sim.priv(team, { type: 'cash', a: t.id, x: t.x, y: 1, z: t.z, v: this.gain(team, ECONOMY.cloneKill + bonus), flag: false })
      this.count(team, killKinds(t, byHero, finished))
      return
    }
    s.streak = s.streakT > 0 ? Math.min(ECONOMY.streakMax, s.streak + ECONOMY.streakStep) : 1
    s.streakT = ECONOMY.streakWindow
    s.multi++
    s.multiT = ECONOMY.multiKillWindow
    const cash = this.gain(team, (ECONOMY.heroKill + (finished ? ECONOMY.finishBonus : 0)) * s.streak + bonus)
    sim.priv(team, { type: 'multi', v: s.multi })
    sim.priv(team, { type: 'streak', v: s.streak })
    sim.priv(team, { type: 'cash', a: t.id, x: t.x, y: 1, z: t.z, v: cash, flag: true })
    this.count(team, killKinds(t, byHero, finished))
  }
  // Pays a player, with the room's cash event applied. Returns the amount.
  gain(i, v) {
    const c = Math.round(v * this.sim.cashMult)
    this.sim.teams[i].cash += c
    this.seats[i].earned.cash += c
    return c
  }

  // Something other than a kill that may count toward a player's goal: 'revives', 'mutants'.
  onDeed(i, kind) {
    this.count(i, [kind])
  }
  count(i, kinds) {
    const { sim } = this
    const s = this.seats[i]
    if (!s || !this.open(i)) return
    const p = sim.fighters[sim.teams[i].hero]
    const won = countGoal(s, kinds, p.weapon)
    if (!won) return
    if (won.weapon) p.weapon = won.weapon
    const at = { x: p.x, y: 1, z: p.z }
    sim.priv(i, won.weapon ? { type: 'weapon', ...at, text: won.weapon } : { type: 'goal', ...at, v: this.gain(i, won.cash) })
  }

  // Dead or downed heroes, for the room's loop.
  isDead(i) {
    return this.sim.fighters[this.sim.teams[i].hero].state === LIFE.DEAD
  }
}
