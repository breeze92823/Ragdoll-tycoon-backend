// Every tunable value lives here. The simulation (src/sim) reads only this file, so it also
// runs in Node for the tests.

// --- Identity / portal (used by bloxity.js) -----------------------------------
export const GAME_SLUG = 'ragdoll-tycoon' // must match the slug registered on bloxity.io
export const GAME_TITLE = 'Ragdoll Tycoon'
const ENV = import.meta.env ?? {}
export const DEV_MODE = ENV.VITE_DEV_MODE === 'true'
export const SERVER_URL = ENV.VITE_SERVER_URL || '' // overrides the matchmaker (local servers)
export const COARSE_POINTER = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
export const FONT = 'Fredoka'

const deg = (d) => (d * Math.PI) / 180

// --- World (metres, +Y up) -----------------------------------------------------
export const WORLD = {
  bases: 5,
  baseRing: 41, // centre of the map to the centre of a base
  halfW: 13, // half width of a base (u axis, along the gate side)
  halfD: 13, // half depth of a base (v axis, toward the map centre)
  gateHalf: 2.3, // half width of the gate opening
  gateOpenAngle: deg(125), // how far each leaf swings outward
  fenceHeight: 1.35,
  fenceThick: 0.16,
  radius: 90, // walkable radius; the foothills start here
  rimSoft: 4, // walking uphill slows over this distance before the rim
  centreRadius: 22, // open battlefield
  pad: { u: 0, v: -7.2, r: 1.25 },
  machine: { u: 0, v: -9.6, r: 1.45 },
  // One spot per Clone Machine slot, clear of the gate, spawn, chest, board and cauldron.
  machines: [{ u: 0, v: -9.6 }, { u: 5.2, v: -9.6 }, { u: -5.2, v: -9.6 }],
  teamPad: { dv: 3.15, half: 1.05 }, // the TEAM pad in front of each machine
  cauldron: { u: -10.9, v: 2.4, r: 1.5, stirrer: 1.9, padU: -7.7, padV: 2.4, padR: 1.15 },
  chest: { u: 11.5, v: 11.4, r: 1.05, reach: 2.7 }, // reach: how close to open the daily chest
  board: { u: -11.05, v: -11.05, half: 2.75 }, // stands diagonally across a back corner
  playerSpawn: { u: 0, v: -0.4 },
  heroSpawn: { u: 0, v: -4.6 },
}

export const SIM = {
  step: 1 / 60,
  maxSteps: 5,
  maxFighters: 48,
  gravity: -24,
  thinkEvery: 6, // ticks between AI decisions (staggered per fighter)
}

// --- Teams -----------------------------------------------------------------------
// index 0 is the local player. `look` picks hair/outfit in view/looks.js.
export const TEAMS = [
  { name: 'You', color: '#ffd21f', look: 0 },
  { name: 'Blockbeard', color: '#ff7a2e', look: 1 },
  { name: 'Lady Wobble', color: '#b46bff', look: 2 },
  { name: 'Sir Bonk', color: '#33c9f0', look: 3 },
  { name: 'Capt. Crumb', color: '#ff5fa0', look: 4 },
]
export const NEUTRAL = -1

// --- Characters --------------------------------------------------------------------
export const BODY = { radius: 0.45, height: 1.95 }
export const MOVE = { walk: 5.6, sprint: 8.6, accel: 55, turn: 14, hurry: 1.55, jump: 7.6, crawl: 0.9, limp: 0.68, legLost: 0.72 }
export const KINDS = {
  hero: { hp: 100, speed: 1, damage: 1 },
  clone: { hp: 46, speed: 0.97, damage: 0.62 },
  brawler: { hp: 40, speed: 0.86, damage: 0.55 },
}
export const PLAYER_HP = 130
export const REGEN = { delay: 5, perSecond: 5 } // healthy characters only: Injured never heals back

