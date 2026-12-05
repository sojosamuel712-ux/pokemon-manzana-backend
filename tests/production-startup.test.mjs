import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createPostgresDatabase, getSql } from './helpers/postgres.mjs'

const backendDirectory = fileURLToPath(new URL('../', import.meta.url))
const backendPath = join(backendDirectory, 'server.cjs')

const reservePort = async () => {
  const server = createServer()
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', (error) => error ? reject(error) : resolve()))
  const { port } = server.address()
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  return port
}

test('producción no arranca sin secretos y base PostgreSQL configurados', () => {
  const env = { ...process.env, NODE_ENV: 'production' }
  delete env.JWT_SECRET
  delete env.DATABASE_URL
  const result = spawnSync(process.execPath, [backendPath], { cwd: backendDirectory, env, encoding: 'utf8' })

  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /JWT_SECRET debe tener al menos 32 caracteres/)
})

test('producción informa cuando falta DATABASE_URL', () => {
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    JWT_SECRET: 'production-test-secret-at-least-32-chars',
  }
  delete env.DATABASE_URL
  const result = spawnSync(process.execPath, [backendPath], { cwd: backendDirectory, env, encoding: 'utf8' })

  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /DATABASE_URL es obligatorio/)
})

test('producción sirve API y recursos sin incluir la interfaz ni crear la cuenta demo', { timeout: 30000 }, async (context) => {
  const database = await createPostgresDatabase()
  const port = await reservePort()
  const server = spawn(process.execPath, [backendPath], {
    cwd: backendDirectory,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      JWT_SECRET: 'production-test-secret-at-least-32-chars',
      DATABASE_URL: database.databaseUrl,
      CORS_ORIGIN: '',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let serverError = ''
  server.stderr.setEncoding('utf8')
  server.stderr.on('data', (chunk) => { serverError += chunk })

  context.after(async () => {
    if (server.exitCode === null) {
      server.kill('SIGTERM')
      await new Promise((resolve) => server.once('exit', resolve))
    }
    await database.close()
  })

  const baseUrl = `http://127.0.0.1:${port}`
  let isReady = false
  for (let attempt = 0; attempt < 160; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Backend terminó antes de iniciar: ${serverError}`)
    try {
      const response = await fetch(`${baseUrl}/api/health`)
      if (response.ok) {
        isReady = true
        break
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.ok(isReady, `El backend no inició: ${serverError}`)

  const page = await fetch(baseUrl, { headers: { Accept: 'text/html' } })
  assert.equal(page.status, 404)

  for (const asset of ['/models/sbulbasaur.gif', '/sprites/generation-1/sbulbasaur.png']) {
    const response = await fetch(`${baseUrl}${asset}`)
    assert.equal(response.status, 200, `${asset} debe incluirse en el despliegue`)
  }

  const users = (await getSql(database.pool, 'SELECT COUNT(*) AS count FROM users')).count
  assert.equal(users, 0)
})
