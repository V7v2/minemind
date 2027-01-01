const mineflayer = require('mineflayer');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const { autoEat, autoArmor, autoTotem, equipBestWeapon } = require('./skills');

const HOST = process.env.MC_HOST || 'localhost';
const PORT = parseInt(process.env.MC_PORT || '51793', 10);
const USERNAME = process.env.MC_USER || 'MineMindGH';
const VERSION = process.env.MC_VERSION || '1.21.4';

const bot = mineflayer.createBot({ host: HOST, port: PORT, username: USERNAME, auth: 'offline', version: VERSION });
bot.loadPlugin(pathfinder);

let fighting = false;
let targetName = null;
let lastPearlAt = 0;
let lastWindAt = 0;

function log(msg) {
  console.log(`[PVP] ${msg}`);
  try { bot.chat(msg.slice(0, 200)); } catch (_) {}
}

function findItem(name) {
  return bot.inventory.items().find((i) => i.name === name);
}

async function throwPearlAt(target) {
  const now = Date.now();
  if (now - lastPearlAt < 3500) return false;
  const pearl = findItem('ender_pearl');
  if (!pearl) return false;
  try {
    await bot.equip(pearl, 'hand');
    await bot.lookAt(target.position.offset(0, 1.5, 0), false);
    bot.activateItem();
    lastPearlAt = now;
    log(`Threw ender_pearl at ${targetName}!`);
    return true;
  } catch (_) {
    return false;
  }
}

async function windChargeLaunch() {
  const now = Date.now();
  if (now - lastWindAt < 2500 || !bot.entity.onGround) return false;
  const wc = findItem('wind_charge');
  if (!wc) return false;
  try {
    await bot.equip(wc, 'hand');
    await bot.look(bot.entity.yaw, -Math.PI / 2.2, false);
    bot.setControlState('jump', true);
    bot.activateItem();
    setTimeout(() => bot.setControlState('jump', false), 250);
    lastWindAt = now;
    log('Wind-charge launched for mace smash!');
    return true;
  } catch (_) {
    return false;
  }
}

async function swapAndHit(target) {
  const falling = !bot.entity.onGround && bot.entity.velocity.y < -0.05;
  const mace = findItem('mace');
  if (falling && mace) {
    await bot.equip(mace, 'hand');
  } else {
    await equipBestWeapon(bot);
  }
  await bot.lookAt(target.position.offset(0, 1.4, 0), false);
  bot.attack(target);
  console.log(`[PVP] Hit ${targetName} (${falling && mace ? 'MACE SMASH' : 'melee'}) | Bot HP: ${Math.round(bot.health)}/20`);
}

bot.once('spawn', () => {
  bot.pathfinder.setMovements(new Movements(bot));
  log('PvP v1.4 ready (totem + mace swap + wind charge + pearls)! Say !fight or !stop.');
});

bot.on('chat', (username, message) => {
  if (username === bot.username) return;
  const cmd = message.trim().toLowerCase();
  console.log(`[CHAT] <${username}> ${message}`);

  if (cmd === '!fight') {
    targetName = username;
    fighting = true;
    log(`Engaging ${username}! (totem + mace + wind charge + pearls)`);
  } else if (cmd === '!stop') {
    fighting = false;
    targetName = null;
    bot.pathfinder.setGoal(null);
    bot.clearControlStates();
    log('Stopped fighting.');
  } else if (cmd === '!hp') {
    log(`HP: ${Math.round(bot.health)}/20 | Food: ${Math.round(bot.food)}/20`);
  } else if (cmd === '!gear') {
    autoArmor(bot, log)
      .then(() => autoTotem(bot, log))
      .then(() => equipBestWeapon(bot))
      .then((w) => log(`Equipped: ${w || 'none'} | Pearl: ${!!findItem('ender_pearl')} | WindCharge: ${!!findItem('wind_charge')}`));
  }
});

setInterval(async () => {
  if (!bot.entity) return;
  await autoArmor(bot);
  await autoTotem(bot, log);
  await autoEat(bot);

  if (!fighting || !targetName) return;
  const target = bot.players[targetName]?.entity;
  if (!target) return;

  const dist = target.position.distanceTo(bot.entity.position);
  try {
    if (dist > 10 && await throwPearlAt(target)) return;
    if (dist >= 3.2 && dist <= 7 && findItem('mace') && await windChargeLaunch()) return;

    if (dist > 3.2) {
      bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true);
    } else {
      bot.pathfinder.setGoal(null);
      await swapAndHit(target);
    }
  } catch (_) {}
}, 650);

bot.on('death', () => {
  fighting = false;
  log('GG! I died.');
});

bot.on('kicked', (r) => console.log('Kicked:', r));
bot.on('error', (e) => console.error('Error:', e));
bot.on('end', (r) => console.log('Disconnected:', r));