// --- Weapons -------------------------------------------------------------------------
export const WEAPONS = {
  longsword: { name: 'Longsword', damage: 11, reach: 2.25, speed: 1, trail: '#dff4ff', mesh: 0 },
  katana: { name: 'Katana', damage: 14, reach: 2.45, speed: 1.16, trail: '#ff8df2', mesh: 1 },
  club: { name: 'Club', damage: 10, reach: 2.0, speed: 0.92, trail: '#ffffff', mesh: 2 },
}
// The three-hit chain. Angles are blade yaw relative to facing, + = the character's left.
// style 0 = flat slash, 1 = overhead chop.
export const ATTACKS = [
  { windup: 0.07, strike: 0.11, recover: 0.2, from: deg(-105), to: deg(85), damage: 1, reach: 1, knock: 4.2, lunge: 3.6, style: 0, tilt: deg(-14) },
  { windup: 0.06, strike: 0.11, recover: 0.2, from: deg(105), to: deg(-85), damage: 1.1, reach: 1, knock: 4.6, lunge: 3.6, style: 0, tilt: deg(12) },
  { windup: 0.13, strike: 0.11, recover: 0.32, from: deg(42), to: deg(-42), damage: 1.75, reach: 1.12, knock: 9, lunge: 6.2, style: 1, tilt: 0, heavy: true },
]
export const COMBAT = {
  buffer: 0.28, // s an early click is remembered
  chainAt: 0.3, // fraction of recovery after which the next swing may start
  comboReset: 0.55, // s after recovery before the chain restarts at 1
  aimRange: 4.2,
  aimCone: deg(80),
  aiWindup: 2.6, // AI wind-ups are longer, so swings can be read
  hitStop: 0.05,
  hitStopHeavy: 0.075,
  hitStopKill: 0.08,
  stun: 0.26,
  knockDamp: 7.5,
}

// --- Life states ------------------------------------------------------------------------
export const LIFE = { HEALTHY: 0, INJURED: 1, DOWNED: 2, DEAD: 3 }
export const LIVES = {
  injuredAt: 0.35,
  injuredDamage: 0.7,
  injuredAttackSpeed: 0.8,
  armLostDamage: 0.6,
  limbChance: 0.55, // chance a heavy hit on an injured body disables a limb
  downChance: { hero: 0.8, clone: 0.65, brawler: 0.42 }, // otherwise a fatal hit kills outright
  heavyKillChance: 0.7, // very powerful hits usually skip the downed state
  downTime: 8,
  downGrace: 0.35, // s after going down before a finishing hit counts
  reviveTime: 2,
  reviveRange: 1.9,
  reviveHealth: 0.4,
  reviveProtect: 1.6,
  safeRadius: 5.5, // AI only revives when no enemy is this close
  respawnTime: 4,
  respawnProtect: 3,
  kickRange: 2.0,
  kickSpeed: 11,
}

// --- Clone types -------------------------------------------------------------------------------
// Fighting stats are multiples of the plain clone's (KINDS.clone with a longsword). `w` and `h` are
// body width and height. arc narrows the swing (punches, thrusts). style picks the attack pose.
export const CLONE_TYPES = {
  clone: { name: 'Clone', price: 0, capacity: 1, buildTime: 7, hp: 1, damage: 1, speed: 1, reach: 1, attack: 1, knock: 1, w: 1, h: 1, color: '#f4f6ff', role: 'Balanced' },
  boxer: { name: 'Boxer', price: 0, capacity: 1, buildTime: 8, hp: 1.2, damage: 0.72, speed: 1.06, reach: 0.74, attack: 1.65, knock: 0.7, arc: 0.4, w: 1, h: 1, style: 'punch', color: '#ff4b4b', role: 'Fast punches' },
  tall: { name: 'Tall', price: 2500, capacity: 1, buildTime: 10, hp: 1.25, damage: 1.15, speed: 1, reach: 1.32, attack: 0.95, knock: 1.1, w: 0.92, h: 1.3, color: '#4aa8ff', role: 'Long reach' },
  sumo: { name: 'Sumo', price: 4000, capacity: 2, buildTime: 16, hp: 3.1, damage: 1.5, speed: 0.74, reach: 0.95, attack: 0.8, knock: 2.6, arc: 0.6, w: 1.28, h: 1.06, style: 'punch', color: '#ffc85a', role: 'Heavy tank' },
  spearman: { name: 'Spearman', price: 9000, capacity: 1, buildTime: 11, hp: 0.75, damage: 1.45, speed: 1.02, reach: 1.62, attack: 1, knock: 0.9, arc: 0.22, w: 1, h: 1, style: 'thrust', color: '#d9a05b', role: 'Longest reach' },
  dwarf: { name: 'Dwarf', price: 12000, capacity: 1, buildTime: 13, hp: 1.15, damage: 1.7, speed: 1.24, reach: 0.95, attack: 1.12, knock: 1.4, w: 0.98, h: 0.7, color: '#ff9a3d', role: 'Small and fierce' },
  medic: { name: 'Medic', price: 20000, capacity: 1, buildTime: 13, hp: 1.35, damage: 0.45, speed: 1.12, reach: 0.9, attack: 1, knock: 0.6, revive: 2.2, w: 1, h: 1, color: '#7be08a', role: 'Fast revives' },
}
// Rolled when a machine finishes a clone at a base with a cauldron. `share`: part of all mutations.
export const MUTATIONS = {
  giant: { name: 'Giant', share: 50, size: 1.35, hp: 1.8, damage: 1.15, speed: 0.85, color: '#8dff6a' },
  frost: { name: 'Frost', share: 25, slow: 1.4, color: '#7fdcff' }, // slow: seconds its hits slow an enemy
  shadow: { name: 'Shadow', share: 18, speed: 1.28, attack: 1.3, color: '#a45cff' },
  golden: { name: 'Golden', share: 7, hp: 1.7, damage: 1.6, color: '#ffd23a' },
}
// Building the cauldron promises a mutant: if the clones before it were all plain, this one is not.
export const FIRST_MUTANT = 5
export const FROST_SLOW = { clone: 0.55, brawler: 0.55, hero: 0.75 }

