const mineflayer = require('mineflayer');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const mcDataLoader = require('minecraft-data');
const { Vec3 } = require('vec3');

const HOST = process.env.MC_HOST || 'The_Deadly_Duo.aternos.me';
const PORT = parseInt(process.env.MC_PORT || '47349', 10);
const USERNAME = process.env.MC_USER || 'AIBot';
const VERSION = process.env.MC_VERSION || '1.21.4';

console.log(`Connecting to ${HOST}:${PORT} as ${USERNAME} (v${VERSION})...`);

const bot = mineflayer.createBot({
  host: HOST,
  port: PORT,
  username: USERNAME,
  auth: 'offline',
  version: VERSION,
});

bot.loadPlugin(pathfinder);

let mcData = null;
let defaultMove = null;
const badPositions = new Set();

function posKey(p) {
  return `${p.x},${p.y},${p.z}`;
}

function log(msg) {
  console.log(`[AUTO] ${msg}`);
  try {
    bot.chat(msg.slice(0, 200));
  } catch (_) {}
}

function countItem(name) {
  return bot.inventory.items()
    .filter((i) => i.name === name)
    .reduce((sum, i) => sum + i.count, 0);
}

function countAnyItem(predicate) {
  return bot.inventory.items()
    .filter((i) => predicate(i.name))
    .reduce((sum, i) => sum + i.count, 0);
}

function findItem(name) {
  return bot.inventory.items().find((i) => i.name === name);
}

function hasPickaxeTier(tier) {
  const ranks = { wooden: 1, stone: 2, iron: 3, diamond: 4 };
  const needed = ranks[tier] || 1;
  return bot.inventory.items().some((i) => {
    if (!i.name.endsWith('_pickaxe')) return false;
    const t = i.name.replace('_pickaxe', '');
    return (ranks[t] || 0) >= needed;
  });
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function equipBestPickaxe() {
  const order = ['diamond_pickaxe', 'iron_pickaxe', 'stone_pickaxe', 'wooden_pickaxe'];
  for (const name of order) {
    const item = findItem(name);
    if (item) {
      await bot.equip(item, 'hand');
      return name;
    }
  }
  return null;
}

async function mineBlocks(matcher, targetCount, label, maxDist = 48, requirePickaxe = null) {
  let mined = 0;
  let attempts = 0;
  const maxAttempts = Math.max(targetCount * 8, 20);

  while (mined < targetCount && attempts < maxAttempts) {
    attempts++;
    const block = bot.findBlock({
      matching: (b) => b && b.position && matcher(b) && !badPositions.has(posKey(b.position)),
      maxDistance: maxDist,
    });

    if (!block) {
      const pos = bot.entity.position;
      const dx = (Math.random() - 0.5) * 16;
      const dz = (Math.random() - 0.5) * 16;
      try {
        await bot.pathfinder.goto(new goals.GoalNear(pos.x + dx, pos.y, pos.z + dz, 3));
      } catch (_) {}
      await sleep(300);
      continue;
    }

    const p = block.position;
    try {
      await bot.pathfinder.goto(new goals.GoalNear(p.x, p.y, p.z, 2));
      const target = bot.blockAt(p);
      if (target && matcher(target) && bot.canDigBlock(target)) {
        if (requirePickaxe) {
          const equipped = await equipBestPickaxe();
          if (!equipped) {
            log(`ERROR: Tried to mine ${label} without a pickaxe! Stopping.`);
            return mined;
          }
        }
        await bot.dig(target);
        mined++;
        await sleep(300);
      }
    } catch (err) {
      console.log(`[MINE ${label}] skipping ${posKey(p)}: ${err.message}`);
      badPositions.add(posKey(p));
      await sleep(200);
    }
  }
  return mined;
}

async function placeBlockNear(itemName) {
  const item = findItem(itemName);
  if (!item) return null;

  await bot.equip(item, 'hand');
  const pos = bot.entity.position.floored();

  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      if (dx === 0 && dz === 0) continue;
      for (let dy = -1; dy <= 1; dy++) {
        const spot = pos.offset(dx, dy, dz);
        const ground = spot.offset(0, -1, 0);
        const spotBlock = bot.blockAt(spot);
        const groundBlock = bot.blockAt(ground);
        if (!spotBlock || !groundBlock) continue;
        if (groundBlock.boundingBox !== 'block') continue;
        if (spotBlock.name !== 'air' && spotBlock.name !== 'short_grass' && spotBlock.name !== 'tall_grass') continue;
        try {
          await bot.lookAt(ground.offset(0.5, 1, 0.5), true);
          await bot.placeBlock(groundBlock, new Vec3(0, 1, 0));
          await sleep(300);
          const placed = bot.blockAt(spot);
          if (placed && placed.name === itemName) return placed;
        } catch (err) {
          console.log(`[PLACE ${itemName}] failed at ${posKey(spot)}: ${err.message}`);
        }
      }
    }
  }
  return null;
}

