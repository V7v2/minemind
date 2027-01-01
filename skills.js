/**
 * Deterministic survival, combat, storage, and persistence skills for MineMind.
 * Runs locally at zero API cost so the LLM only handles high-level planning.
 */

const fs = require('fs');
const path = require('path');
const { goals } = require('mineflayer-pathfinder');

const STATE_FILE = path.join(__dirname, 'state.json');

const FOOD_ITEMS = [
  'golden_carrot', 'cooked_beef', 'cooked_porkchop', 'cooked_mutton',
  'cooked_chicken', 'cooked_salmon', 'cooked_cod', 'bread', 'baked_potato',
  'apple', 'carrot', 'melon_slice',
];

const ARMOR_SLOTS = {
  head: ['netherite_helmet', 'diamond_helmet', 'iron_helmet', 'golden_helmet', 'chainmail_helmet', 'leather_helmet'],
  torso: ['netherite_chestplate', 'diamond_chestplate', 'iron_chestplate', 'golden_chestplate', 'chainmail_chestplate', 'leather_chestplate'],
  legs: ['netherite_leggings', 'diamond_leggings', 'iron_leggings', 'golden_leggings', 'chainmail_leggings', 'leather_leggings'],
  feet: ['netherite_boots', 'diamond_boots', 'iron_boots', 'golden_boots', 'chainmail_boots', 'leather_boots'],
};

const WEAPONS = [
  'mace', 'netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'wooden_sword',
  'netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'wooden_axe',
];

const HOSTILES = new Set([
  'zombie', 'skeleton', 'creeper', 'spider', 'cave_spider', 'enderman',
  'witch', 'drowned', 'husk', 'stray', 'pillager', 'vindicator',
  'piglin', 'piglin_brute', 'zombified_piglin', 'blaze', 'ghast',
  'wither_skeleton', 'wither', 'slime', 'magma_cube',
]);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
  } catch (_) {}
  return { milestones: [], home: null, chests: [], updatedAt: null };
}

function saveState(state) {
  try {
    state.updatedAt = new Date().toISOString();
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  } catch (_) {}
}

async function autoEat(bot, log) {
  if (bot.food >= 16) return false;
  const food = bot.inventory.items().find((i) => FOOD_ITEMS.includes(i.name));
  if (!food) return false;
  try {
    await bot.equip(food, 'hand');
    await bot.consume();
    if (log) log(`Auto-ate ${food.name} (food: ${Math.round(bot.food)}/20)`);
    return true;
  } catch (_) {
    return false;
  }
}

async function autoArmor(bot, log) {
  let equippedAny = false;
  for (const [slot, priority] of Object.entries(ARMOR_SLOTS)) {
    const slotIdx = bot.getEquipmentDestSlot(slot);
    const current = bot.inventory.slots[slotIdx];
    const currentRank = current ? priority.indexOf(current.name) : priority.length;

    for (let r = 0; r < currentRank; r++) {
      const candidate = bot.inventory.items().find((i) => i.name === priority[r]);
      if (candidate) {
        try {
          await bot.equip(candidate, slot);
          if (log) log(`Equipped ${candidate.name}`);
          equippedAny = true;
        } catch (_) {}
        break;
      }
    }
  }
  return equippedAny;
}

async function autoTotem(bot, log) {
  const offhandSlot = bot.getEquipmentDestSlot('off-hand');
  const current = bot.inventory.slots[offhandSlot];
  if (current && current.name === 'totem_of_undying') return false;

  const totem = bot.inventory.items().find((i) => i.name === 'totem_of_undying');
  if (!totem) return false;
  try {
    await bot.equip(totem, 'off-hand');
    if (log) log('Equipped totem_of_undying in off-hand!');
    return true;
  } catch (_) {
    return false;
  }
}

async function equipBestWeapon(bot) {
  for (const name of WEAPONS) {
    const item = bot.inventory.items().find((i) => i.name === name);
    if (item) {
      await bot.equip(item, 'hand');
      return name;
    }
  }
  return null;
}

/**
 * Standard vanilla-paced melee defense (625ms sword cooldown, natural lookAt).
 * Retreats if health drops below 6.
 */
async function autoCombat(bot, log) {
  const threat = bot.nearestEntity(
    (e) =>
      e.type === 'mob' &&
      HOSTILES.has(e.name) &&
      e.position.distanceTo(bot.entity.position) < 6
  );
  if (!threat) return false;

  if (bot.health <= 6) {
    // Back away from low-HP fight
    const away = bot.entity.position.minus(threat.position).normalize().scaled(10);
    const target = bot.entity.position.plus(away);
    if (log) log(`Low HP (${Math.round(bot.health)})! Retreating from ${threat.name}...`);
    try {
      await bot.pathfinder.goto(new goals.GoalNear(target.x, target.y, target.z, 2));
    } catch (_) {}
    return true;
  }

  await equipBestWeapon(bot);
  try {
    await bot.lookAt(threat.position.offset(0, threat.height * 0.8, 0), false);
    if (threat.position.distanceTo(bot.entity.position) > 3.2) {
      await bot.pathfinder.goto(new goals.GoalNear(threat.position.x, threat.position.y, threat.position.z, 2));
    }
    bot.attack(threat);
    if (log) log(`Defending against ${threat.name}`);
    await sleep(625); // standard sword attack cooldown
    return true;
  } catch (_) {
    return false;
  }
}

async function depositToChests(bot, itemNames, log) {
  const chestBlock = bot.findBlock({
    matching: (b) => b && (b.name === 'chest' || b.name === 'trapped_chest'),
    maxDistance: 16,
  });
  if (!chestBlock) return 'No chest within 16 blocks.';

  await bot.pathfinder.goto(new goals.GoalNear(chestBlock.position.x, chestBlock.position.y, chestBlock.position.z, 2));
  const chest = await bot.openContainer(chestBlock);
  let deposited = 0;

  for (const item of bot.inventory.items()) {
    if (!itemNames || itemNames.includes(item.name)) {
      try {
        await chest.deposit(item.type, null, item.count);
        deposited += item.count;
      } catch (_) {}
    }
  }
  chest.close();
  const msg = `Deposited ${deposited} items into chest.`;
  if (log) log(msg);
  return msg;
}

module.exports = {
  loadState,
  saveState,
  autoEat,
  autoArmor,
  autoTotem,
  autoCombat,
  depositToChests,
  equipBestWeapon,
};