// --- Clone Training: per clone type, for good -------------------------------------------------------
// Each level adds `step` to the health and to the damage of every clone of that type.
export const TRAINING = {
  step: 0.02,
  prices: [2000, 3000, 4500, 6750, 10000, 15000, 23000, 34000, 51000, 77000],
  stars: [5, 10], // levels that put a star over the clone
}

// --- Base levels: one row per level --------------------------------------------------------------
// cost: cash to reach this level. capacity: shared by all machines of the base. unlocks: clone types.
// killBonus: extra cash per kill. look: how the base is built (view/baselook.js); wall: its height;
// tower: radius of solid corner towers.
// A new level is a new row. More than three machines also need a spot in WORLD.machines.
export const BASE_LEVELS = [
  { name: 'Camp', cost: 0, machines: 1, capacity: 4, unlocks: ['clone', 'boxer'], killBonus: 0, mutation: 0.05, look: 'camp', wall: 1.35 },
  { name: 'Outpost', cost: 0, machines: 2, capacity: 4, unlocks: ['tall', 'sumo'], killBonus: 5, mutation: 0.05, look: 'outpost', wall: 1.75 },
  { name: 'Fort', cost: 18000, machines: 3, capacity: 5, unlocks: ['spearman', 'dwarf'], killBonus: 10, mutation: 0.1, look: 'fort', wall: 1.95 },
  { name: 'Fortress', cost: 45000, machines: 3, capacity: 6, unlocks: ['medic'], killBonus: 15, mutation: 0.15, look: 'fortress', wall: 2.15, tower: 0.75 },
]
export const MACHINE = { buildAnim: 2.7, firstCloneTime: 2.6, stepOut: 0.55, protect: 0.8 }
// Solo rivals sit around the player's level: one entry per base.
export const BOT_LEVELS = [0, 0, 1, -1, 1]
// Bots in server rooms sit around the players' average level: one offset per bot. After a player
// joins, leaves or evolves they wait `settle` seconds, then move one bot by one level every `gap`.
export const ROOM_BOTS = { offsets: [0, -1, 1, 0], settle: 10, gap: 10, check: 0.5, clear: 3 } // clear: m around a base without players

// --- Newcomer Shield (server rooms) ---
// From joining until the first clone is out, plus `grace` seconds, a player cannot be hurt inside
// their own base. Once per join; leaving the base or attacking someone ends it.
export const NEWCOMER = { grace: 5, hold: 0.8 } // hold: s of protection kept topped up (AI skips targets above 0.6)
export const SHIELD = { NONE: 0, WAITING: 1, GRACE: 2 }

// --- Gate ---------------------------------------------------------------------------------
export const GATE = { time: 0.75, range: 3.6, pushSpeed: 3.2, solidAbove: 0.55 }

