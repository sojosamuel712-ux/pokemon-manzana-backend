const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcrypt');
const { all, get, query, run } = require('./postgres.cjs');

const isProduction = process.env.NODE_ENV === 'production';
const schemaPath = path.join(__dirname, 'schema.sql');

const initializeSchema = async () => {
  const schema = fs.readFileSync(schemaPath, 'utf8');
  for (const statement of schema.split(/;\s*(?:\r?\n|$)/).filter((entry) => entry.trim())) {
    await query(statement);
  }

  const migrations = [
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS role_level INTEGER NOT NULL DEFAULT 4",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_version TEXT NOT NULL DEFAULT ''",
    'ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_accepted_at TEXT',
    'ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS guild_name TEXT',
    'ALTER TABLE announcements ADD COLUMN IF NOT EXISTS image_data TEXT',
    'ALTER TABLE inventory_pokemon ADD COLUMN IF NOT EXISTS shiny INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE shop_catalog ADD COLUMN IF NOT EXISTS quantity INTEGER NOT NULL DEFAULT 1',
    'ALTER TABLE shop_catalog ADD COLUMN IF NOT EXISTS shiny INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE profiles ADD COLUMN IF NOT EXISTS diamond_coins INTEGER NOT NULL DEFAULT 0',
    "ALTER TABLE roulette_prizes ADD COLUMN IF NOT EXISTS wheel_type TEXT NOT NULL DEFAULT 'prize'",
    "ALTER TABLE roulette_prizes ADD COLUMN IF NOT EXISTS coin_type TEXT NOT NULL DEFAULT 'bronze'",
    'ALTER TABLE roulette_prizes ADD COLUMN IF NOT EXISTS probability REAL NOT NULL DEFAULT 1',
  ];
  for (const migration of migrations) await query(migration);
};

