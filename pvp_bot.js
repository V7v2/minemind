const mineflayer = require('mineflayer');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const { autoEat, autoArmor, autoTotem } = require('./skills');

const HOST = process.env.MC_HOST || 'localhost';
const PORT = parseInt(process.env.MC_PORT || '59218', 10);
const USERNAME = process.env.MC_USER || 'MineMindGH';
const VERSION = process.env.MC_VERSION || '1.21.4';

const bot = mineflayer.createBot({ host: HOST, port: PORT, username: USERNAME, auth: 'offline', version: VERSION });
bot.loadPlugin(pathfinder);

let fighting = false;
let targetName = null;
let lastPearlAt = 0;
let lastWindAt = 0;
let lastRangedAt = 0;
let lastHitAt = 0;
let pearlInFlightUntil = 0;
let macePending = false;
let chainWindAfterPearl = false;

const SWORDS = ['netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'wooden_sword'];
const AXES = ['netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'wooden_axe'];

function log(msg) {
  console.log(`[PVP] ${msg}`);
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

async function equipGroundedWeapon() {
  const w = findBest(SWORDS) || findBest(AXES) || findItem('mace') || findItem('trident');
  if (w) await bot.equip(w, 'hand');
  return w?.name || null;
}

async function throwPearlAt(target) {
  const now = Date.now();
  if (now - lastPearlAt < 6000) return false;
  if (bot.entity.isInWater) return false;
  const dy = target.position.y - bot.entity.position.y;
  if (dy > 8) return false;
  const pearl = findItem('ender_pearl');
  if (!pearl) return false;
  try {
    const dist = target.position.distanceTo(bot.entity.position);
    const arcY = Math.min(dist * 0.14, 4.5);
    await bot.equip(pearl, 'hand');
    await bot.lookAt(target.position.offset(0, 1.5 + arcY, 0), true);
    bot.activateItem();
    lastPearlAt = now;
    pearlInFlightUntil = now + 1500;
    chainWindAfterPearl = true;
    bot.pathfinder.setGoal(null);
    log(`Pearl -> wind-charge combo (dist ${Math.round(dist)})`);
    return true;
  } catch (_) {
    return false;
  }
}

async function fireRangedAt(target, dist) {
  const now = Date.now();
  if (now - lastRangedAt < 1600) return false;
  const hasArrows = bot.inventory.items().some((i) => i.name.includes('arrow'));

  // Mid-range trident throw
  if (dist >= 7 && dist <= 16) {
    const trident = findItem('trident');
    if (trident) {
      try {
        await bot.equip(trident, 'hand');
        await bot.lookAt(target.position.offset(0, 1.4 + dist * 0.05, 0), true);
        bot.activateItem();
        setTimeout(() => { try { bot.deactivateItem(); } catch (_) {} }, 550);
        lastRangedAt = now;
        log(`Threw trident (dist ${Math.round(dist)})`);
        return true;
      } catch (_) {}
    }
  }

  // Long-range bow / crossbow shot
  if (dist > 11 && hasArrows) {
    const ranged = findItem('crossbow') || findItem('bow');
    if (ranged) {
      try {
        await bot.equip(ranged, 'hand');
        await bot.lookAt(target.position.offset(0, 1.4 + dist * 0.06, 0), true);
        bot.activateItem();
        setTimeout(() => { try { bot.deactivateItem(); } catch (_) {} }, 900);
        lastRangedAt = now;
        log(`Fired ${ranged.name} (dist ${Math.round(dist)})`);
        return true;
      } catch (_) {}
    }
  }
  return false;
}

async function windChargeLaunch(target) {
  const now = Date.now();
  if (now - lastWindAt < 2500 || !bot.entity.onGround) return false;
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
    setTimeout(() => bot.setControlState('jump', false), 200);
    lastWindAt = now;
    macePending = true;
    await bot.equip(mace, 'hand');
    log('Wind-charge aerial launch!');
    return true;
  } catch (_) {
    return false;
  }
}

// Fast 50ms airborne mace-smash tracker
setInterval(async () => {
  if (!fighting || !targetName || !bot.entity || !macePending) return;
  const target = bot.players[targetName]?.entity;
  if (!target) return;

  if (bot.entity.onGround && Date.now() - lastWindAt > 350) {
    macePending = false;
    bot.setControlState('forward', false);
    return;
  }

  const falling = !bot.entity.onGround && bot.entity.velocity.y < -0.06;
  const dist = target.position.distanceTo(bot.entity.position);
  try {
    await bot.lookAt(target.position.offset(0, 1.3, 0), true);
    if (dist > 2.2) bot.setControlState('forward', true);

    if (falling && dist <= 4.3) {
      const mace = findItem('mace');
      if (mace) {
        await bot.equip(mace, 'hand');
        bot.attack(target);
        lastHitAt = Date.now();
        macePending = false;
        bot.setControlState('forward', false);
        log(`MACE SMASH! (vy=${bot.entity.velocity.y.toFixed(2)}) | HP: ${Math.round(bot.health)}/20`);
      }
    }
  } catch (_) {}
}, 50);

bot.once('spawn', () => {
  bot.pathfinder.setMovements(new Movements(bot));
  log('PvP v1.7 ready (Full Arsenal: sword/axe/mace/trident/bow/crossbow/wind/pearls/totem)!');
});

bot.on('chat', (username, message) => {
  if (username === bot.username) return;
  const cmd = message.trim().toLowerCase();
  console.log(`[CHAT] <${username}> ${message}`);

  if (cmd === '!fight') {
    targetName = username;
    fighting = true;
    macePending = false;
    chainWindAfterPearl = false;
    log(`Engaging ${username}!`);
  } else if (cmd === '!stop') {
    fighting = false;
    macePending = false;
    chainWindAfterPearl = false;
    targetName = null;
    bot.pathfinder.setGoal(null);
    bot.clearControlStates();
    log('Stopped fighting.');
  } else if (cmd === '!hp') {
    log(`HP: ${Math.round(bot.health)}/20 | Food: ${Math.round(bot.food)}/20`);
  } else if (cmd === '!gear') {
    autoArmor(bot, log)
      .then(() => autoTotem(bot, log))
      .then(() => equipGroundedWeapon())
      .then((w) => log(`Main: ${w || 'none'} | Mace:${!!findItem('mace')} Trident:${!!findItem('trident')} Bow:${!!findItem('bow')} Xbow:${!!findItem('crossbow')} Wind:${!!findItem('wind_charge')} Pearl:${!!findItem('ender_pearl')}`));
  }
});

// Full-arsenal combat & movement loop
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
    if (bot.entity.isInWater && target.position.y > bot.entity.position.y + 1) {
      bot.pathfinder.setGoal(null);
      await bot.lookAt(target.position.offset(0, 1.0, 0), false);
      bot.setControlState('jump', true);
      bot.setControlState('forward', true);
      return;
    } else if (!macePending) {
      bot.setControlState('jump', false);
    }

    if (chainWindAfterPearl && dist <= 7.5) {
      chainWindAfterPearl = false;
      if (await windChargeLaunch(target)) return;
    }

    if (dist > 14 && await throwPearlAt(target)) return;
    if (await fireRangedAt(target, dist)) return;
    if (dist >= 3.2 && dist <= 6.8 && await windChargeLaunch(target)) return;

    if (dist > 3.2) {
      bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true);
    } else if (now - lastHitAt >= 625) {
      bot.pathfinder.setGoal(null);
      const axe = findBest(AXES);
      const weapon = (axe && Math.random() < 0.25) ? axe : (findBest(SWORDS) || findItem('mace') || findItem('trident'));
      if (weapon) await bot.equip(weapon, 'hand');
      await bot.lookAt(target.position.offset(0, 1.4, 0), false);
      bot.attack(target);
      lastHitAt = now;
      console.log(`[PVP] Hit ${targetName} (${weapon?.name || 'fist'}) | HP: ${Math.round(bot.health)}/20`);
    }
  } catch (_) {}
}, 250);

bot.on('death', () => {
  fighting = false;
  macePending = false;
  chainWindAfterPearl = false;
  log('GG! I died.');
});

bot.on('kicked', (r) => console.log('Kicked:', r));
bot.on('error', (e) => console.error('Error:', e));
bot.on('end', (r) => console.log('Disconnected:', r));
