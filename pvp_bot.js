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

function log(msg) {
  console.log(`[PVP] ${msg}`);
  try { bot.chat(msg.slice(0, 200)); } catch (_) {}
}

bot.once('spawn', () => {
  bot.pathfinder.setMovements(new Movements(bot));
  log('PvP bot ready (totem + mace enabled)! Give me a kit, then say !fight or !stop.');
});

bot.on('chat', (username, message) => {
  if (username === bot.username) return;
  const cmd = message.trim().toLowerCase();
  console.log(`[CHAT] <${username}> ${message}`);

  if (cmd === '!fight') {
    targetName = username;
    fighting = true;
    log(`Engaging ${username}! (Standard vanilla cooldown, mace + totem ready)`);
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
      .then((w) => log(`Equipped weapon: ${w || 'none'}`));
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

  await equipBestWeapon(bot);
  const dist = target.position.distanceTo(bot.entity.position);
  try {
    await bot.lookAt(target.position.offset(0, 1.4, 0), false);
    if (dist > 3.1) {
      bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true);
    } else {
      bot.pathfinder.setGoal(null);
      bot.attack(target);
      console.log(`[PVP] Hit ${targetName} | Bot HP: ${Math.round(bot.health)}/20`);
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
