import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createPostgresDatabase, getSql, runSql } from './helpers/postgres.mjs'

const backendDirectory = fileURLToPath(new URL('..', import.meta.url))
const migrationScript = path.join(backendDirectory, 'scripts', 'migrate-sqlite-to-postgres.cjs')

const runMigration = (env) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [migrationScript], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
  child.once('error', reject)
  child.once('close', (code) => resolve({ code, stdout, stderr }))
})

test('importa SQLite con respaldo, preserva IDs y rechaza destinos no vacíos', { timeout: 30000 }, async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pokemon-manzana-migration-'))
  const sourcePath = path.join(directory, 'source.sqlite')
  const backupPath = path.join(directory, 'source.backup.sqlite')
  const source = new DatabaseSync(sourcePath)
  const tables = [
    'users',
    'profiles',
    'inventory_items',
    'inventory_pokemon',
    'pokemon_rosters',
    'chat_messages',
    'guild_memberships',
    'guild_messages',
    'announcements',
    'shop_catalog',
    'roulette_prizes',
    'user_sanctions',
    'account_deletion_requests',
    'battle_requests',
    'battle_messages',
    'training_bot_teams',
    'training_battles',
  ]

  source.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, password_hash TEXT NOT NULL,
      age INTEGER, guild TEXT NOT NULL, starter TEXT NOT NULL, role_level INTEGER NOT NULL DEFAULT 4,
      terms_version TEXT NOT NULL DEFAULT '', terms_accepted_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE profiles (
      user_id INTEGER PRIMARY KEY, bayas INTEGER NOT NULL DEFAULT 100, bronze_coins INTEGER NOT NULL DEFAULT 0,
      silver_coins INTEGER NOT NULL DEFAULT 0, gold_coins INTEGER NOT NULL DEFAULT 0,
      diamond_coins INTEGER NOT NULL DEFAULT 0, battle_wins INTEGER NOT NULL DEFAULT 0,
      battle_losses INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE inventory_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
      item_name TEXT NOT NULL, quantity INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE inventory_pokemon (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
      pokemon_name TEXT NOT NULL, level INTEGER NOT NULL DEFAULT 5, shiny INTEGER NOT NULL DEFAULT 0
    );
  `)
  for (const table of tables.filter((name) => !['users', 'profiles', 'inventory_items', 'inventory_pokemon'].includes(name))) {
    source.exec(`CREATE TABLE "${table}" (id INTEGER)`)
  }
  source.prepare('INSERT INTO users (id, username, password_hash, age, guild, starter) VALUES (?, ?, ?, ?, ?, ?)').run(17, 'MigratedTrainer', 'hash', 22, 'Garchomp', 'Garchomp')
  source.prepare('INSERT INTO profiles (user_id, bayas, bronze_coins) VALUES (?, ?, ?)').run(17, 540, 4)
  source.prepare('INSERT INTO inventory_items (id, user_id, item_name, quantity) VALUES (?, ?, ?, ?)').run(23, 17, 'Baya Ziu', 3)
  source.prepare('INSERT INTO inventory_pokemon (id, user_id, pokemon_name, level) VALUES (?, ?, ?, ?)').run(31, 17, 'Garchomp', 42)
  source.close()

  const database = await createPostgresDatabase()
  context.after(async () => {
    await database.close()
    fs.rmSync(directory, { recursive: true, force: true })
  })

  const migrationEnv = {
    ...process.env,
    DATABASE_URL: database.databaseUrl,
    SQLITE_SOURCE: sourcePath,
    SQLITE_BACKUP: backupPath,
    CONFIRM_POSTGRES_IMPORT: 'YES',
  }
  const firstResult = await runMigration(migrationEnv)
  assert.equal(firstResult.code, 0, firstResult.stderr)
  assert.match(firstResult.stdout, /Importación PostgreSQL completada/)
  assert.equal(fs.statSync(backupPath).mode & 0o777, 0o600)

  const importedUser = await getSql(database.pool, 'SELECT id, username FROM users WHERE id = ?', [17])
  assert.deepEqual(importedUser, { id: 17, username: 'MigratedTrainer' })
  assert.deepEqual(await getSql(database.pool, 'SELECT user_id, bayas FROM profiles WHERE user_id = ?', [17]), { user_id: 17, bayas: 540 })
  assert.deepEqual(await getSql(database.pool, 'SELECT user_id, item_name, quantity FROM inventory_items WHERE id = ?', [23]), {
    user_id: 17,
    item_name: 'Baya Ziu',
    quantity: 3,
  })
  assert.deepEqual(await getSql(database.pool, 'SELECT user_id, pokemon_name, level FROM inventory_pokemon WHERE id = ?', [31]), {
    user_id: 17,
    pokemon_name: 'Garchomp',
    level: 42,
  })
  const nextUser = await runSql(database.pool, `INSERT INTO users (username, password_hash, guild, starter)
    VALUES (?, ?, ?, ?) RETURNING id`, ['NextTrainer', 'hash', 'Garchomp', 'Garchomp'])
  assert.equal(nextUser.id, 18)

  const backup = new DatabaseSync(backupPath, { readOnly: true })
  assert.equal(backup.prepare('SELECT COUNT(*) AS count FROM users').get().count, 1)
  backup.close()

  const secondBackupPath = path.join(directory, 'must-not-exist.sqlite')
  const secondResult = await runMigration({ ...migrationEnv, SQLITE_BACKUP: secondBackupPath })
  assert.notEqual(secondResult.code, 0)
  assert.match(secondResult.stderr, /requiere un destino vacío/)
  assert.equal(fs.existsSync(secondBackupPath), false)
})
