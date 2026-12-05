const { AsyncLocalStorage } = require('node:async_hooks');
const { Pool, types } = require('pg');

const connectionString = process.env.DATABASE_URL;
types.setTypeParser(20, (value) => Number(value));

let pool;
const getPool = () => {
  if (!connectionString) {
    throw new Error('DATABASE_URL es obligatorio y debe apuntar a una base PostgreSQL.');
  }
  if (!pool) {
    const databaseUrl = new URL(connectionString);
    if (!['postgres:', 'postgresql:'].includes(databaseUrl.protocol)) {
      throw new Error('DATABASE_URL debe usar el protocolo postgres:// o postgresql://.');
    }

    const isLoopbackHost = ['localhost', '127.0.0.1', '[::1]'].includes(databaseUrl.hostname);
    if (process.env.NODE_ENV === 'production' && !isLoopbackHost) {
      databaseUrl.searchParams.set('sslmode', 'verify-full');
    }

    pool = new Pool({ connectionString: databaseUrl.toString() });
    pool.on('error', (error) => {
      if (pool.ending) return;
      console.error('Error inesperado en una conexión PostgreSQL inactiva.', error);
    });
  }
  return pool;
};
const transactionContext = new AsyncLocalStorage();
let transactionQueue = Promise.resolve();

const convertPlaceholders = (sql) => {
  let converted = '';
  let index = 0;
  let parameterIndex = 0;
  let quote = null;
  let dollarTag = null;
  let lineComment = false;
  let blockCommentDepth = 0;

  while (index < sql.length) {
    const character = sql[index];
    const nextCharacter = sql[index + 1];

    if (lineComment) {
      converted += character;
      if (character === '\n') lineComment = false;
      index += 1;
      continue;
    }

    if (blockCommentDepth > 0) {
      converted += character;
      if (character === '/' && nextCharacter === '*') {
        converted += nextCharacter;
        blockCommentDepth += 1;
        index += 2;
      } else if (character === '*' && nextCharacter === '/') {
        converted += nextCharacter;
        blockCommentDepth -= 1;
        index += 2;
      } else {
        index += 1;
      }
      continue;
    }

    if (dollarTag) {
      if (sql.startsWith(dollarTag, index)) {
        converted += dollarTag;
        index += dollarTag.length;
        dollarTag = null;
      } else {
        converted += character;
        index += 1;
      }
      continue;
    }

    if (quote) {
      converted += character;
      if (character === quote) {
        if (nextCharacter === quote) {
          converted += nextCharacter;
          index += 2;
          continue;
        }
        quote = null;
      }
      index += 1;
      continue;
    }

    if (character === '-' && nextCharacter === '-') {
      converted += '--';
      lineComment = true;
      index += 2;
    } else if (character === '/' && nextCharacter === '*') {
      converted += '/*';
      blockCommentDepth = 1;
      index += 2;
    } else if (character === '\'' || character === '"') {
      converted += character;
      quote = character;
      index += 1;
    } else if (character === '$') {
      const match = sql.slice(index).match(/^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/);
      if (match) {
        dollarTag = match[0];
        converted += dollarTag;
        index += dollarTag.length;
      } else {
        converted += character;
        index += 1;
      }
    } else if (character === '?') {
      converted += `$${++parameterIndex}`;
      index += 1;
    } else {
      converted += character;
      index += 1;
    }
  }

  return converted;
};

const query = (sql, params = []) => {
  const text = convertPlaceholders(sql);
  const values = params.map((value) => typeof value === 'boolean' ? Number(value) : value);
  const activeClient = transactionContext.getStore();
  if (activeClient) return activeClient.query(text, values);

  const operation = transactionQueue.then(() => getPool().query(text, values));
  transactionQueue = operation.then(() => undefined, () => undefined);
  return operation;
};

const run = async (sql, params = []) => {
  const result = await query(sql, params);
  return {
    id: result.rows[0]?.id ?? null,
    changes: result.rowCount ?? 0,
  };
};

const get = async (sql, params = []) => {
  const result = await query(sql, params);
  return result.rows[0];
};

const all = async (sql, params = []) => {
  const result = await query(sql, params);
  return result.rows;
};

const withTransaction = async (operation) => {
  const activeClient = transactionContext.getStore();
  if (activeClient) return operation();

  const transaction = transactionQueue.then(async () => {
    const client = await getPool().connect();
    let started = false;
    try {
      await client.query('BEGIN');
      started = true;
      const result = await transactionContext.run(client, operation);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      if (started) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], 'La transacción PostgreSQL falló y no pudo revertirse.');
        }
      }
      throw error;
    } finally {
      client.release();
    }
  });
  transactionQueue = transaction.then(() => undefined, () => undefined);
  return transaction;
};

const closeDatabase = () => pool?.end() ?? Promise.resolve();

module.exports = { all, closeDatabase, get, query, run, withTransaction };
