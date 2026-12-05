import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { createPostgresDatabase, getSql, runSql } from './helpers/postgres.mjs'

test('la capa PostgreSQL conserva literales SQL y revierte transacciones fallidas', { timeout: 15000 }, async (context) => {
  const database = await createPostgresDatabase()
  process.env.DATABASE_URL = database.databaseUrl
  const require = createRequire(new URL('../server.cjs', import.meta.url))
  const { closeDatabase, get, query, run, withTransaction } = require('./db/postgres.cjs')
  context.after(async () => {
    await closeDatabase()
    await database.close()
  })

  const literalResult = await get("SELECT $$?$$ AS literal_value, ?::integer AS bound_value -- ?\n", [42])
  assert.deepEqual(literalResult, { literal_value: '?', bound_value: 42 })

  await query('CREATE TABLE transaction_probe (id SERIAL PRIMARY KEY, label TEXT NOT NULL)')
  await assert.rejects(
    withTransaction(async () => {
      await run('INSERT INTO transaction_probe (label) VALUES (?)', ['rolled back'])
      throw new Error('rollback probe')
    }),
    /rollback probe/,
  )
  assert.equal((await getSql(database.pool, 'SELECT COUNT(*) AS count FROM transaction_probe')).count, 0)
  await withTransaction(async () => {
    await run('INSERT INTO transaction_probe (label) VALUES (?)', ['committed'])
  })
  assert.equal((await getSql(database.pool, 'SELECT COUNT(*) AS count FROM transaction_probe')).count, 1)
  assert.equal((await runSql(database.pool, 'UPDATE transaction_probe SET label = ? WHERE label = ?', ['updated', 'committed'])).changes, 1)
})
