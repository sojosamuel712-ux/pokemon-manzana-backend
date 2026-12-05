const bcrypt = require('bcrypt');
const { closeDatabase, get, run, withTransaction } = require('../db/postgres.cjs');
const { initializeSchema } = require('../db/initialize.cjs');

const username = process.argv[2]?.trim();

const readHidden = (prompt) => new Promise((resolve, reject) => {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
    reject(new Error('La contraseña debe introducirse en una terminal interactiva.'));
    return;
  }

  process.stdin.ref();
  let value = '';
  const finish = (error) => {
    process.stdin.removeListener('data', onData);
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stdin.unref();
    process.stdout.write('\n');
    if (error) reject(error);
    else resolve(value);
  };
  const onData = (chunk) => {
    for (const character of chunk) {
      if (character === '\u0003') return finish(new Error('Operación cancelada.'));
      if (character === '\r' || character === '\n') return finish();
      if (character === '\u007f' || character === '\b') {
        value = Array.from(value).slice(0, -1).join('');
      } else if (character >= ' ') {
        value += character;
      }
    }
  };

  process.stdout.write(prompt);
  process.stdin.setEncoding('utf8');
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', onData);
});

const createInitialAdmin = async () => {
  if (!username || !/^[\p{L}\p{N}_-]{3,24}$/u.test(username)) {
    throw new Error('Uso: npm run admin:create -- <usuario-de-3-a-24-caracteres>');
  }
  try {
    await initializeSchema();

    const userCount = await get('SELECT COUNT(*) AS count FROM users');
    if (userCount.count !== 0) {
      throw new Error('El asistente solo crea la primera cuenta en una base sin usuarios. No modifica cuentas existentes.');
    }

    const password = await readHidden('Contraseña nueva (mínimo 12 caracteres): ');
    if (password.length < 12 || password.length > 128) {
      throw new Error('La contraseña debe tener entre 12 y 128 caracteres.');
    }
    const confirmation = await readHidden('Repite la contraseña: ');
    if (password !== confirmation) throw new Error('Las contraseñas no coinciden.');

    const passwordHash = await bcrypt.hash(password, 12);
    await withTransaction(async () => {
      const currentUsers = await get('SELECT COUNT(*) AS count FROM users');
      if (currentUsers.count !== 0) {
        throw new Error('La base ya tiene usuarios. No se creó ninguna cuenta.');
      }
      const account = await run(
        'INSERT INTO users (username, password_hash, age, guild, starter, role_level) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
        [username, passwordHash, 18, 'Garchomp', 'Garchomp', 1],
      );
      await run('INSERT INTO profiles (user_id, bayas, bronze_coins) VALUES (?, ?, ?)', [account.id, 150, 2]);
      await run('INSERT INTO inventory_pokemon (user_id, pokemon_name, level) VALUES (?, ?, ?)', [account.id, 'Garchomp', 5]);
      await run('INSERT INTO guild_memberships (user_id, guild_name, role) VALUES (?, ?, ?)', [account.id, 'Garchomp', 'member']);
    });

    process.stdout.write(`Cuenta de administración inicial creada: ${username}\n`);
  } finally {
    await closeDatabase();
  }
};

createInitialAdmin().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
