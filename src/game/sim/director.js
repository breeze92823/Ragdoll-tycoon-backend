// Tutorial, goals, rewards and saving: the rules around the fighting.
import { ECONOMY, GOALS, TUTORIAL, WEAPONS, WORLD } from '../config.js'
import { BASES, worldX, worldZ } from './layout.js'
import { ACT } from './fighter.js'

export const STAGE = { PAD: 'pad', BUILD: 'build', CLONE: 'clone', FIGHT: 'fight', CELEBRATE: 'celebrate', GOALS: 'goals' }

export class Director {
  constructor(sim, save) {
    this.sim = sim
    this.stage = STAGE.PAD
    this.stageT = 0
    this.enemiesLeft = 0
    this.goal = 0
    this.goalKills = 0
    this.streak = 1
    this.streakT = 0
    this.multi = 0
    this.multiT = 0
    this.objective = { text: '', sub: '', value: 0, max: 0, reward: '' }
    this.tutorialDone = false
    const you = sim.teams[0]
    you.cash = ECONOMY.startCash
    for (let i = 1; i < sim.teams.length; i++) {
      sim.finishBuild(i)
      sim.machines[i].progress = 0.55 + 0.1 * i // rivals are already up and running
      sim.gates[i].want = true
      sim.gates[i].p = 1
      sim.gates[i].solid = sim.gates[i].latched = false
    }
    if (save?.tutorialDone) {
      you.cash = Math.max(0, save.cash | 0)
      you.kills = Math.max(0, save.kills | 0)
      this.goal = Math.max(0, save.goal | 0)
      this.goalKills = Math.max(0, save.goalKills | 0)
      if (WEAPONS[save.weapon]) sim.player.weapon = save.weapon
      sim.finishBuild(0)
      this.tutorialDone = true
      this.setStage(STAGE.GOALS)
    } else {
      sim.machines[0].hold = true
      this.setStage(STAGE.PAD)
    }
  }

  serialize() {
    const t = this.sim.teams[0]
    return { v: 1, tutorialDone: this.tutorialDone, cash: t.cash, kills: t.kills, goal: this.goal, goalKills: this.goalKills, weapon: this.sim.player.weapon }
  }

  currentGoal() {
    return GOALS[Math.min(this.goal, GOALS.length - 1)]
  }

  setStage(s) {
    this.stage = s
    this.stageT = 0
    const { sim } = this
    const o = this.objective
    o.max = 0
    o.reward = ''
    if (s === STAGE.PAD) o.text = 'Step on the glowing pad to build your Clone Machine.'
    else if (s === STAGE.BUILD) o.text = 'Building your Clone Machine...'
    else if (s === STAGE.CLONE) {
      o.text = 'Your first clone is on the way!'
      sim.machines[0].hold = false
      sim.machines[0].fast = true
    } else if (s === STAGE.FIGHT) {
      o.text = `Defeat the ${TUTORIAL.brawlers} enemies. Click to swing.`
      sim.gates[0].locked = true
      sim.setGate(0, true)
      this.spawnWave()
    } else if (s === STAGE.CELEBRATE) {
      o.text = 'You did it! The battlefield is open!'
      this.tutorialDone = true
      sim.machines[0].fast = false
      sim.gates[0].locked = false
      sim.emit('celebrate', sim.player, null, sim.player.x, 0, sim.player.z)
      for (const f of sim.fighters) {
        if (f.team !== 0 || !f.standing || f.act !== ACT.NONE) continue
        f.act = ACT.VICTORY
        f.actT = 0
      }
    } else this.showGoal()
    sim.emit('objective')
  }

  showGoal() {
    const g = this.currentGoal()
    const o = this.objective
    o.text = `Get ${g.kills} kills`
    o.value = Math.min(this.goalKills, g.kills)
    o.max = g.kills
    o.reward = g.reward.weapon && this.sim.player.weapon !== g.reward.weapon ? g.reward.weapon : 'cash'
  }

