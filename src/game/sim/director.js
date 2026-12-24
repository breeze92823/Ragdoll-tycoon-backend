// Tutorial, goals, rewards and saving: the rules around the fighting.
import { ECONOMY, MACHINE, TUTORIAL, WEAPONS, WORLD } from '../config.js'
import { BASES, worldX, worldZ } from './layout.js'
import { ACT } from './fighter.js'
import { countGoal, goalAt, goalProgress, goalText, killKinds, settleDeath } from './rewards.js'
import { botBase, buildCauldron, GUIDE, guideStage, isGuide, levelOf, loadBase, onCauldronPad, packBase } from './base.js'

export const STAGE = { PAD: 'pad', BUILD: 'build', CLONE: 'clone', FIGHT: 'fight', CELEBRATE: 'celebrate', GOALS: 'goals' }

const TEXT = {
  [STAGE.PAD]: 'Step on the glowing pad to build your Clone Machine.',
  [STAGE.BUILD]: 'Building your Clone Machine...',
  [STAGE.CLONE]: 'Your first clone is on the way!',
  [STAGE.FIGHT]: `Defeat the ${TUTORIAL.brawlers} enemies. Click to swing.`,
  [STAGE.CELEBRATE]: 'You did it! The battlefield is open!',
  [GUIDE.CAULDRON]: 'Step on the pad to build the Mutation Cauldron.',
  [GUIDE.MACHINE]: 'Walk up to your Clone Machine.',
  [GUIDE.BOXER]: 'Get your free Boxer clone!',
  [GUIDE.EVOLVE]: 'Hit EVOLVE on the board to evolve your base.',
  [GUIDE.SECOND]: 'Put a clone in your second machine.',
}
// The objective line for a stage, in solo play and in rooms.
export function describe(o, stage, goal, goalKills, weapon) {
  o.max = 0
  o.reward = ''
  o.text = TEXT[stage] ?? ''
  if (stage !== STAGE.GOALS) return
  const g = goalAt(goal)
  o.text = goalText(g)
  o.value = Math.min(goalKills, g.n)
  o.max = g.n
  o.reward = g.reward.weapon && weapon !== g.reward.weapon ? g.reward.weapon : 'cash'
}

