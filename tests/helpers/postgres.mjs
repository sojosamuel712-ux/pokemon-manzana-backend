import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import pg from 'pg'

pg.types.setTypeParser(20, (value) => Number(value))

export async function createPostgresDatabase() {
  const database = new PGlite()
  const server = new PGLiteSocketServer({ db: database, host: '127.0.0.1', port: 0, maxConnections: 20 })
  await server.start()
  const databaseUrl = `postgres://postgres:postgres@${server.getServerConn()}/postgres`
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 })
  await pool.query('SELECT 1')

  return {
    databaseUrl,
    pool,
    async close() {
      await pool.end()
      await server.stop()
      await database.close()
    },
  }
}

const convertPlaceholders = (sql) => {
  let parameterIndex = 0
  return sql.replace(/\?/g, () => `$${++parameterIndex}`)
}

export async function runSql(pool, sql, params = []) {
  const result = await pool.query(convertPlaceholders(sql), params)
  return { id: result.rows[0]?.id ?? null, changes: result.rowCount ?? 0 }
}

export async function getSql(pool, sql, params = []) {
  const result = await pool.query(convertPlaceholders(sql), params)
  return result.rows[0]
}

export async function allSql(pool, sql, params = []) {
  const result = await pool.query(convertPlaceholders(sql), params)
  return result.rows
}