  spawnWave() {
    const { sim } = this
    const b = BASES[0]
    for (let i = 0; i < TUTORIAL.brawlers; i++) {
      const u = (i - 2) * 1.7
      const v = WORLD.halfD + 9 + (i % 2) * 1.8
      const f = sim.spawn('brawler', -1, worldX(b, u, v), worldZ(b, u, v), b.yaw + Math.PI)
      f.tutorial = true
      f.ai.cool = 0.8 + i * 0.5
      f.act = ACT.SPAWN
      sim.emit('brawlerIn', f, null, f.x, 0, f.z)
    }
    this.enemiesLeft = TUTORIAL.brawlers
  }

  update(dt) {
    const { sim } = this
    this.stageT += dt
    if (this.streakT > 0 && (this.streakT -= dt) <= 0) {
      this.streak = 1
      sim.emit('streak', null, null, 0, 0, 0, 0, 0, 1)
    }
    if (this.multiT > 0 && (this.multiT -= dt) <= 0) this.multi = 0
    const m = sim.machines[0]
    if (this.stage === STAGE.PAD) {
      const p = sim.player
      const b = BASES[0]
      if (p.standing && Math.hypot(p.x - worldX(b, WORLD.pad.u, WORLD.pad.v), p.z - worldZ(b, WORLD.pad.u, WORLD.pad.v)) < WORLD.pad.r + 0.2) {
        sim.startBuild(0)
        this.setStage(STAGE.BUILD)
      }
    } else if (this.stage === STAGE.BUILD) {
      if (m.built && this.stageT > m.type.buildAnim + 0.5) this.setStage(STAGE.CLONE)
    } else if (this.stage === STAGE.CLONE) {
      if (sim.cloneCount(0) >= 1 && this.stageT > 1) this.setStage(STAGE.FIGHT)
    } else if (this.stage === STAGE.CELEBRATE && this.stageT > TUTORIAL.celebrate) this.setStage(STAGE.GOALS)
  }

  onDeath(t, att, team, byHero, finished) {
    const { sim } = this
    if (t.tutorial) {
      this.enemiesLeft--
      if (this.stage === STAGE.FIGHT) {
        this.objective.text = this.enemiesLeft === 1 ? '1 enemy left.' : `${this.enemiesLeft} enemies left.`
        sim.emit('objective')
      }
    }
    if (team >= 0) {
      const tm = sim.teams[team]
      if (byHero) tm.kills++
      if (team === 0) this.reward(t, byHero, finished)
      else tm.cash += byHero ? ECONOMY.heroKill : ECONOMY.cloneKill
    }
    if (t.tutorial && this.enemiesLeft === 0 && this.stage === STAGE.FIGHT) this.setStage(STAGE.CELEBRATE)
  }

  reward(t, byHero, finished) {
    const { sim } = this
    const you = sim.teams[0]
    if (!byHero) {
      const cash = Math.round(ECONOMY.cloneKill)
      you.cash += cash
      sim.emit('cash', t, null, t.x, 1, t.z, 0, 0, cash, false)
      return
    }
    this.streak = this.streakT > 0 ? Math.min(ECONOMY.streakMax, this.streak + ECONOMY.streakStep) : 1
    this.streakT = ECONOMY.streakWindow
    this.multi++
    this.multiT = ECONOMY.multiKillWindow
    const cash = Math.round((ECONOMY.heroKill + (finished ? ECONOMY.finishBonus : 0)) * this.streak)
    you.cash += cash
    sim.emit('cash', t, sim.player, t.x, 1, t.z, 0, 0, cash, true)
    sim.emit('streak', null, null, 0, 0, 0, 0, 0, this.streak)
    if (this.multi > 1) sim.emit('multi', null, null, 0, 0, 0, 0, 0, this.multi)
    if (this.stage !== STAGE.GOALS) return
    this.goalKills++
    const g = this.currentGoal()
    if (this.goalKills >= g.kills) {
      this.goal++
      this.goalKills = 0
      if (g.reward.weapon && sim.player.weapon !== g.reward.weapon) {
        sim.player.weapon = g.reward.weapon
        sim.emit('weapon', sim.player, null, sim.player.x, 1, sim.player.z, 0, 0, 0, false, g.reward.weapon)
      } else {
        const c = g.reward.cash ?? 500
        you.cash += c
        sim.emit('goal', sim.player, null, sim.player.x, 1, sim.player.z, 0, 0, c)
      }
    }
    this.showGoal()
    sim.emit('objective')
  }
}
