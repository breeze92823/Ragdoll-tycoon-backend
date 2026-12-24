// Copies the game rules from the frontend so the server runs exactly the same simulation.
// Run after changing anything in ../Ragdoll-tycoon/src/sim, config.js or core/math.js.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const from = fileURLToPath(new URL('../../Ragdoll-tycoon/src/', import.meta.url))
const to = fileURLToPath(new URL('../src/game/', import.meta.url))
if (!existsSync(from)) {
  console.log('frontend not found next to this folder: keeping the committed copy')
  process.exit(0)
}
rmSync(to, { recursive: true, force: true })
mkdirSync(`${to}core`, { recursive: true })
mkdirSync(`${to}sim`, { recursive: true })
cpSync(`${from}config.js`, `${to}config.js`)
cpSync(`${from}core/math.js`, `${to}core/math.js`)
for (const f of readdirSync(`${from}sim`)) cpSync(`${from}sim/${f}`, `${to}sim/${f}`)
console.log('game rules synced into src/game')
