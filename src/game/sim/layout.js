// Static map geometry shared by the simulation, the camera and the renderer.
// Each base has local axes: v points from its back fence to its gate (toward the map
// centre), u points to the right of someone looking out of the gate.
import { WORLD } from '../config.js'
import { TAU } from '../core/math.js'

const { halfW: W, halfD: D, gateHalf: G } = WORLD

export const BASES = Array.from({ length: WORLD.bases }, (_, i) => {
  const a = (i * TAU) / WORLD.bases
  const sx = Math.sin(a)
  const sz = Math.cos(a)
  // f: toward the centre. r: right of f.
  return { index: i, cx: sx * WORLD.baseRing, cz: sz * WORLD.baseRing, fx: -sx, fz: -sz, rx: sz, rz: -sx, yaw: Math.atan2(-sx, -sz) }
})

export const worldX = (b, u, v) => b.cx + b.rx * u + b.fx * v
export const worldZ = (b, u, v) => b.cz + b.rz * u + b.fz * v
export const localU = (b, x, z) => (x - b.cx) * b.rx + (z - b.cz) * b.rz
export const localV = (b, x, z) => (x - b.cx) * b.fx + (z - b.cz) * b.fz

// Height of the ground outside the walkable disc.
export const hillHeight = (r) => {
  const t = Math.min(1, Math.max(0, (r - WORLD.radius) / 46))
  return t ** 1.7 * 9
}

export function nearestBase(x, z) {
  let best = BASES[0]
  let bd = -Infinity
  for (let i = 0; i < BASES.length; i++) {
    const b = BASES[i]
    const d = x * b.cx + z * b.cz
    if (d > bd) {
      bd = d
      best = b
    }
  }
  return best
}

// Index of the base whose fence encloses the point, or -1 for open land.
export function regionOf(x, z) {
  const b = nearestBase(x, z)
  return Math.abs(localU(b, x, z)) < W && Math.abs(localV(b, x, z)) < D ? b.index : -1
}

// Solid shapes in base space. Fence segments: [u0, v0, u1, v1].
export const FENCES = [
  [-W, -D, W, -D],
  [-W, -D, -W, D],
  [W, -D, W, D],
  [-W, D, -G, D],
  [G, D, W, D],
]
const B = WORLD.board
const bh = B.half * Math.SQRT1_2
export const BOARD_SEG = [B.u - bh, B.v + bh, B.u + bh, B.v - bh]
// The leaves rest against these circles when open, so nobody can wedge behind them.
export const LEAF_CIRCLES = [
  [G + 0.95, D + 0.55, 0.85],
  [G + 1.2, D + 1.35, 0.45],
  [-G - 0.95, D + 0.55, 0.85],
  [-G - 1.2, D + 1.35, 0.45],
]