const initializeDatabase = async () => {
  await initializeSchema();
  await run("DELETE FROM roulette_prizes WHERE prize_type NOT IN ('item', 'pokemon')");

  const userCount = await get('SELECT COUNT(*) AS count FROM users');
  if (isProduction) {
    const demoUser = await get('SELECT password_hash FROM users WHERE LOWER(username) = LOWER(?)', ['AshManzana']);
    if (demoUser && await bcrypt.compare('123456', demoUser.password_hash)) {
      throw new Error('La base de producción conserva la contraseña conocida de la cuenta demo AshManzana. Elimina o restablece esa cuenta antes de desplegar.');
    }
  }
  if (!isProduction && userCount.count === 0) {
    const passwordHash = await bcrypt.hash('123456', 10);
    const result = await run(
      'INSERT INTO users (username, password_hash, age, guild, starter, role_level) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
      ['AshManzana', passwordHash, 18, 'Garchomp', 'Garchomp', 0],
    );
    await run('INSERT INTO profiles (user_id, bayas, bronze_coins, silver_coins, battle_wins, battle_losses) VALUES (?, ?, ?, ?, ?, ?)', [result.id, 640, 5, 1, 18, 6]);
    await run('INSERT INTO inventory_items (user_id, item_name, quantity) VALUES (?, ?, ?)', [result.id, 'Baya Ziu', 1]);
    await run('INSERT INTO inventory_items (user_id, item_name, quantity) VALUES (?, ?, ?)', [result.id, 'Poción minorista', 1]);
    await run('INSERT INTO inventory_pokemon (user_id, pokemon_name, level) VALUES (?, ?, ?)', [result.id, 'Garchomp', 5]);
    await run('INSERT INTO inventory_pokemon (user_id, pokemon_name, level) VALUES (?, ?, ?)', [result.id, 'Dragonite', 5]);
  }

  const usersForGuilds = await all('SELECT id, guild FROM users ORDER BY id ASC');
  for (const member of usersForGuilds) {
    const membership = await get('SELECT user_id FROM guild_memberships WHERE user_id = ?', [member.id]);
    if (membership) continue;
    await run('INSERT INTO guild_memberships (user_id, guild_name, role) VALUES (?, ?, ?)', [member.id, member.guild, 'member']);
  }

  await run(`UPDATE guild_memberships
    SET role = CASE (SELECT role_level FROM users WHERE id = guild_memberships.user_id)
      WHEN 2 THEN 'leader'
      WHEN 3 THEN 'elite'
      ELSE 'member'
    END`);

  const guildsWithMembers = await all('SELECT DISTINCT guild_name FROM guild_memberships');
  for (const { guild_name: guildName } of guildsWithMembers) {
    const messageCount = await get('SELECT COUNT(*) AS count FROM guild_messages WHERE guild_name = ?', [guildName]);
    if (messageCount.count === 0) {
      await run('INSERT INTO guild_messages (guild_name, username, message) VALUES (?, ?, ?)', [guildName, `Guía de ${guildName}`, `Bienvenidos al gremio ${guildName}. Preséntate y comparte tus aventuras con la comunidad.`]);
    }
  }

  const announcementCount = await get('SELECT COUNT(*) AS count FROM announcements');
  if (announcementCount.count === 0) {
    const announcements = [
      'Liga de verano abierta: gana bayas extra si participas esta semana.',
      'Tienda semanal renovada con Pokémon de temporada y objetos exclusivos.',
      'La comunidad recomienda revisar los acuerdos de privacidad antes del registro.',
    ];
    for (const message of announcements) await run('INSERT INTO announcements (message) VALUES (?)', [message]);
  }

  const shopCatalogCount = await get('SELECT COUNT(*) AS count FROM shop_catalog');
  if (shopCatalogCount.count === 0) {
    const entries = [
      ['item', 'Baya Ziu', 35, 'Recupera energía y mejora la resistencia en combate.', 'Común', 10],
      ['item', 'Poción minorista', 80, 'Repara pequeños daños antes del enfrentamiento.', 'Rara', 10],
      ['item', 'Vara de relicario', 120, 'Objeto especial para entrenadores de la comunidad.', 'Épica', 5],
      ['pokemon', 'Dragonite', 240, 'Disponible en la semana comunitaria.', 'Épica', 1],
      ['pokemon', 'Dragapult', 260, 'Disponible en la semana comunitaria.', 'Legendaria', 1],
      ['pokemon', 'Metagross', 220, 'Disponible en la semana comunitaria.', 'Rara', 1],
    ];
    for (const [category, name, price, description, rarity, quantity] of entries) {
      await run('INSERT INTO shop_catalog (category, name, price, description, rarity, quantity) VALUES (?, ?, ?, ?, ?, ?)', [category, name, price, description, rarity, quantity]);
    }
  }

  const defaultRoulettePrizes = {
    bronze: {
      item: [['Baya Ziu', 50], ['Poción minorista', 35], ['Vara de relicario', 15]],
      pokemon: [['Dragonite', 50], ['Dragapult', 30], ['Metagross', 20]],
    },
    silver: {
      item: [['Superpoción', 50], ['Caramelo Raro', 35], ['Master Ball', 15]],
      pokemon: [['Tyranitar', 50], ['Salamence', 30], ['Garchomp', 20]],
    },
    gold: {
      item: [['Cápsula Dorada', 50], ['Parche Habilidad', 35], ['Cristal Z', 15]],
      pokemon: [['Metagross', 50], ['Dragapult', 30], ['Dragonite', 20]],
    },
    diamond: {
      item: [['Master Ball', 50], ['Parche Habilidad', 35], ['Vara de relicario', 15]],
      pokemon: [['Garchomp', 50], ['Dragapult', 30], ['Dragonite', 20]],
    },
  };
  const categoryCount = await get("SELECT COUNT(*) AS count FROM roulette_prizes WHERE wheel_type = 'category'");
  if (!categoryCount.count) {
    await run('INSERT INTO roulette_prizes (wheel_type, coin_type, prize_type, name, amount, rarity, enabled, probability) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', ['category', 'bronze', 'item', 'Objetos', 1, 'Común', 1, 50]);
    await run('INSERT INTO roulette_prizes (wheel_type, coin_type, prize_type, name, amount, rarity, enabled, probability) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', ['category', 'bronze', 'pokemon', 'Pokémon', 1, 'Común', 1, 50]);
  }
  for (const [coinType, categories] of Object.entries(defaultRoulettePrizes)) {
    for (const [prizeType, prizes] of Object.entries(categories)) {
      const group = await get('SELECT COUNT(*) AS count FROM roulette_prizes WHERE wheel_type = ? AND coin_type = ? AND prize_type = ?', ['prize', coinType, prizeType]);
      if (group.count) continue;
      for (const [name, probability] of prizes) {
        await run('INSERT INTO roulette_prizes (wheel_type, coin_type, prize_type, name, amount, rarity, enabled, probability) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', ['prize', coinType, prizeType, name, 1, 'Común', 1, probability]);
      }
    }
  }
};

module.exports = { initializeDatabase, initializeSchema };
