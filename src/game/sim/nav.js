// Collision against the map and gate-aware navigation. The map is simple enough that
// waypoints (doorway in, doorway out, base corner) replace a navmesh.
import { BODY, GATE, WORLD } from '../config.js'
import { BASES, BOARD_SEG, FENCES, LEAF_CIRCLES, localU, localV, nearestBase, regionOf, worldX, worldZ } from './layout.js'

const { halfW: W, halfD: D, gateHalf: G } = WORLD

let pu = 0
let pv = 0
function pushSegment(s, thick, maxPush) {
  const du = s[2] - s[0]
  const dv = s[3] - s[1]
  let t = ((pu - s[0]) * du + (pv - s[1]) * dv) / (du * du + dv * dv)
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return pushCircle(s[0] + du * t, s[1] + dv * t, thick, maxPush)
}
function pushCircle(cu, cv, r, maxPush) {
  const du = pu - cu
  const dv = pv - cv
  const min = r + BODY.radius
  const d2 = du * du + dv * dv
  if (d2 >= min * min) return false
  const d = Math.sqrt(d2)
  let push = min - d
  if (push > maxPush) push = maxPush
  if (d < 1e-5) pv += push
  else {
    pu += (du / d) * push
    pv += (dv / d) * push
  }
  return true
}
const GATE_SEG = [-G, D, G, D]

// Moves a fighter out of every solid it touches. `prevX/Z` is where it was before the step:
// changing region is only legal through a doorway whose gate is not solid.
export function collide(f, prevX, prevZ, gates, blocks, dt) {
  const soft = GATE.pushSpeed * dt
  const b = nearestBase(f.x, f.z)
  pu = localU(b, f.x, f.z)
  pv = localV(b, f.x, f.z)
  let hit = false
  if (Math.abs(pu) < W + 4 && Math.abs(pv) < D + 4) {
    const gate = gates[b.index]
    const u0 = localU(b, prevX, prevZ)
    const v0 = localV(b, prevX, prevZ)
    for (let i = 0; i < FENCES.length; i++) hit = pushSegment(FENCES[i], WORLD.fenceThick, 9) || hit
    if (gate.solid) hit = pushSegment(GATE_SEG, WORLD.fenceThick, gate.latched ? 9 : soft) || hit
    else for (let i = 0; i < 4; i++) hit = pushCircle(LEAF_CIRCLES[i][0], LEAF_CIRCLES[i][1], LEAF_CIRCLES[i][2], soft * 2) || hit
    for (const q of blocks[b.index]) hit = pushCircle(q.u, q.v, q.r, soft * 2) || hit
    hit = pushCircle(WORLD.chest.u, WORLD.chest.v, WORLD.chest.r, 9) || hit
    hit = pushSegment(BOARD_SEG, 0.3, 9) || hit
    const wasIn = Math.abs(u0) < W && Math.abs(v0) < D
    const isIn = Math.abs(pu) < W && Math.abs(pv) < D
    if (wasIn !== isIn && (gate.solid || Math.abs(pu) > G || Math.abs(pv - D) > 1.2)) {
      pu = u0
      pv = v0
      hit = true
    }
    if (hit) {
      f.x = worldX(b, pu, pv)
      f.z = worldZ(b, pu, pv)
    }
  }
  const r = Math.hypot(f.x, f.z)
  if (r > WORLD.radius) {
    f.x *= WORLD.radius / r
    f.z *= WORLD.radius / r
    hit = true
  }
  return hit
}

// Can a weapon or hand reach from a to b? Fences and closed gates block it.
export function clearBetween(ax, az, bx, bz, gates) {
  const ra = regionOf(ax, az)
  const rb = regionOf(bx, bz)
  if (ra === rb) return true
  if (ra >= 0 && rb >= 0) return false
  const b = BASES[ra >= 0 ? ra : rb]
  if (gates[b.index].solid) return false
  const v0 = localV(b, ax, az)
  const v1 = localV(b, bx, bz)
  if ((v0 - D) * (v1 - D) > 0) return false
  const t = (D - v0) / (v1 - v0 || 1e-6)
  const u = localU(b, ax, az) * (1 - t) + localU(b, bx, bz) * t
  return Math.abs(u) < G
}

// True when a walking route exists right now.
export function reachable(ax, az, bx, bz, gates) {
  const ra = regionOf(ax, az)
  const rb = regionOf(bx, bz)
  if (ra === rb) return true
  if (ra >= 0 && gates[ra].solid) return false
  if (rb >= 0 && gates[rb].solid) return false
  return true
}

