const mineflayer = require('mineflayer');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const { autoEat, autoArmor, autoTotem } = require('./skills');

const HOST = process.env.MC_HOST || 'localhost';
const PORT = parseInt(process.env.MC_PORT || '58702', 10);
const USERNAME = process.env.MC_USER || 'MineMind_Master';
const VERSION = process.env.MC_VERSION || '1.21.4';

const bot = mineflayer.createBot({ host: HOST, port: PORT, username: USERNAME, auth: 'offline', version: VERSION });
bot.loadPlugin(pathfinder);

let fighting = false;
let targetName = null;
let lastPearlAt = 0;
let lastWindAt = 0;
let lastRangedAt = 0;
let lastHitAt = 0;
let lastGapAt = 0;
let lastStrafeSwapAt = 0;
let strafeDir = 'left';
let hitCount = 0;
let pearlInFlightUntil = 0;
let macePending = false;
let chainWindAfterPearl = false;

const SWORDS = ['netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'wooden_sword'];
const AXES = ['netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'wooden_axe'];
const GAPPLES = ['enchanted_golden_apple', 'golden_apple'];

function log(msg) {
  console.log(`[MASTER] ${msg}`);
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

async function preGap() {
  const now = Date.now();
  if (bot.health > 16 || now - lastGapAt < 4500) return false;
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

async function wTapReset() {
  bot.setControlState('sprint', false);
  bot.setControlState('forward', false);
  await new Promise((r) => setTimeout(r, 60));
  bot.setControlState('forward', true);
  bot.setControlState('sprint', true);
}

function updateStrafe(active) {
  if (!active) {
    bot.setControlState('left', false);
    bot.setControlState('right', false);
    return;
  }
  const now = Date.now();
  if (now - lastStrafeSwapAt > 1100) {
    strafeDir = strafeDir === 'left' ? 'right' : 'left';
    lastStrafeSwapAt = now;
  }
  bot.setControlState('left', strafeDir === 'left');
  bot.setControlState('right', strafeDir === 'right');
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
      log('Pearl-reset escape (low HP)!');
    } else {
      const dist = target.position.distanceTo(bot.entity.position);
      const arcY = Math.min(dist * 0.14, 4.5);
      await bot.lookAt(target.position.offset(0, 1.5 + arcY, 0), true);
      chainWindAfterPearl = true;
      log(`Pearl -> wind-charge combo (dist ${Math.round(dist)})`);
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

async function fireRangedAt(target, dist) {
  const now = Date.now();
  if (now - lastRangedAt < 1100) return false;
  const hasArrows = bot.inventory.items().some((i) => i.name.includes('arrow'));

  if (dist >= 5.5 && dist <= 18) {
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

  if (dist > 11 && hasArrows) {
    const ranged = findItem('crossbow') || findItem('bow');
    if (ranged) {
      try {
        await bot.equip(ranged, 'hand');
        await bot.lookAt(target.position.offset(0, 1.4 + dist * 0.06, 0), true);
        bot.activateItem();
        setTimeout(() => { try { bot.deactivateItem(); } catch (_) {} }, 850);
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
  if (now - lastWindAt < 1350 || !bot.entity.onGround) return false;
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

// Fast 50ms airborne mace-smash tracker with steering
setInterval(async () => {
  if (!fighting || !targetName || !bot.entity || !macePending) return;
  const target = bot.players[targetName]?.entity;
  if (!target) return;

  if (bot.entity.onGround && Date.now() - lastWindAt > 350) {
    macePending = false;
    bot.setControlState('forward', false);
    return;
  }

  const falling = !bot.entity.onGround && bot.entity.velocity.y < -0.04;
  const dist = target.position.distanceTo(bot.entity.position);
  try {
    // Wind-charge cancel: break fatal fall if missing target mid-air
    if (bot.entity.velocity.y < -1.15 && dist > 6.0) {
      const wc = findItem('wind_charge');
      if (wc) {
        await bot.equip(wc, 'hand');
        await bot.look(bot.entity.yaw, -Math.PI / 2, true);
        bot.activateItem();
        macePending = false;
        log(`Wind-charge fall cancel (vy=${bot.entity.velocity.y.toFixed(2)})`);
        return;
      }
    }

    await bot.lookAt(target.position.offset(0, 1.3, 0), true);
    if (dist > 2.0) bot.setControlState('forward', true);
    if (falling && dist <= 4.8) {
      const axe = findBest(AXES);
      const mace = findItem('mace');
      if (mace) {
        // Stun-slam swap: axe -> mace right before impact
        if (axe) {
          await bot.equip(axe, 'hand');
          bot.attack(target);
        }
        await bot.equip(mace, 'hand');
        bot.attack(target);
        lastHitAt = Date.now();
        macePending = false;
        bot.setControlState('forward', false);
        log(`STUN SLAM! (vy=${bot.entity.velocity.y.toFixed(2)}) | HP: ${Math.round(bot.health)}/20`);
      }
    }
  } catch (_) {}
}, 50);

bot.once('spawn', () => {
  bot.pathfinder.setMovements(new Movements(bot));
  log('MineMind_Master v2.0 online (W-tap, strafe, crit-chain, pre-gap, axe-swap, mace, wind, pearls, ranged, totem)!');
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
    log(`Master duel engaged vs ${username}!`);
  } else if (cmd === '!stop') {
    fighting = false;
    macePending = false;
    chainWindAfterPearl = false;
    targetName = null;
    updateStrafe(false);
    bot.pathfinder.setGoal(null);
    bot.clearControlStates();
    log('Stopped fighting.');
  } else if (cmd === '!hp') {
    log(`HP: ${Math.round(bot.health)}/20 | Food: ${Math.round(bot.food)}/20`);
  } else if (cmd === '!gear') {
    autoArmor(bot, log)
      .then(() => autoTotem(bot, log))
      .then(() => {
        log(`Sword:${!!findBest(SWORDS)} Axe:${!!findBest(AXES)} Mace:${!!findItem('mace')} Trident:${!!findItem('trident')} Bow:${!!findItem('bow')} Wind:${!!findItem('wind_charge')} Pearl:${!!findItem('ender_pearl')} Gapple:${!!findBest(GAPPLES)}`);
      });
  }
});

// Master combat loop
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
    // Counter-mace dodge when opponent is dive-bombing
    if (target.velocity.y < -0.55 && dist < 6.0 && bot.entity.onGround) {
      bot.setControlState('back', true);
      updateStrafe(true);
      setTimeout(() => bot.setControlState('back', false), 350);
      log('Counter-mace dodge!');
      return;
    }

    // Low-HP pearl reset
    if (bot.health <= 5 && await throwPearlAt(target, true)) return;
    // Early pre-gap healing
    if (await preGap()) return;

    // Swim up water streams
    if (bot.entity.isInWater && target.position.y > bot.entity.position.y + 1) {
      bot.pathfinder.setGoal(null);
      updateStrafe(false);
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
      updateStrafe(false);
      bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true);
    } else if (now - lastHitAt >= 625) {
      bot.pathfinder.setGoal(null);
      updateStrafe(true);
      hitCount++;

      // Cycle axe every 3rd hit for shield-break pressure, otherwise sword
      const useAxe = hitCount % 3 === 0 && findBest(AXES);
      const weapon = useAxe ? findBest(AXES) : (findBest(SWORDS) || findItem('mace') || findItem('trident'));
      if (weapon) await bot.equip(weapon, 'hand');

      // Crit-chain hop when grounded on sword hits
      if (!useAxe && bot.entity.onGround && bot.health > 10) {
        bot.setControlState('jump', true);
        setTimeout(() => bot.setControlState('jump', false), 140);
      }

      await bot.lookAt(target.position.offset(0, 1.5, 0), false);
      bot.attack(target);
      lastHitAt = now;
      await wTapReset();
      console.log(`[MASTER] Hit #${hitCount} (${weapon?.name || 'fist'}) | HP: ${Math.round(bot.health)}/20 | strafe=${strafeDir}`);
    }
  } catch (_) {}
}, 150);

bot.on('death', () => {
  fighting = false;
  macePending = false;
  chainWindAfterPearl = false;
  updateStrafe(false);
  log('GG! I died.');
});

bot.on('kicked', (r) => console.log('[MASTER] Kicked:', r));
bot.on('error', (e) => console.error('[MASTER] Error:', e));
bot.on('end', (r) => console.log('[MASTER] Disconnected:', r));