// --- AI ----------------------------------------------------------------------------------------
export const AI = {
  aggro: { hero: 15, clone: 9.5, brawler: 10 },
  leash: 15, // clones break off when this far from their hero
  maxAttackers: 2, // fighters allowed to swing at one target at a time
  ringRadius: 2.9, // where the others wait
  cooldown: { hero: [0.35, 0.8], clone: [0.6, 1.3], brawler: [0.9, 1.9] },
  chain: { hero: 3, clone: 2, brawler: 2 },
  followGap: 2.2,
  closedMax: 7, // s a rival may stay shut in
  musterMax: 11,
  brawlers: 13, // neutral Brawlers kept on the battlefield; with full armies there is no room for more
  brawlerRespawn: 1.4,
}

// --- Economy and goals --------------------------------------------------------------------------
export const ECONOMY = {
  startCash: 30,
  heroKill: 60,
  cloneKill: 60,
  finishBonus: 20,
  streakWindow: 7,
  streakStep: 0.25,
  streakMax: 3,
  multiKillWindow: 3.2,
}
export const TUTORIAL = { brawlers: 5, celebrate: 3.4 }
// kind: what counts (sim/rewards.js). Saves hold a goal's number: only ever add at the end.
export const GOALS = [
  { kind: 'kills', n: 10, reward: { weapon: 'katana' } },
  { kind: 'kills', n: 25, reward: { cash: 500 } },
  { kind: 'kills', n: 50, reward: { cash: 1200 } },
  { kind: 'kills', n: 100, reward: { cash: 3000 } },
  { kind: 'revives', n: 5, reward: { cash: 2000 } },
  { kind: 'heroes', n: 3, reward: { cash: 2500 } },
  { kind: 'mutants', n: 1, reward: { cash: 2500 } },
  { kind: 'cloneKills', n: 40, reward: { cash: 3000 } },
  { kind: 'finishes', n: 20, reward: { cash: 3000 } },
  { kind: 'kills', n: 100, reward: { cash: 3000 } },
]
export const GOAL_LOOP = 4 // after the last goal the list goes on from this one

// --- Kill sprees, the bounty crown and the Golden Brawler ----------------------------------------
export const SPREES = [10, 25, 50, 100] // kills without dying that everybody hears about
export const BOUNTY = { min: 10, reward: 500 } // the longest spree wears the crown; paid for defeating them
// A rare Brawler in the place of a plain one. hp, damage, speed, size: multiples of a Brawler's.
// every: s from one's death to the next. grace: s in which bots leave it to the players.
export const GOLDEN = { hp: 6, damage: 1.2, speed: 0.95, size: 1.35, reward: 500, every: [90, 150], grace: 20 }

// Daily chest and quests (sim/daily.js), in server rooms. A day skipped costs nothing: the next chest
// waits, and after the last the row starts again. Quests: one per group, { kind: how many }.
// pay: per quest, by base level. all: finishing all three pays this many quests more.
export const DAILY = {
  chest: [500, 750, 1000, 1500, 2000, 2500, 5000],
  quests: {
    fight: { kills: 40, finishes: 12, heroes: 5 },
    army: { cloneKills: 25, revives: 5, armies: 1 },
    skill: { triples: 3, sprees: 1, trophies: 1 },
  },
  pay: [500, 1500, 2000, 2500],
  all: 2,
}