export class Director {
  constructor(sim, save) {
    this.sim = sim
    sim.director = this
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
      botBase(sim, i, save?.tutorialDone ? Number(save.baseLevel) || 0 : 0)
      for (const m of sim.machines[i]) m.progress = 0.55 + 0.1 * i // rivals are already up and running
      sim.gates[i].want = true
      sim.gates[i].p = 1
      sim.gates[i].solid = sim.gates[i].latched = false
    }
    if (save?.tutorialDone) {
      you.cash = Math.max(0, save.cash | 0)
      you.kills = Math.max(0, save.kills | 0)
      this.goal = Math.max(0, save.goal | 0)
      this.goalKills = goalProgress(this.goal, Math.max(0, save.goalKills | 0))
      if (WEAPONS[save.weapon]) sim.player.weapon = save.weapon
      loadBase(sim, 0, save)
      this.tutorialDone = true
      this.setStage(guideStage(sim, 0) || STAGE.GOALS)
    } else {
      sim.machines[0][0].hold = true
      this.setStage(STAGE.PAD)
    }
  }

  serialize() {
    const t = this.sim.teams[0]
    return { v: 2, tutorialDone: this.tutorialDone, cash: t.cash, kills: t.kills, goal: this.goal, goalKills: this.goalKills, weapon: this.sim.player.weapon, ...packBase(this.sim, 0) }
  }
  // Base purchases open once the opening fight is won.
  open() {
    return this.tutorialDone
  }

  isBot(i) {
    return i !== 0
  }

  setStage(s) {
    this.stage = s
    this.stageT = 0
    const { sim } = this
    describe(this.objective, s, this.goal, this.goalKills, sim.player.weapon)
    if (s === STAGE.CLONE) {
      sim.machines[0][0].hold = false
      sim.machines[0][0].fast = true
    } else if (s === STAGE.FIGHT) {
      sim.gates[0].locked = true
      sim.setGate(0, true)
      this.spawnWave()
    } else if (s === STAGE.CELEBRATE) {
      this.tutorialDone = true
      sim.machines[0][0].fast = false
      sim.gates[0].locked = false
      sim.emit('celebrate', sim.player, null, sim.player.x, 0, sim.player.z)
      for (const f of sim.fighters) {
        if (f.team !== 0 || !f.standing || f.act !== ACT.NONE) continue
        f.act = ACT.VICTORY
        f.actT = 0
      }
    }
    sim.emit('objective')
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
    const m = sim.machines[0][0]
    if (this.stage === STAGE.PAD) {
      const p = sim.player
      const b = BASES[0]
      if (p.standing && Math.hypot(p.x - worldX(b, WORLD.pad.u, WORLD.pad.v), p.z - worldZ(b, WORLD.pad.u, WORLD.pad.v)) < WORLD.pad.r + 0.2) {
        sim.startBuild(0)
        this.setStage(STAGE.BUILD)
      }
    } else if (this.stage === STAGE.BUILD) {
      if (m.built && this.stageT > MACHINE.buildAnim + 0.5) this.setStage(STAGE.CLONE)
    } else if (this.stage === STAGE.CLONE) {
      if (sim.cloneCount(0) >= 1 && this.stageT > 1) this.setStage(STAGE.FIGHT)
    } else if (this.stage === STAGE.CELEBRATE && this.stageT > TUTORIAL.celebrate) this.setStage(guideStage(sim, 0) || STAGE.GOALS)
    else if (isGuide(this.stage)) {
      if (onCauldronPad(sim.player)) buildCauldron(sim, 0)
      const next = guideStage(sim, 0) || STAGE.GOALS
      if (next !== this.stage) this.setStage(next)
    }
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
    for (const { text, v } of settleDeath(sim, t, team, byHero)) {
      sim.teams[team].cash += v
      if (team === 0) sim.emit('bonus', t, null, t.x, 1, t.z, 0, 0, v, false, text)
    }
    if (team >= 0) {
      const tm = sim.teams[team]
      if (byHero) tm.kills++
      if (team === 0) this.reward(t, byHero, finished)
      else tm.cash += (byHero ? ECONOMY.heroKill : ECONOMY.cloneKill) + levelOf(tm).killBonus
    }
    if (t.tutorial && this.enemiesLeft === 0 && this.stage === STAGE.FIGHT) this.setStage(STAGE.CELEBRATE)
  }

  reward(t, byHero, finished) {
    const { sim } = this
    const you = sim.teams[0]
    if (!byHero) {
      const cash = ECONOMY.cloneKill + levelOf(you).killBonus
      you.cash += cash
      sim.emit('cash', t, null, t.x, 1, t.z, 0, 0, cash, false)
      this.count(killKinds(t, byHero, finished))
      return
    }
    this.streak = this.streakT > 0 ? Math.min(ECONOMY.streakMax, this.streak + ECONOMY.streakStep) : 1
    this.streakT = ECONOMY.streakWindow
    this.multi++
    this.multiT = ECONOMY.multiKillWindow
    const cash = Math.round((ECONOMY.heroKill + (finished ? ECONOMY.finishBonus : 0)) * this.streak) + levelOf(you).killBonus
    you.cash += cash
    sim.emit('cash', t, sim.player, t.x, 1, t.z, 0, 0, cash, true)
    sim.emit('streak', null, null, 0, 0, 0, 0, 0, this.streak)
    if (this.multi > 1) sim.emit('multi', null, null, 0, 0, 0, 0, 0, this.multi)
    this.count(killKinds(t, byHero, finished))
  }

  // Something other than a kill that may count toward the goal: 'revives', 'mutants'.
  onDeed(team, kind) {
    if (team === 0) this.count([kind])
  }
  count(kinds) {
    if (!this.tutorialDone) return
    const { sim } = this
    const p = sim.player
    const won = countGoal(this, kinds, p.weapon)
    if (won?.weapon) {
      p.weapon = won.weapon
      sim.emit('weapon', p, null, p.x, 1, p.z, 0, 0, 0, false, won.weapon)
    } else if (won) {
      sim.teams[0].cash += won.cash
      sim.emit('goal', p, null, p.x, 1, p.z, 0, 0, won.cash)
    }
    describe(this.objective, this.stage, this.goal, this.goalKills, sim.player.weapon)
    sim.emit('objective')
  }
}