async function craftPlanksAndSticks() {
  const logItems = bot.inventory.items().filter((i) => i.name.endsWith('_log'));
  for (const logItem of logItems) {
    const plankName = logItem.name.replace('_log', '_planks');
    const plankInfo = mcData.itemsByName[plankName];
    if (!plankInfo) continue;
    const recipes = bot.recipesFor(plankInfo.id, null, 1, null);
    if (recipes.length > 0) {
      try {
        await bot.craft(recipes[0], logItem.count, null);
        log(`Crafted ${plankName}`);
      } catch (e) {
        console.log('Planks craft error:', e.message);
      }
    }
  }
  const stickId = mcData.itemsByName.stick.id;
  if (countItem('stick') < 8) {
    const stickRecipes = bot.recipesFor(stickId, null, 1, null);
    if (stickRecipes.length > 0) {
      try {
        await bot.craft(stickRecipes[0], 2, null);
        log('Crafted sticks');
      } catch (e) {
        console.log('Sticks craft error:', e.message);
      }
    }
  }
}

async function ensureCraftingTable() {
  let table = bot.findBlock({
    matching: (b) => b && b.name === 'crafting_table',
    maxDistance: 10,
  });
  if (table) return table;

  if (countItem('crafting_table') === 0) {
    const tableId = mcData.itemsByName.crafting_table.id;
    const recipes = bot.recipesFor(tableId, null, 1, null);
    if (recipes.length > 0) {
      try {
        await bot.craft(recipes[0], 1, null);
        log('Crafted crafting_table');
      } catch (e) {
        console.log('Table craft error:', e.message);
      }
    }
  }

  table = await placeBlockNear('crafting_table');
  if (table) log('Placed crafting_table');
  return table;
}

async function craftItem(itemName, amount = 1, craftingTable = null) {
  const item = mcData.itemsByName[itemName];
  if (!item) return false;
  const recipes = bot.recipesFor(item.id, null, 1, craftingTable);
  if (!recipes.length) {
    console.log(`[CRAFT ${itemName}] no recipe available`);
    return false;
  }
  try {
    await bot.craft(recipes[0], amount, craftingTable);
    log(`Crafted ${amount}x ${itemName}`);
    return true;
  } catch (err) {
    console.log(`[CRAFT ${itemName}] failed: ${err.message}`);
    return false;
  }
}

