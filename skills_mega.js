/**
 * Deterministic mega-goal skills: safe strip-mining and beacon pyramid building.
 */

const { goals } = require('mineflayer-pathfinder');
const { Vec3 } = require('vec3');
const { equipBestPickaxe } = require('./skills');

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Mines a 1x2 horizontal tunnel for `length` blocks along +X.
 * Stops if health drops low or blocks become unsafe (lava/water).
 */
async function stripMine(bot, length = 16, log) {
  const start = bot.entity.position.floored();
  if (log) log(`Starting ${length}-block strip-mine tunnel from ${start.x},${start.y},${start.z}`);

  let dug = 0;
  for (let i = 1; i <= length; i++) {
    if (bot.health <= 8) {
      if (log) log('Stopping strip-mine early due to low health.');
      break;
    }

    const feetPos = start.offset(i, 0, 0);
    const headPos = start.offset(i, 1, 0);
    const aheadCheck = bot.blockAt(feetPos);

    if (aheadCheck && (aheadCheck.name === 'lava' || aheadCheck.name === 'water')) {
      if (log) log(`Stopped strip-mine: hit ${aheadCheck.name}!`);
      break;
    }

    await equipBestPickaxe(bot);

    for (const p of [headPos, feetPos]) {
      const b = bot.blockAt(p);
      if (b && b.name !== 'air' && bot.canDigBlock(b)) {
        try {
          await bot.dig(b);
          await sleep(120);
        } catch (_) {}
      }
    }

    try {
      await bot.pathfinder.goto(new goals.GoalNear(feetPos.x, feetPos.y, feetPos.z, 1));
      dug++;
    } catch (_) {
      break;
    }
  }

  const msg = `Strip-mined ${dug}/${length} blocks.`;
  if (log) log(msg);
  return msg;
}

/**
 * Places a standard beacon pyramid (up to 4 layers: 9x9, 7x7, 5x5, 3x3) plus beacon on top.
 */
async function buildBeaconPyramid(bot, origin, layers = 4, blockName = 'netherite_block', log) {
  const base = origin ? new Vec3(origin.x, origin.y, origin.z) : bot.entity.position.floored().offset(4, 0, 4);
  let placed = 0;

  for (let layer = 0; layer < layers; layer++) {
    const radius = layers - layer;
    const y = base.y + layer;

    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        const spot = new Vec3(base.x + dx, y, base.z + dz);
        const existing = bot.blockAt(spot);
        if (existing && existing.name === blockName) continue;

        const item = bot.inventory.items().find((i) => i.name === blockName);
        if (!item) {
          const msg = `Paused pyramid after ${placed} blocks: ran out of ${blockName}.`;
          if (log) log(msg);
          return msg;
        }

        const ground = bot.blockAt(spot.offset(0, -1, 0));
        if (!ground || ground.boundingBox !== 'block') continue;

        try {
          await bot.pathfinder.goto(new goals.GoalNear(spot.x, spot.y, spot.z, 3));
          await bot.equip(item, 'hand');
          await bot.placeBlock(ground, new Vec3(0, 1, 0));
          placed++;
          await sleep(100);
        } catch (_) {}
      }
    }
  }

  const beaconItem = bot.inventory.items().find((i) => i.name === 'beacon');
  if (beaconItem) {
    const topGround = bot.blockAt(new Vec3(base.x, base.y + layers - 1, base.z));
    if (topGround) {
      try {
        await bot.equip(beaconItem, 'hand');
        await bot.placeBlock(topGround, new Vec3(0, 1, 0));
        if (log) log('Placed beacon on top of the pyramid!');
      } catch (_) {}
    }
  }

  const msg = `Built beacon pyramid (${placed} ${blockName} placed).`;
  if (log) log(msg);
  return msg;
}

module.exports = { stripMine, buildBeaconPyramid };
