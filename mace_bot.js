const mineflayer = require('mineflayer');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const { autoEat, autoArmor, autoTotem } = require('./skills');

const HOST = process.env.MC_HOST || 'localhost';
const PORT = parseInt(process.env.MC_PORT || '51473', 10);
const USERNAME = process.env.MC_USER || 'MineMind_Mace';
const VERSION = process.env.MC_VERSION || '1.21.4';

const bot = mineflayer.createBot({ host: HOST, port: PORT, username: USERNAME, auth: 'offline', version: VERSION });
bot.loadPlugin(pathfinder);

let fighting = false;
let targetName = null;
let lastPearlAt = 0;
let lastWindAt = 0;
let lastHitAt = 0;
let lastGapAt = 0;
let pearlInFlightUntil = 0;
let macePending = false;
let chainWindAfterPearl = false;
let strafeDir = 'left';
let lastStrafeAt = 0;
let lastElytraAt = 0;
let elytraDiving = false;

const CHESTPLATES = ['netherite_chestplate', 'diamond_chestplate', 'iron_chestplate', 'golden_chestplate', 'chainmail_chestplate', 'leather_chestplate'];

const AXES = ['netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'wooden_axe'];
const SWORDS = ['netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'wooden_sword'];
const GAPPLES = ['enchanted_golden_apple', 'golden_apple'];

function log(msg) {
  console.log(`[MACE] ${msg}`);
  try { bot.chat(msg.slice(0, 200)); } catch (_) {}
}

function findItem(name) {
  return bot.inventory.items().find((i) => i.name === name);
}

function findBest(list) {
  for (const name of list) {
    const it = findItem(name);
    if (it) return it;
  }
  return null;
}

function leadPos(target, leadTicks = 6, yOffset = 1.3) {
  const v = target.velocity || { x: 0, y: 0, z: 0 };
  return target.position.offset(v.x * leadTicks, yOffset + Math.max(0, v.y * leadTicks * 0.5), v.z * leadTicks);
}

function isTargetShielding(target) {
  if (!target) return false;
  // Mineflayer entity metadata flag 8 is active hand item use; check off-hand/main-hand shield
  const using = Boolean(target.metadata && (target.metadata[8] & 0x01));
  const held = target.heldItem?.name === 'shield';
  const off = target.equipment?.[1]?.name === 'shield';
  return using && (held || off);
}

function getWeaponCooldown(name) {
  if (!name) return 625;
  if (name.includes('axe')) return 1000;
  if (name.includes('mace')) return 1667;
  return 625;
}

async function preGap() {
  const now = Date.now();
  if (bot.health > 9 || now - lastGapAt < 10000) return false;
  const gap = findBest(GAPPLES);
  if (!gap) return false;
  try {
    await bot.equip(gap, 'hand');
    await bot.consume();
    lastGapAt = now;
    log(`Pre-gapped ${gap.name} (HP: ${Math.round(bot.health)}/20)`);
    return true;
  } catch (_) {
    return false;
  }
}

async function throwPearlAt(target, escape = false) {
  const now = Date.now();
  if (now - lastPearlAt < 3200 || bot.entity.isInWater) return false;
  const dy = target.position.y - bot.entity.position.y;
  if (!escape && dy > 8) return false;
  const pearl = findItem('ender_pearl');
  if (!pearl) return false;
  try {
    await bot.equip(pearl, 'hand');
    if (escape) {
      const away = bot.entity.position.minus(target.position).normalize().scaled(16);
      await bot.lookAt(bot.entity.position.plus(away).offset(0, 4, 0), true);
      log('Pearl-reset escape!');
    } else {
      const dist = target.position.distanceTo(bot.entity.position);
      const arcY = Math.min(dist * 0.14, 4.5);
      const lead = leadPos(target, Math.min(12, Math.max(4, dist * 0.45)), 1.5 + arcY);
      await bot.lookAt(lead, true);
      chainWindAfterPearl = true;
      log(`Pearl -> wind-charge smash (dist ${Math.round(dist)})`);
    }
    bot.activateItem();
    lastPearlAt = now;
    pearlInFlightUntil = now + 1500;
    bot.pathfinder.setGoal(null);
    return true;
  } catch (_) {
    return false;
  }
}

async function elytraDiveBomb(target) {
  const now = Date.now();
  if (now - lastElytraAt < 4500 || !bot.entity.onGround) return false;
  const elytra = findItem('elytra');
  const rocket = findItem('firework_rocket');
  const mace = findItem('mace');
  if (!elytra || !rocket || !mace) return false;
  try {
    await bot.equip(elytra, 'torso');
    await bot.equip(rocket, 'hand');
    await bot.lookAt(target.position.offset(0, 14, 0), true);
    bot.setControlState('jump', true);
    setTimeout(() => {
      try {
        bot.setControlState('jump', false);
        bot.activateItem(); // fire rocket upward
      } catch (_) {}
    }, 180);
    lastElytraAt = now;
    elytraDiving = true;
    macePending = true;
    log('ELYTRA DIVE-BOMB LAUNCH!');
    return true;
  } catch (_) {
    return false;
  }
}

async function restoreChestplate() {
  const cp = findBest(CHESTPLATES);
  if (cp) {
    try { await bot.equip(cp, 'torso'); } catch (_) {}
  }
  elytraDiving = false;
}

async function windLaunch(target) {
  const now = Date.now();
  if (now - lastWindAt < 1800 || !bot.entity.onGround) return false;
  const wc = findItem('wind_charge');
  const mace = findItem('mace');
  if (!wc || !mace) return false;
  try {
    await bot.lookAt(target.position.offset(0, 0.5, 0), true);
    await bot.equip(wc, 'hand');
    await bot.look(bot.entity.yaw, -Math.PI / 2, true);
    bot.setControlState('jump', true);
    bot.setControlState('forward', true);
    bot.activateItem();
    setTimeout(() => bot.setControlState('jump', false), 190);
    lastWindAt = now;
    macePending = true;
    await bot.equip(mace, 'hand');
    log('Wind-charge launch!');
    return true;
  } catch (_) {
    return false;
  }
}

// Ultra-fast 40ms airborne mace stun-slam watcher
setInterval(async () => {
  if (!fighting || !targetName || !bot.entity || !macePending) return;
  const target = bot.players[targetName]?.entity;
  if (!target) return;

  if (bot.entity.onGround && Date.now() - lastWindAt > 350) {
    macePending = false;
    bot.setControlState('forward', false);
    return;
  }

  const vy = bot.entity.velocity.y;
  const dist = target.position.distanceTo(bot.entity.position);
  try {
    if (vy < -1.1 && dist > 6.0) {
      const wc = findItem('wind_charge');
      if (wc) {
        await bot.equip(wc, 'hand');
        await bot.look(bot.entity.yaw, -Math.PI / 2, true);
        bot.activateItem();
        macePending = false;
        log(`Fall cancel! (vy=${vy.toFixed(2)})`);
        return;
      }
    }

    await bot.lookAt(leadPos(target, 5, 1.3), true);
    if (dist > 1.8) bot.setControlState('forward', true);

    if (!bot.entity.onGround && vy < -0.30 && dist <= 5.2) {
      const axe = findBest(AXES);
      const mace = findItem('mace');
      if (mace) {
        if (elytraDiving) await restoreChestplate();
        if (axe && isTargetShielding(target)) {
          await bot.equip(axe, 'hand');
          bot.attack(target);
        }
        await bot.equip(mace, 'hand');
        bot.attack(target);
        lastHitAt = Date.now();
        macePending = false;
        bot.setControlState('forward', false);
        log(`MACE STUN-SLAM! (vy=${vy.toFixed(2)}) | HP: ${Math.round(bot.health)}/20`);
      }
    }
  } catch (_) {}
}, 40);

bot.once('spawn', () => {
  bot.pathfinder.setMovements(new Movements(bot));
  log('MineMind_Mace v2.3 online! Drop a mace, wind charges, pearls, axe & totems, then say !fight.');
});

bot.on('chat', (username, message) => {
  if (username === bot.username) return;
  const cmd = message.trim().toLowerCase();
  if (cmd === '!fight') {
    targetName = username;
    fighting = true;
    macePending = false;
    chainWindAfterPearl = false;
    log(`Mace duel engaged vs ${username}!`);
  } else if (cmd === '!stop') {
    fighting = false;
    macePending = false;
    targetName = null;
    bot.pathfinder.setGoal(null);
    bot.clearControlStates();
    log('Stopped fighting.');
  } else if (cmd === '!hp') {
    log(`HP: ${Math.round(bot.health)}/20 | Food: ${Math.round(bot.food)}/20`);
  } else if (cmd === '!gear') {
    autoArmor(bot, log)
      .then(() => autoTotem(bot, log))
      .then(() => log(`Mace:${!!findItem('mace')} Wind:${!!findItem('wind_charge')} Axe:${!!findBest(AXES)} Pearl:${!!findItem('ender_pearl')} Gapple:${!!findBest(GAPPLES)}`));
  }
});

// Grounded mace pressure loop
setInterval(async () => {
  if (!bot.entity) return;
  await autoArmor(bot);
  await autoTotem(bot, log);
  await autoEat(bot);

  if (!fighting || !targetName) return;
  const now = Date.now();
  if (now < pearlInFlightUntil || macePending) return;
  const target = bot.players[targetName]?.entity;
  if (!target) return;

  const dist = target.position.distanceTo(bot.entity.position);
  try {
    if (target.velocity.y < -0.55 && dist < 6.0 && bot.entity.onGround) {
      bot.setControlState('back', true);
      setTimeout(() => bot.setControlState('back', false), 320);
      log('Counter-mace dodge!');
      return;
    }
    if (bot.health <= 3 && await throwPearlAt(target, true)) return;
    if (await preGap()) return;

    if (bot.entity.isInWater && target.position.y > bot.entity.position.y + 1) {
      bot.pathfinder.setGoal(null);
      await bot.lookAt(target.position.offset(0, 1.0, 0), false);
      bot.setControlState('jump', true);
      bot.setControlState('forward', true);
      return;
    } else if (!macePending) {
      bot.setControlState('jump', false);
    }

    if (chainWindAfterPearl && dist >= 4.5 && dist <= 11) {
      chainWindAfterPearl = false;
      if (await windLaunch(target)) return;
    }
    if (dist > 14 && await throwPearlAt(target)) return;
    if (dist >= 4.5 && dist <= 11 && await windLaunch(target)) return;

    if (dist > 3.2) {
      bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true);
    } else {
      const shieldUp = isTargetShielding(target);
      const axe = findBest(AXES);
      const w = (shieldUp && axe) ? axe : (findBest(SWORDS) || findItem('mace'));
      const cd = getWeaponCooldown(w?.name);
      if (now - lastHitAt < cd) return;

      bot.pathfinder.setGoal(null);
      if (now - lastStrafeAt > 850) {
        strafeDir = strafeDir === 'left' ? 'right' : 'left';
        lastStrafeAt = now;
      }
      bot.setControlState('left', strafeDir === 'left');
      bot.setControlState('right', strafeDir === 'right');
      if (w) await bot.equip(w, 'hand');
      if (!shieldUp && bot.entity.onGround && bot.health > 8) {
        bot.setControlState('jump', true);
        setTimeout(() => bot.setControlState('jump', false), 140);
      }
      await bot.lookAt(leadPos(target, 2, 1.5), true);
      bot.attack(target);
      lastHitAt = now;
      bot.setControlState('sprint', false);
      bot.setControlState('forward', false);
      setTimeout(() => {
        bot.setControlState('forward', true);
        bot.setControlState('sprint', true);
      }, 60);
    }
  } catch (_) {}
}, 140);

bot.on('death', () => {
  fighting = false;
  macePending = false;
  log('GG! I died.');
});

bot.on('kicked', (r) => console.log('[MACE] Kicked:', r));
bot.on('error', (e) => console.error('[MACE] Error:', e));
bot.on('end', (r) => console.log('[MACE] Disconnected:', r));
