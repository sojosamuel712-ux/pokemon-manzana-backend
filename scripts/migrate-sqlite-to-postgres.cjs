const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');

process.env.NODE_ENV = 'production';

const { all, closeDatabase, get, query, run, withTransaction } = require('../db/postgres.cjs');
const { initializeSchema } = require('../db/initialize.cjs');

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
];
const serialTables = [
  'users',
  'inventory_items',
  'inventory_pokemon',
  'chat_messages',
  'guild_messages',
  'announcements',
  'shop_catalog',
  'roulette_prizes',
  'user_sanctions',
  'account_deletion_requests',
  'battle_requests',
  'battle_messages',
  'training_battles',
];
const quoteIdentifier = (identifier) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(identifier)) {
    throw new Error(`Identificador SQL no válido en el archivo SQLite: ${identifier}`);
  }
  return `"${identifier}"`;
};

const createBackupPath = (sourcePath) => {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  return process.env.SQLITE_BACKUP
    ? path.resolve(process.env.SQLITE_BACKUP)
    : `${sourcePath}.backup-${timestamp}`;
};

const migrate = async () => {
  if (process.env.CONFIRM_POSTGRES_IMPORT !== 'YES') {
    throw new Error('Confirma la importación estableciendo CONFIRM_POSTGRES_IMPORT=YES.');
  }
  if (!process.env.DATABASE_URL) {
    throw new Error('Define DATABASE_URL para la base PostgreSQL de destino.');
  }

  const sourcePath = path.resolve(process.env.SQLITE_SOURCE || path.join(__dirname, '..', 'db', 'manzana.sqlite'));
  if (!fs.existsSync(sourcePath)) throw new Error(`No se encontró la base SQLite de origen: ${sourcePath}`);
  const backupPath = createBackupPath(sourcePath);
  if (sourcePath === backupPath || fs.existsSync(backupPath)) {
    throw new Error(`La ruta del respaldo ya existe o coincide con el origen: ${backupPath}`);
  }

  let sourceDatabase;
  let backupDatabase;
  try {
    sourceDatabase = new DatabaseSync(sourcePath, { readOnly: true });
    const sourceTables = new Set(sourceDatabase.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(({ name }) => name));
    const missingTables = tables.filter((table) => !sourceTables.has(table));
    if (missingTables.length) {
      throw new Error(`La base SQLite no contiene las tablas esperadas: ${missingTables.join(', ')}`);
    }

    await initializeSchema();
    for (const table of tables) {
      const { count } = await get(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`);
      if (count !== 0) {
        throw new Error(`La tabla PostgreSQL ${table} ya contiene datos. La importación requiere un destino vacío.`);
      }
    }

    await backup(sourceDatabase, backupPath);
    fs.chmodSync(backupPath, 0o600);
    sourceDatabase.close();
    sourceDatabase = null;
    backupDatabase = new DatabaseSync(backupPath, { readOnly: true });

    const importedCounts = {};
    await withTransaction(async () => {
      for (const table of tables) {
        const sourceColumns = backupDatabase.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all().map(({ name }) => name);
        const rows = backupDatabase.prepare(`SELECT * FROM ${quoteIdentifier(table)}`).all();
        const targetColumns = await all(
          `SELECT column_name, is_nullable, column_default
           FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = ?
           ORDER BY ordinal_position`,
          [table],
        );
        const targetColumnNames = new Set(targetColumns.map(({ column_name: name }) => name));
        const extraColumns = sourceColumns.filter((column) => !targetColumnNames.has(column));
        const missingRequiredColumns = targetColumns
          .filter(({ column_name: name, is_nullable: nullable, column_default: defaultValue }) => (
            !sourceColumns.includes(name) && nullable === 'NO' && defaultValue === null
          ))
          .map(({ column_name: name }) => name);

        if (rows.length && missingRequiredColumns.length) {
          throw new Error(`No se pueden importar ${table}; faltan columnas obligatorias en SQLite: ${missingRequiredColumns.join(', ')}`);
        }
        if (rows.some((row) => extraColumns.some((column) => row[column] !== null && row[column] !== undefined))) {
          throw new Error(`La tabla SQLite ${table} contiene columnas con datos que no existen en el esquema PostgreSQL: ${extraColumns.join(', ')}`);
        }

        const columns = sourceColumns.filter((column) => targetColumnNames.has(column));
        if (rows.length && !columns.length) {
          throw new Error(`No hay columnas compatibles para importar la tabla ${table}.`);
        }
        const quotedTable = quoteIdentifier(table);
        const quotedColumns = columns.map(quoteIdentifier).join(', ');
        const placeholders = columns.map(() => '?').join(', ');
        for (const row of rows) {
          await run(
            `INSERT INTO ${quotedTable} (${quotedColumns}) VALUES (${placeholders})`,
            columns.map((column) => row[column]),
          );
        }
        importedCounts[table] = rows.length;
      }

      for (const table of serialTables) {
        const quotedTable = quoteIdentifier(table);
        await query(
          `SELECT setval(
             pg_get_serial_sequence(?, 'id'),
             COALESCE(MAX(id), 1),
             COUNT(*) > 0
           ) FROM ${quotedTable}`,
          [table],
        );
      }
    });

    process.stdout.write(`Respaldo SQLite creado en: ${backupPath}\n`);
    process.stdout.write(`Importación PostgreSQL completada: ${JSON.stringify(importedCounts)}\n`);
  } finally {
    backupDatabase?.close();
    sourceDatabase?.close();
    await closeDatabase();
  }
};

migrate().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
