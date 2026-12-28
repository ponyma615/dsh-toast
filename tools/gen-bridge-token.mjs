import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const token = process.argv[2] ?? randomBytes(16).toString('hex')
if (!/^[a-f0-9]{32}$/.test(token)) {
  console.error('token must be 32 lowercase hex characters')
  process.exit(1)
}

const shared = fileURLToPath(new URL('../shared/bridge-constants.js', import.meta.url))
const client = fileURLToPath(new URL('../client.js', import.meta.url))

const sharedText = readFileSync(shared, 'utf8')
  .replace(/export const BRIDGE_TOKEN = '[^']*'/, `export const BRIDGE_TOKEN = '${token}'`)
const clientText = readFileSync(client, 'utf8')
  .replace(/const TOKEN = '[^']*'/, `const TOKEN = '${token}'`)

writeFileSync(shared, sharedText)
writeFileSync(client, clientText)
console.log(`bridge token updated: ${token}`)
