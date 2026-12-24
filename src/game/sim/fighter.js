// One character: hero, clone or Brawler. Plain numbers only; slots are pooled by the sim.
import { BODY, LIFE, SIM } from '../config.js'
import { statsOf } from './base.js'

export const ACT = { NONE: 0, ATTACK: 1, REVIVE: 2, KICK: 3, SPAWN: 4, GETUP: 5, VICTORY: 6 }

export class Fighter {
  constructor(id) {
    this.id = id
    this.active = false
    this.uid = 0 // changes every time the slot is reused, so stale references are detectable
    this.hitBy = new Int32Array(SIM.maxFighters) // last swing serial of each attacker that hit us
    // What the controller (player input, AI, or a network peer later) wants this tick.
    this.intent = { mx: 0, mz: 0, sprint: false, jump: false, attack: false, reviveId: -1, kick: false, faceYaw: 0, useFace: false }
    this.ai = {}
    this.reset('clone', -1, 0, 0, 0, 1)
  }

  reset(kind, team, x, z, yaw, hp) {
    this.kind = kind
    this.team = team
    this.type = kind === 'clone' ? 'clone' : '' // clone type (config CLONE_TYPES)
    this.mut = '' // mutation (config MUTATIONS)
    this.stats = statsOf(kind, this.type)
    this.machine = 0 // machine slot that built this clone
    this.slowT = 0 // s of Frost slowness left
    this.look = 0
    this.player = false
    this.remote = false // moved by a client of the server room
    this.human = false // another player, as mirrored from a server room
    this.report = null // its latest reported position
    this.hold = 0 // sim time until which a dead hero waits (rewarded revive)
    this.tutorial = false
    this.bait = 0 // sim time until which bots leave the Golden Brawler to the players
    this.weapon = 'longsword'
    this.x = this.px = x
    this.z = this.pz = z
    this.y = this.py = 0
    this.yaw = this.pyaw = yaw
    this.vx = this.vz = this.vy = 0 // walking velocity
    this.kx = this.kz = 0 // knockback velocity
    this.grounded = true
    this.jumpT = 0
    this.airT = 0
    this.radius = BODY.radius
    this.hp = this.maxHp = hp
    this.state = LIFE.HEALTHY
    this.act = ACT.NONE
    this.actT = 0
    this.combo = 0 // next attack in the chain
    this.attack = 0 // attack being played
    this.swing = 0 // serial of the current swing
    this.bladeAngle = 0
    this.kicked = 0
    this.comboT = 0
    this.bufferT = 0
    this.hitstop = 0
    this.stun = 0
    this.hurtT = 9 // s since last hurt
    this.hurtDir = 0
    this.protect = 0
    this.shield = 0 // Newcomer Shield (config SHIELD), kept by the room's director
    this.armLost = 0 // 0 none, 1 left, 2 right
    this.legLost = 0
    this.downT = 0
    this.downedBy = -1 // uid of whoever downed us
    this.downedTeam = -1
    this.downedByHero = false
    this.reviver = -1 // slot id of the ally reviving us
    this.reviving = -1 // slot id of the ally we are reviving
    this.reviveP = 0
    this.respawnT = 0
    this.lastAttacker = -1
    this.sprinting = false
    this.hitBy.fill(0)
    const i = this.intent
    i.mx = i.mz = 0
    i.sprint = i.jump = i.attack = i.kick = i.useFace = false
    i.reviveId = -1
    const a = this.ai
    a.target = -1
    a.targetUid = 0
    a.token = false
    a.chain = 0
    a.cool = 0.5
    a.goalX = x
    a.goalZ = z
    a.hasGoal = false
    a.wx = x
    a.wz = z
    a.moving = false
    a.sprint = false
    a.stop = 0.4
    a.mode = 0
    a.modeT = 0
    a.stuckT = 0
    a.sx = x
    a.sz = z
    a.detourT = 0
    a.detour = 1
    a.reviveId = -1
    a.strafe = 1
    a.wait = 0
    a.rest = 0
    a.hurry = false
    a.avx = a.avz = 0
    a.slot = 0
  }

  // Makes this clone a Boxer, a Golden Sumo... or a Brawler the Golden Brawler.
  setType(type, mut = '', level = 0) {
    this.type = type
    this.mut = mut
    this.stats = statsOf(this.kind, type, mut, level)
    this.radius = this.stats.radius
  }

  get standing() {
    return this.active && this.state < LIFE.DOWNED
  }
  get alive() {
    return this.active && this.state !== LIFE.DEAD
  }
}