async function runFullIronRoutine() {
  log('Starting verified iron-armor routine!');

  // Step 1: Wood -> planks & sticks
  while (countAnyItem((n) => n.endsWith('_planks')) < 8 && countAnyItem((n) => n.endsWith('_log')) < 4) {
    log('Step 1/6: Chopping logs...');
    const got = await mineBlocks((b) => b && b.name.endsWith('_log'), 4, 'logs', 64, null);
    if (got === 0) {
      log('Could not find logs nearby.');
      await sleep(2000);
    }
    await craftPlanksAndSticks();
  }
  await craftPlanksAndSticks();

  // Step 2: Crafting table + wooden pickaxe (REQUIRED before mining stone)
  while (!hasPickaxeTier('wooden')) {
    log('Step 2/6: Crafting table & wooden pickaxe...');
    const table = await ensureCraftingTable();
    if (!table) {
      log('Could not place crafting_table, need more planks...');
      await mineBlocks((b) => b && b.name.endsWith('_log'), 2, 'logs', 64, null);
      await craftPlanksAndSticks();
      continue;
    }
    await bot.pathfinder.goto(new goals.GoalNear(table.position.x, table.position.y, table.position.z, 2)).catch(() => {});
    const ok = await craftItem('wooden_pickaxe', 1, table);
    if (!ok) {
      await craftPlanksAndSticks();
      await sleep(500);
    }
  }
  await equipBestPickaxe();
  log('Verified: holding wooden pickaxe!');

  // Step 3: Mine cobblestone with wooden pickaxe
  while (countItem('cobblestone') < 11) {
    const need = 11 - countItem('cobblestone');
    log(`Step 3/6: Mining ${need} cobblestone with wooden pickaxe...`);
    await mineBlocks((b) => b && (b.name === 'stone' || b.name === 'cobblestone'), need, 'stone', 32, 'wooden');
  }

  // Step 4: Craft stone pickaxe & furnace (REQUIRED before mining iron)
  while (!hasPickaxeTier('stone')) {
    log('Step 4/6: Crafting stone pickaxe...');
    const table = await ensureCraftingTable();
    if (table) {
      await bot.pathfinder.goto(new goals.GoalNear(table.position.x, table.position.y, table.position.z, 2)).catch(() => {});
      await craftItem('stone_pickaxe', 1, table);
    }
    await sleep(500);
  }
  await equipBestPickaxe();
  log('Verified: holding stone pickaxe!');

  if (!findItem('furnace') && !bot.findBlock({ matching: (b) => b && b.name === 'furnace', maxDistance: 12 })) {
    const table = await ensureCraftingTable();
    if (table) {
      await bot.pathfinder.goto(new goals.GoalNear(table.position.x, table.position.y, table.position.z, 2)).catch(() => {});
      await craftItem('furnace', 1, table);
    }
  }

  // Step 5: Mine iron ore with stone pickaxe
  const rawNeeded = Math.max(0, 24 - countItem('raw_iron') - countItem('iron_ingot'));
  if (rawNeeded > 0) {
    log(`Step 5/6: Mining ${rawNeeded} iron ore with stone pickaxe...`);
    await mineBlocks(
      (b) => b && (b.name === 'iron_ore' || b.name === 'deepslate_iron_ore'),
      rawNeeded,
      'iron_ore',
      64,
      'stone'
    );
  }

  // Step 6: Smelt & craft iron armor
  log(`Step 6/6: Done mining! Raw iron: ${countItem('raw_iron')}, ingots: ${countItem('iron_ingot')}`);
  if (countItem('raw_iron') > 0) {
    let furnaceBlock = bot.findBlock({ matching: (b) => b && b.name === 'furnace', maxDistance: 12 });
    if (!furnaceBlock) furnaceBlock = await placeBlockNear('furnace');
    if (furnaceBlock) {
      await bot.pathfinder.goto(new goals.GoalNear(furnaceBlock.position.x, furnaceBlock.position.y, furnaceBlock.position.z, 2)).catch(() => {});
      const furnace = await bot.openFurnace(furnaceBlock);
      const rawIron = findItem('raw_iron');
      const fuel = findItem('coal') || bot.inventory.items().find((i) => i.name.endsWith('_planks'));
      if (fuel) await furnace.putFuel(fuel.type, null, Math.min(fuel.count, 8));
      if (rawIron) await furnace.putInput(rawIron.type, null, rawIron.count);

      while (furnace.inputItem()) {
        await sleep(3000);
        if (furnace.outputItem()) await furnace.takeOutput();
      }
      if (furnace.outputItem()) await furnace.takeOutput();
      furnace.close();
    }
  }

  const tableFinal = await ensureCraftingTable();
  if (tableFinal) {
    await bot.pathfinder.goto(new goals.GoalNear(tableFinal.position.x, tableFinal.position.y, tableFinal.position.z, 2)).catch(() => {});
  }
  const armorPieces = [
    ['iron_chestplate', 'torso'],
    ['iron_leggings', 'legs'],
    ['iron_helmet', 'head'],
    ['iron_boots', 'feet'],
  ];
  for (const [piece, slot] of armorPieces) {
    if (!findItem(piece)) await craftItem(piece, 1, tableFinal);
    const item = findItem(piece);
    if (item) await bot.equip(item, slot).catch(() => {});
  }
  log('Iron armor pass complete!');
}

bot.once('spawn', () => {
  mcData = mcDataLoader(bot.version);
  defaultMove = new Movements(bot);
  bot.pathfinder.setMovements(defaultMove);
  console.log(`Spawned! Position: ${bot.entity.position.toString()}`);
  runFullIronRoutine().catch((err) => {
    console.error('[AUTO ERROR]', err);
  });
});

bot.on('chat', (username, message) => {
  if (username === bot.username) return;
  console.log(`[CHAT] <${username}> ${message}`);
});

bot.on('kicked', (reason) => console.log('Kicked:', reason));
bot.on('error', (err) => console.error('Error:', err));
bot.on('end', (reason) => console.log('Disconnected:', reason));
