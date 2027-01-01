const mineflayer = require('mineflayer');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const { autoEat, autoArmor, autoTotem, equipBestWeapon } = require('./skills');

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
let lastHitAt = 0;
let pearlInFlightUntil = 0;
let macePending = false;

function log(msg) {
  console.log(`[PVP] ${msg}`);
  try { bot.chat(msg.slice(0, 200)); } catch (_) {}
}

function findItem(name) {
  return bot.inventory.items().find((i) => i.name === name);
}

async function throwPearlAt(target) {
  const now = Date.now();
  if (now - lastPearlAt < 5000) return false;
  const pearl = findItem('ender_pearl');
  if (!pearl) return false;
  try {
    const dist = target.position.distanceTo(bot.entity.position);
    const arcY = Math.min(dist * 0.14, 4.5);
    await bot.equip(pearl, 'hand');
    await bot.lookAt(target.position.offset(0, 1.5 + arcY, 0), true);
    bot.activateItem();
    lastPearlAt = now;
    pearlInFlightUntil = now + 1800; // Wait for pearl to land before next action
    bot.pathfinder.setGoal(null);
    log(`Threw ender_pearl (dist ${Math.round(dist)})`);
    return true;
  } catch (_) {
    return false;
  }
}

async function windChargeLaunch() {
  const now = Date.now();
  if (now - lastWindAt < 3000 || !bot.entity.onGround) return false;
  const wc = findItem('wind_charge');
  const mace = findItem('mace');
  if (!wc || !mace) return false;
  try {
    await bot.equip(wc, 'hand');
    await bot.look(bot.entity.yaw, -Math.PI / 2, true);
    bot.setControlState('jump', true);
    bot.activateItem();
    setTimeout(() => bot.setControlState('jump', false), 200);
    lastWindAt = now;
    macePending = true;
    await bot.equip(mace, 'hand');
    log('Wind-charge launched — waiting for mace smash!');
    return true;
  } catch (_) {
    return false;
  }
}

// Fast 50ms loop specifically to catch the airborne falling mace-smash window
setInterval(async () => {
  if (!fighting || !targetName || !bot.entity || !macePending) return;
  const target = bot.players[targetName]?.entity;
  if (!target) return;

  if (bot.entity.onGround && Date.now() - lastWindAt > 350) {
    macePending = false;
    return;
  }

  const falling = !bot.entity.onGround && bot.entity.velocity.y < -0.04;
  const dist = target.position.distanceTo(bot.entity.position);
  if (falling && dist <= 4.2) {
    const mace = findItem('mace');
    if (mace) {
      try {
        await bot.equip(mace, 'hand');
        await bot.lookAt(target.position.offset(0, 1.3, 0), true);
        bot.attack(target);
        lastHitAt = Date.now();
        macePending = false;
        log(`MACE SMASH! | Bot HP: ${Math.round(bot.health)}/20`);
      } catch (_) {}
    }
  }
}, 50);

bot.once('spawn', () => {
  bot.pathfinder.setMovements(new Movements(bot));
  log('PvP v1.5 ready (fast mace smash + fixed pearls + totem)! Say !fight or !stop.');
});

bot.on('chat', (username, message) => {
  if (username === bot.username) return;
  const cmd = message.trim().toLowerCase();
  console.log(`[CHAT] <${username}> ${message}`);

  if (cmd === '!fight') {
    targetName = username;
    fighting = true;
    macePending = false;
    log(`Engaging ${username}!`);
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
      .then(() => equipBestWeapon(bot))
      .then((w) => log(`Weapon: ${w || 'none'} | Pearl: ${!!findItem('ender_pearl')} | WindCharge: ${!!findItem('wind_charge')}`));
  }
});

// Standard combat/movement tick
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
    if (dist > 14 && await throwPearlAt(target)) return;
    if (dist >= 3.2 && dist <= 6.5 && await windChargeLaunch()) return;

    if (dist > 3.2) {
      bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true);
    } else if (now - lastHitAt >= 625) {
      bot.pathfinder.setGoal(null);
      await equipBestWeapon(bot);
      await bot.lookAt(target.position.offset(0, 1.4, 0), false);
      bot.attack(target);
      lastHitAt = now;
      console.log(`[PVP] Hit ${targetName} (melee) | Bot HP: ${Math.round(bot.health)}/20`);
    }
  } catch (_) {}
}, 250);

bot.on('death', () => {
  fighting = false;
  macePending = false;
  log('GG! I died.');
});

bot.on('kicked', (r) => console.log('Kicked:', r));
bot.on('error', (e) => console.error('Error:', e));
bot.on('end', (r) => console.log('Disconnected:', r));
