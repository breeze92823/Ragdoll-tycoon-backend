// The daily chest and the three daily quests. Server rooms only: the day is the server's (UTC) and
// solo play has nobody to ask. A quest is named after the kind of deed it counts (rewards.js).
// State of a player: { day, quests: [{ id, n }], chest: chests opened so far, chestDay: when last }.
import { DAILY } from '../config.js'

const GROUPS = Object.values(DAILY.quests)
export const dayOf = (ms) => Math.floor(ms / 86_400_000)
export const questSize = (id) => GROUPS.find((g) => Object.hasOwn(g, id))?.[id] ?? 0
export const questDone = ({ id, n }) => n >= questSize(id)
export const questPay = (level) => DAILY.pay[Math.min(level, DAILY.pay.length - 1)]

// One quest from every group, none of them the day before's.
const draw = (before, rng) => GROUPS.map((g) => {
  const ids = Object.keys(g).filter((id) => !before.some((q) => q.id === id))
  return { id: ids[Math.floor(rng() * ids.length)], n: 0 }
})
const whole = (v, or) => (Number.isInteger(v) && v >= 0 ? v : or)

// What a save holds, brought up to today. Anything odd in it means new quests.
export function loadDaily(save, today, rng) {
  const quests = Array.isArray(save?.quests) ? save.quests.map((q) => ({ id: String(q?.id), n: whole(q?.n, 0) })) : []
  const d = { day: whole(save?.day, -1), quests, chest: whole(save?.chest, 0), chestDay: whole(save?.chestDay, -1) }
  if (quests.length !== GROUPS.length || !GROUPS.every((g, i) => Object.hasOwn(g, quests[i].id))) d.day = -1
  newDay(d, today, rng)
  return d
}
// Quests change with the day; the chest count never starts over. True if they did.
export function newDay(d, today, rng) {
  if (today <= d.day) return false
  d.day = today
  d.quests = draw(d.quests, rng)
  return true
}

// One thing done, whatever kinds it counts as. Returns the ids of the quests that finished, and
// 'all' after the last one.
export function countQuests(d, kinds) {
  const done = []
  for (const q of d.quests) {
    if (questDone(q) || !kinds.includes(q.id)) continue
    q.n++
    if (questDone(q)) done.push(q.id)
  }
  if (done.length && d.quests.every(questDone)) done.push('all')
  return done
}

export const chestPay = (chest) => DAILY.chest[chest % DAILY.chest.length]
export const chestReady = (d, today) => today > d.chestDay