// --- The player: original values of this project's base, do not retune ------------------
// Avatar rig, animation, movement, camera and touch controls (avatar/, camera.js, input.js, touch.js).
export const MODES = ['character', 'player']
export const START_MODE = 'character'
export const PHYSICS = {
  gravity: -22, // m/s^2 for dynamic bodies and the player
  fixedStep: 1 / 60, // s per physics tick; rendering interpolates between ticks
  maxSubSteps: 5, // a long frame never runs more ticks than this
  walkSpeed: 8, // m/s
  sprintSpeed: 14, // m/s with Shift held
  accel: 70, // m/s^2 toward the target velocity on the ground
  airAccel: 22, // m/s^2 steering while airborne
  decel: 60, // m/s^2 when no key is held
  turnSpeed: 12, // rad/s the body turns toward its heading
  jumpSpeed: 8.5, // m/s
  coyoteTime: 0.1, // s after leaving a ledge a jump still counts
  jumpBuffer: 0.12, // s a jump pressed before landing is remembered
  stepHeight: 0.45, // m autostep
  maxSlope: 50, // degrees the player can walk up
  snapToGround: 0.4, // m the controller stays glued to downward steps and slopes
  pushMass: 80, // kg the character weighs when shoving crates
  killY: -6, // sank this far: respawn
}
export const PLAYER_DIMS = { radius: 0.75, height: 1.8 } // capsule the character controller moves
export const CHARACTER_COLORS = { skin: '#f2c79a', suit: '#2f6fd0', hair: '#4a2f1c' }
export const MATERIAL_PBR = {
  PLAYER: { roughness: 0.7, metalness: 0 },
  GROUND: { roughness: 0.95, metalness: 0 },
}
export const TOUCH = {
  deadZone: 0.12, // fraction of the joystick radius that does nothing
  lookScale: 1.5, // touch drag pixels -> look, relative to a mouse pixel
  pinchPixelsPerNotch: 30, // finger spread change that equals one wheel notch
}
export const CAMERA = {
  fov: 70,
  near: 0.1,
  far: 1200,
  startPitch: 0.14, // radians above the horizon (low chase cam)
  minPitch: -0.35,
  maxPitch: 1.25,
  firstPersonPitch: 1.45, // |pitch| limit looking up/down in player mode
  eyeHeight: 0.92, // eye height as a fraction of player height (player mode)
  distance: 12.4, // resting boom length, m
  minDistance: 2.5, // wheel in past this enters player mode
  maxDistance: 26,
  followLerp: 14, // 1/s: the one smoothing stage, on the point the camera follows
  targetHeight: 1.2, // look-at point as a fraction of player height
  lookSensitivity: 0.0026, // rad per pixel of mouse movement
  zoomStep: 0.9, // m per wheel notch
  zoomEase: 12, // 1/s the zoom glides to its target
  speedFov: 6, // degrees the FOV widens at sprint speed
  speedEase: 3, // 1/s the speed framing eases in and out
  clearEase: 6, // 1/s the boom eases back out once a wall stops blocking it
}
// The base rig, measured from player.glb: origin at the feet, 6.4 units tall at bind pose.
export const RIG_HEIGHT = 6.4
// Bind-pose values of the rig nodes the SDK proportions drive.
export const RIG = { armOffsetX: 2, legOffsetX: 0.6, neckOffsetY: 0.6 }
// getProportions() ranges, straight from the SDK spec; clamped before they reach the scene graph.
export const PROPORTIONS = {
  height: { def: 1, min: 0.5, max: 1.6 },
  shoulderWidth: { def: 1, min: 0.5, max: 1.5 },
  armLength: { def: 1, min: 0.05, max: 3 },
  legOffsetX: { def: 1, min: -0.7, max: 5 },
  torsoScaleX: { def: 1, min: 0.3, max: 2 },
  neckHeight: { def: 1, min: 0.94, max: 1.2 },
  headScale: { def: 1, min: 0.3, max: 2.6 },
}

