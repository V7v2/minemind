const mineflayer = require('mineflayer');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const { Vec3 } = require('vec3');
const { loadState, saveState, autoEat, autoArmor, autoTotem, autoCombat } = require('./skills');

const HOST = process.env.MC_HOST || 'kahawai.aternos.host';
const PORT = parseInt(process.env.MC_PORT || '47349', 10);
const USERNAME = process.env.MC_USER || 'jimmy';
const VERSION = process.env.MC_VERSION || '1.21.4';
const TARGET_X = parseInt(process.env.CASTLE_X || '1000', 10);
const TARGET_Z = parseInt(process.env.CASTLE_Z || '1000', 10);
const WALL_RADIUS = 16; // 33x33 fortress footprint
const WALL_HEIGHT = 7;

console.log(`Connecting ${USERNAME} to ${HOST}:${PORT} (castle target: ${TARGET_X}, ${TARGET_Z})...`);

const bot = mineflayer.createBot({
  host: HOST,
  port: PORT,
  username: USERNAME,
  auth: 'offline',
  version: VERSION,
});
bot.loadPlugin(pathfinder);

const BUILD_BLOCKS = ['stone_bricks', 'cobblestone', 'deepslate', 'stone', 'oak_planks', 'spruce_planks', 'dirt'];

function log(msg) {
  console.log(`[CASTLE] ${msg}`);
  try { bot.chat(msg.slice(0, 200)); } catch (_) {}
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function findBuildBlock() {
  for (const name of BUILD_BLOCKS) {
    const it = bot.inventory.items().find((i) => i.name === name);
    if (it) return it;
  }
  return null;
}

async function placeBlockAt(pos) {
  const existing = bot.blockAt(pos);
  if (existing && existing.name !== 'air' && existing.name !== 'short_grass' && existing.name !== 'tall_grass') {
    return false;
  }
  const item = findBuildBlock();
  if (!item) return false;
  const below = bot.blockAt(pos.offset(0, -1, 0));
  if (!below || below.boundingBox !== 'block') return false;

  try {
    await bot.pathfinder.goto(new goals.GoalNear(pos.x, pos.y, pos.z, 3));
    await bot.equip(item, 'hand');
    await bot.placeBlock(below, new Vec3(0, 1, 0));
    await sleep(90);
    return true;
  } catch (_) {
    return false;
  }
}

async function gatherStone(needed = 64) {
  log(`Gathering building stone (${needed} target)...`);
  let mined = 0;
  while (mined < needed) {
    await autoEat(bot, log);
    await autoArmor(bot, log);
    await autoTotem(bot, log);
    if (await autoCombat(bot, log)) continue;

    const block = bot.findBlock({
      matching: (b) => b && (b.name === 'stone' || b.name === 'cobblestone'),
      maxDistance: 32,
    });
    if (!block) {
      await sleep(1000);
      break;
    }
    try {
      await bot.pathfinder.goto(new goals.GoalNear(block.position.x, block.position.y, block.position.z, 2));
      const target = bot.blockAt(block.position);
      if (target && bot.canDigBlock(target)) {
        await bot.dig(target);
        mined++;
      }
    } catch (_) {
      await sleep(300);
    }
  }
  return mined;
}

async function travelToCastle() {
  const state = loadState();
  if (!state.home) {
    const p = bot.entity.position.floored();
    state.home = { x: p.x, y: p.y, z: p.z };
    saveState(state);
    log(`Saved spawn at (${p.x}, ${p.y}, ${p.z})`);
  }

  log(`Heading toward castle site (${TARGET_X}, ${TARGET_Z})...`);
  while (true) {
    await autoEat(bot, log);
    await autoArmor(bot, log);
    await autoTotem(bot, log);
    if (await autoCombat(bot, log)) continue;

    const pos = bot.entity.position;
    const dist = Math.hypot(TARGET_X - pos.x, TARGET_Z - pos.z);
    if (dist <= 12) {
      log(`Arrived at castle site (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)})!`);
      return pos.floored();
    }

    // Move in 48-block waypoints so pathfinder stays fast and reliable
    const step = Math.min(48, dist);
    const nx = Math.round(pos.x + ((TARGET_X - pos.x) / dist) * step);
    const nz = Math.round(pos.z + ((TARGET_Z - pos.z) / dist) * step);
    try {
      await bot.pathfinder.goto(new goals.GoalXZ(nx, nz));
      log(`Waypoint (${nx}, ${nz}) — ${Math.round(dist - step)}m left`);
    } catch (_) {
      await sleep(1000);
    }
  }
}

async function buildCastle(origin) {
  log(`Starting 33x33 fortress walls & 4 corner towers at (${origin.x}, ${origin.y}, ${origin.z})...`);
  const state = loadState();
  state.castleOrigin = { x: origin.x, y: origin.y, z: origin.z };
  saveState(state);

  let placed = 0;

  // Perimeter walls with crenellations
  for (let y = 0; y < WALL_HEIGHT; y++) {
    for (let dx = -WALL_RADIUS; dx <= WALL_RADIUS; dx++) {
      for (let dz = -WALL_RADIUS; dz <= WALL_RADIUS; dz++) {
        const onEdge = Math.abs(dx) === WALL_RADIUS || Math.abs(dz) === WALL_RADIUS;
        if (!onEdge) continue;
        // Battlements on top row
        if (y === WALL_HEIGHT - 1 && (dx + dz) % 2 !== 0) continue;

        if (!findBuildBlock()) {
          await gatherStone(64);
        }
        const ok = await placeBlockAt(origin.offset(dx, y, dz));
        if (ok) {
          placed++;
          if (placed % 25 === 0) {
            state.castleBlocksPlaced = placed;
            saveState(state);
            log(`Castle progress: ${placed} blocks placed`);
          }
        }
      }
    }
  }

  // 4 corner towers rising 4 blocks higher
  const corners = [
    [-WALL_RADIUS, -WALL_RADIUS],
    [WALL_RADIUS, -WALL_RADIUS],
    [-WALL_RADIUS, WALL_RADIUS],
    [WALL_RADIUS, WALL_RADIUS],
  ];
  for (const [cx, cz] of corners) {
    for (let y = WALL_HEIGHT; y < WALL_HEIGHT + 4; y++) {
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          if (ox === 0 && oz === 0) continue;
          if (!findBuildBlock()) await gatherStone(64);
          if (await placeBlockAt(origin.offset(cx + ox, y, cz + oz))) placed++;
        }
      }
    }
  }

  log(`Castle shell complete! Placed ${placed} blocks at (${origin.x}, ${origin.y}, ${origin.z}).`);
}

bot.once('spawn', async () => {
  bot.pathfinder.setMovements(new Movements(bot));
  log(`jimmy online! Saving spawn, traveling to (${TARGET_X}, ${TARGET_Z}), and starting castle build.`);
  try {
    const origin = await travelToCastle();
    await buildCastle(origin);
  } catch (err) {
    console.error('[CASTLE ERROR]', err.message);
  }
});

bot.on('chat', (username, message) => {
  if (username === bot.username) return;
  console.log(`[CHAT] <${username}> ${message}`);
});

bot.on('kicked', (r) => console.log('Kicked:', r));
bot.on('error', (e) => console.error('Error:', e));
bot.on('end', (r) => console.log('Disconnected:', r));
