const mineflayer = require('mineflayer');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const readline = require('readline');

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

let defaultMove = null;
let isChopping = false;
let stopRequested = false;

bot.once('spawn', () => {
  defaultMove = new Movements(bot);
  bot.pathfinder.setMovements(defaultMove);
  console.log(`Spawned! Position: ${bot.entity.position.toString()}`);
  bot.chat('Upgraded! Try !chop [count], !inv, !come, !follow, !stop, !help');
});

async function chopTrees(targetCount = 8) {
  if (isChopping) {
    bot.chat('Already chopping! Say !stop to cancel.');
    return;
  }
  isChopping = true;
  stopRequested = false;
  let chopped = 0;

  bot.chat(`Looking for ${targetCount} logs to chop...`);

  while (chopped < targetCount && !stopRequested) {
    const logBlock = bot.findBlock({
      matching: (block) => block && block.name.endsWith('_log'),
      maxDistance: 48,
    });

    if (!logBlock) {
      bot.chat(`No more logs nearby. Chopped ${chopped} so far.`);
      break;
    }

    try {
      const p = logBlock.position;
      bot.pathfinder.setMovements(defaultMove);
      await bot.pathfinder.goto(new goals.GoalNear(p.x, p.y, p.z, 2));
      if (stopRequested) break;

      const block = bot.blockAt(p);
      if (block && block.name.endsWith('_log') && bot.canDigBlock(block)) {
        await bot.dig(block);
        chopped++;
        console.log(`Chopped ${block.name} (${chopped}/${targetCount})`);
      }
    } catch (err) {
      console.log('Chop error:', err.message);
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  isChopping = false;
  if (!stopRequested && chopped >= targetCount) {
    bot.chat(`Done! Chopped ${chopped} logs.`);
  }
}

bot.on('chat', (username, message) => {
  if (username === bot.username) return;
  console.log(`[CHAT] <${username}> ${message}`);

  const args = message.trim().split(/\s+/);
  const cmd = args[0].toLowerCase();

  if (cmd === '!help') {
    bot.chat('Commands: !chop [n], !inv, !come, !follow, !stop, !pos, !health, !jump, !drop');
  } else if (cmd === '!pos') {
    const p = bot.entity.position.floored();
    bot.chat(`I am at ${p.x}, ${p.y}, ${p.z}`);
  } else if (cmd === '!health') {
    bot.chat(`HP: ${Math.round(bot.health)} | Food: ${Math.round(bot.food)}`);
  } else if (cmd === '!inv') {
    const items = bot.inventory.items();
    if (items.length === 0) {
      bot.chat('Inventory is empty.');
    } else {
      const summary = items.map((i) => `${i.count}x ${i.name}`).join(', ');
      bot.chat(`Inv: ${summary}`.slice(0, 200));
    }
  } else if (cmd === '!jump') {
    bot.setControlState('jump', true);
    setTimeout(() => bot.setControlState('jump', false), 400);
  } else if (cmd === '!come') {
    const target = bot.players[username]?.entity;
    if (!target) {
      bot.chat("I can't see you right now!");
      return;
    }
    stopRequested = true;
    bot.pathfinder.setMovements(defaultMove);
    bot.pathfinder.setGoal(new goals.GoalNear(target.position.x, target.position.y, target.position.z, 2));
    bot.chat(`Coming to ${username}!`);
  } else if (cmd === '!follow') {
    const target = bot.players[username]?.entity;
    if (!target) {
      bot.chat("I can't see you right now!");
      return;
    }
    stopRequested = true;
    bot.pathfinder.setMovements(defaultMove);
    bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true);
    bot.chat(`Following ${username}!`);
  } else if (cmd === '!chop') {
    const count = Math.min(Math.max(parseInt(args[1] || '8', 10) || 8, 1), 64);
    chopTrees(count);
  } else if (cmd === '!stop') {
    stopRequested = true;
    bot.pathfinder.setGoal(null);
    bot.stopDigging();
    bot.clearControlStates();
    bot.chat('Stopped.');
  } else if (cmd === '!drop') {
    const item = bot.inventory.items()[0];
    if (item) {
      bot.tossStack(item).catch(() => {});
      bot.chat(`Dropped ${item.name}`);
    } else {
      bot.chat('My inventory is empty.');
    }
  }
});

bot.on('kicked', (reason) => console.log('Kicked:', reason));
bot.on('error', (err) => console.error('Error:', err));
bot.on('end', (reason) => console.log('Disconnected:', reason));

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  if (trimmed === '/quit') {
    bot.quit();
    process.exit(0);
  } else if (trimmed === '/pos') {
    const p = bot.entity.position.floored();
    console.log(`Position: ${p.x}, ${p.y}, ${p.z}`);
  } else if (trimmed.startsWith('/chop')) {
    const count = parseInt(trimmed.split(/\s+/)[1] || '8', 10) || 8;
    chopTrees(count);
  } else {
    bot.chat(trimmed);
  }
});