function crossesRect(u0, v0, u1, v1, hw, hd) {
  let t0 = 0
  let t1 = 1
  const du = u1 - u0
  const dv = v1 - v0
  for (let k = 0; k < 4; k++) {
    const p = k === 0 ? -du : k === 1 ? du : k === 2 ? -dv : dv
    const q = k === 0 ? u0 + hw : k === 1 ? hw - u0 : k === 2 ? v0 + hd : hd - v0
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return false
    } else {
      const r = q / p
      if (p < 0) {
        if (r > t1) return false
        if (r > t0) t0 = r
      } else {
        if (r < t0) return false
        if (r < t1) t1 = r
      }
    }
  }
  return t0 < t1
}

function outsideStep(x, z, tx, tz, out) {
  out.x = tx
  out.z = tz
  let hitBase = null
  let hitD = Infinity
  for (let i = 0; i < BASES.length; i++) {
    const b = BASES[i]
    const d = Math.hypot(b.cx - x, b.cz - z)
    if (d < hitD && crossesRect(localU(b, x, z), localV(b, x, z), localU(b, tx, tz), localV(b, tx, tz), W + 0.45, D + 0.45)) {
      hitBase = b
      hitD = d
    }
  }
  if (!hitBase) return
  const u = localU(hitBase, x, z)
  const v = localV(hitBase, x, z)
  const tu = localU(hitBase, tx, tz)
  const tv = localV(hitBase, tx, tz)
  let best = Infinity
  for (let i = 0; i < 4; i++) {
    const cu = (i & 1 ? 1 : -1) * (W + 1.4)
    const cv = (i & 2 ? 1 : -1) * (D + 1.4)
    if (crossesRect(u, v, cu, cv, W + 0.3, D + 0.3)) continue
    const dc = Math.hypot(cu - u, cv - v)
    if (dc < 0.8) continue // already standing on this corner
    const cost = dc + Math.hypot(tu - cu, tv - cv) + (crossesRect(cu, cv, tu, tv, W + 0.3, D + 0.3) ? 20 : 0)
    if (cost < best) {
      best = cost
      out.x = worldX(hitBase, cu, cv)
      out.z = worldZ(hitBase, cu, cv)
    }
  }
}

// Writes the next point to walk toward into `out`; false when a closed gate blocks the way.
// `blocks` are the solid things in each base (see refreshBlocks in base.js).
export function nextWaypoint(x, z, tx, tz, gates, out, blocks) {
  const rf = regionOf(x, z)
  const rt = regionOf(tx, tz)
  if (rf === rt) {
    if (rf < 0) outsideStep(x, z, tx, tz, out)
    else {
      out.x = tx
      out.z = tz
      around(blocks?.[rf], BASES[rf], x, z, tx, tz, out)
    }
    return true
  }
  if (rf >= 0) {
    if (gates[rf].solid) return false
    const b = BASES[rf]
    const u = localU(b, x, z)
    const v = localV(b, x, z)
    const lined = Math.abs(u) < G - 0.75
    if (lined && v > D - 4.5) {
      out.x = worldX(b, u * 0.7, D + 2.6)
      out.z = worldZ(b, u * 0.7, D + 2.6)
    } else {
      const au = Math.max(-1.2, Math.min(1.2, u))
      out.x = worldX(b, au, D - 2.2)
      out.z = worldZ(b, au, D - 2.2)
      around(blocks?.[rf], b, x, z, out.x, out.z, out)
    }
    return true
  }
  if (gates[rt].solid) return false
  const b = BASES[rt]
  const u = localU(b, x, z)
  const v = localV(b, x, z)
  if (Math.abs(u) < G - 0.75 && v > D && v < D + 4.5) {
    out.x = worldX(b, u * 0.7, D - 2.4)
    out.z = worldZ(b, u * 0.7, D - 2.4)
  } else outsideStep(x, z, worldX(b, Math.max(-1.1, Math.min(1.1, u)), D + 2.9), worldZ(b, Math.max(-1.1, Math.min(1.1, u)), D + 2.9), out)
  return true
}

// Skirts the first solid thing (machine, cauldron) that stands on the straight line.
function around(blocks, b, x, z, tx, tz, out) {
  if (!blocks) return
  const dx = tx - x
  const dz = tz - z
  const len2 = dx * dx + dz * dz
  if (len2 < 0.01) return
  const len = Math.sqrt(len2)
  let first = 1
  for (const q of blocks) {
    if (q.wall) continue
    const mx = worldX(b, q.u, q.v)
    const mz = worldZ(b, q.u, q.v)
    const t = ((mx - x) * dx + (mz - z) * dz) / len2
    if (t <= 0 || t >= first) continue
    const ox = x + dx * t - mx
    const oz = z + dz * t - mz
    const d = Math.hypot(ox, oz)
    const clear = q.r + BODY.radius + 0.35
    if (d >= clear) continue
    first = t
    const nx = d > 0.05 ? ox / d : -dz / len
    const nz = d > 0.05 ? oz / d : dx / len
    out.x = mx + nx * (clear + 0.3)
    out.z = mz + nz * (clear + 0.3)
  }
}