// Procedural animation (avatar/animator.js), ported from Clean Leaves for Loot.
// Rotations are radians in CHARACTER space: +X swings a limb backward, +Y yaws, +Z rolls.
export const ANIM = {
  airborneDelay: 0.07, // s off the ground before the air pose (ignores a step down a ledge)
  // Walk -> run is one cycle at two depths; phase advances with distance travelled.
  locomotion: {
    minFrequency: 0.7,
    maxFrequency: 3.6,
    strideDistance: 3.8, // m per cycle
    idleSpeed: 0.6,
    walkSpeed: 2.5,
    runSpeed: 8,
    sprintSpeed: 13,
    hipSwing: { walk: deg(22), run: deg(42), sprint: deg(56) },
    kneeBend: { walk: deg(30), run: deg(58), sprint: deg(72) },
    armSwing: { walk: deg(18), run: deg(36), sprint: deg(52) },
    elbowBend: { walk: deg(14), run: deg(44), sprint: deg(70) },
    torsoTwist: { walk: deg(4), run: deg(7), sprint: deg(9) },
    torsoLean: { walk: deg(3), run: deg(10), sprint: deg(18) },
    headCounterTwist: { walk: deg(2), run: deg(4), sprint: deg(5) },
    torsoRoll: { walk: deg(2), run: deg(3), sprint: deg(3) },
    bob: { walk: 0.03, run: 0.07, sprint: 0.09 }, // m, on the avatar root
    bankAngle: deg(9),
    bankRate: 8,
  },
  idle: {
    breathFrequency: 0.35,
    breathAmount: deg(1.8),
    breathBob: 0.007,
    basePose: {
      ArmL1: { x: deg(-4), z: deg(8) },
      ArmL2: { x: deg(12) },
      ArmR1: { x: deg(-4), z: deg(-8) },
      ArmR2: { x: deg(12) },
      LegL1: { x: deg(-4) },
      LegR1: { x: deg(4) },
    },
  },
  airborne: {
    rise: {
      LegL1: { x: deg(-38) }, LegR1: { x: deg(8) }, LegL2: { x: deg(62) }, LegR2: { x: deg(40) },
      ArmL1: { x: deg(-40), z: deg(34) }, ArmR1: { x: deg(-30), z: deg(-34) },
      ArmL2: { x: deg(30) }, ArmR2: { x: deg(30) }, Spine1: { x: deg(6) },
    },
    fall: {
      LegL1: { x: deg(-14) }, LegR1: { x: deg(10) }, LegL2: { x: deg(22) }, LegR2: { x: deg(18) },
      ArmL1: { x: deg(-70), z: deg(40) }, ArmR1: { x: deg(-60), z: deg(-40) },
      ArmL2: { x: deg(20) }, ArmR2: { x: deg(20) }, Spine1: { x: deg(-4) },
    },
    velocityReference: 8, // m/s vertical speed that reads as fully rising / falling
  },
  landing: {
    duration: 0.16,
    pose: {
      LegL1: { x: deg(-34) }, LegR1: { x: deg(-34) }, LegL2: { x: deg(58) }, LegR2: { x: deg(58) },
      ArmL1: { x: deg(-18), z: deg(20) }, ArmR1: { x: deg(-18), z: deg(-20) }, Spine1: { x: deg(14) },
    },
    bobY: -0.2,
  },
  transitions: { toLocomotion: 0.14, toAirborne: 0.12, toLanding: 0.06 }, // s to blend a pose change
}
export const clamp = (n, min, max) => (n < min ? min : n > max ? max : n)

// --- Ragdolls ----------------------------------------------------------------------------------------
export const RAGDOLL = { life: 7, fade: 0.8, maxCorpses: 18, settleSpeed: 0.12, maxSpeed: 15, maxSpin: 16 }

// --- Graphics presets ----------------------------------------------------------------------------------
export const QUALITY = {
  low: { dpr: 1, shadows: 0, particles: 0.4, ragdolls: COARSE_POINTER ? 3 : 4, notes: 5, fx: 0.6 },
  medium: { dpr: 1.35, shadows: 1024, particles: 0.7, ragdolls: COARSE_POINTER ? 4 : 6, notes: 6, fx: 0.85 },
  high: { dpr: 2, shadows: 2048, particles: 1, ragdolls: COARSE_POINTER ? 4 : 8, notes: 8, fx: 1 },
}
export const MOBILE_DPR = 1.5

// --- Settings -------------------------------------------------------------------------------------------
export const DEFAULT_SETTINGS = { music: 0.6, sfx: 0.85, quality: 'auto', sensitivity: 1, reducedShake: false }
// Bloxity portal settings this game listens to.
export const SETTINGS = {
  graphics_quality: { def: COARSE_POINTER ? 'Medium' : 'High', type: 'enum', values: ['Low', 'Medium', 'High', 'Ultra'] },
  camera_sensitivity: { def: '1', type: 'number', min: 0.1, max: 5 },
  show_fps: { def: 'false', type: 'bool' },
  fullscreen: { def: 'false', type: 'bool' },
  master_volume: { def: '80', type: 'number', min: 0, max: 100 },
  music_volume: { def: '80', type: 'number', min: 0, max: 100 },
  background_transparency: { def: '0.9', type: 'number', min: 0.2, max: 1 },
}
// Rewarded video item (the server declares it and checks each video: keep in step).
export const VIDEO_ITEM = { id: 'cash-stash', videos: 3, cash: 500 }
export function coerceSetting(key, raw) {
  const spec = SETTINGS[key]
  if (!spec) return raw
  const value = raw === '' || raw == null ? spec.def : raw
  if (spec.type === 'bool') return value === 'true' || value === true
  if (spec.type === 'enum') return spec.values.includes(value) ? value : spec.def
  const n = Number(value)
  return Math.min(spec.max, Math.max(spec.min, Number.isFinite(n) ? n : Number(spec.def)))
}
