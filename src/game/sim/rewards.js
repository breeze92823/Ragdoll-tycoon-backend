// Goals, kill sprees, the bounty crown and the Golden Brawler: the reward rules that solo play
// (director.js) and server rooms (mpdirector.js) share. Who gets paid, and how a player hears
// about it, is up to the director.
import { BOUNTY, GOAL_LOOP, GOALS, GOLDEN, LIFE, SPREES } from '../config.js'

export const isGolden = (f) => f.kind === 'brawler' && f.mut !== ''

// --- Goals: `s` holds { goal, goalKills }, the goal's number and the progress on it ------------------
// After the last goal the list starts again at GOAL_LOOP.
export const goalAt = (n) => GOALS[n < GOALS.length ? n : GOAL_LOOP + ((n - GOAL_LOOP) % (GOALS.length - GOAL_LOOP))]
// A saved goal may since have become a shorter one: it still takes one more step to finish.
export const goalProgress = (goal, done) => Math.min(done, goalAt(goal).n - 1)

const GOAL_TEXT = {
  kills: (n) => `Get ${n} kills`,
  revives: (n) => `Revive ${n} of your clones`,
  heroes: (n) => `Defeat ${n} rival heroes`,
  mutants: (n) => (n === 1 ? 'Get a mutant clone' : `Get ${n} mutant clones`),
  cloneKills: (n) => `Your clones: get ${n} kills`,
  finishes: (n) => `Finish ${n} downed enemies`,
  // Daily quests only (daily.js)
  armies: () => 'Fill your army',
  triples: (n) => `Get ${n} triple kills`,
  sprees: () => `Get ${SPREES[0]} kills without dying`,
  trophies: () => 'Beat a Golden Brawler or the crown holder',
}
export const goalText = ({ kind, n }) => GOAL_TEXT[kind](n)

// What a kill counts as.
export function killKinds(t, byHero, finished) {
  if (!byHero) return ['cloneKills']
  const kinds = ['kills']
  if (t.kind === 'hero') kinds.push('heroes')
  if (finished) kinds.push('finishes')
  return kinds
}
// One thing done, whatever kinds it counts as. Returns the reward if that finished the goal.
export function countGoal(s, kinds, weapon) {
  const g = goalAt(s.goal)
  if (!kinds.includes(g.kind) || ++s.goalKills < g.n) return null
  s.goal++
  s.goalKills = 0
  return g.reward.weapon && weapon !== g.reward.weapon ? { weapon: g.reward.weapon } : { cash: g.reward.cash ?? 500 }
}

// --- Sprees and the crown ------------------------------------------------------------------------
// A spree is a hero's kills without dying. The longest one, from BOUNTY.min up, wears the crown;
// a tie leaves it where it is.
export function updateCrown(sim) {
  const { teams } = sim
  let best = sim.crown >= 0 && teams[sim.crown].spree >= BOUNTY.min ? sim.crown : -1
  teams.forEach((t, i) => {
    if (t.spree >= BOUNTY.min && (best < 0 || t.spree > teams[best].spree)) best = i
  })
  if (best === sim.crown) return
  sim.crown = best
  if (best < 0) return
  const h = sim.fighters[teams[best].hero]
  sim.emit('crown', h, null, h.x, 1, h.z, 0, 0, best)
}

// After every death. Returns the bonuses `team` earned with it: [{ text, v }].
export function settleDeath(sim, t, team, byHero) {
  const bonuses = []
  if (t.kind === 'hero') {
    const crowned = sim.crown === t.team
    sim.teams[t.team].spree = 0
    if (crowned && team >= 0 && team !== t.team) bonuses.push({ text: 'bounty', v: BOUNTY.reward })
  }
  if (isGolden(t) && team >= 0) bonuses.push({ text: 'golden', v: GOLDEN.reward })
  if (byHero && team >= 0) {
    const h = sim.fighters[sim.teams[team].hero]
    // An enemy may bleed out after the hero who downed it has died: that starts no new spree.
    if (h.state !== LIFE.DEAD) {
      const n = ++sim.teams[team].spree
      if (SPREES.includes(n)) sim.emit('spree', h, null, h.x, 1, h.z, 0, 0, n)
    }
  }
  updateCrown(sim)
  return bonuses
}
