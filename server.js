const http = require('http');
const fs = require('fs');
const path = require('path');
const mineflayer = require('mineflayer');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const mcDataLoader = require('minecraft-data');
const { Vec3 } = require('vec3');
const { PROVIDER_DEFAULTS, selectModel, callLLM } = require('./providers');
const { loadState, saveState, autoEat, autoArmor, autoCombat, depositToChests } = require('./skills');
const { getOrCreatePlan, getCurrentMilestone, completeCurrentMilestone } = require('./planner');
const { stripMine, buildBeaconPyramid } = require('./skills_mega');

const PORT = parseInt(process.env.GUI_PORT || '3030', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');

let activeBot = null;
let botRunning = false;
let botStatus = 'idle';
let activeModel = null;
let logs = [];
let lastInventory = {};
let lastPosition = null;
let lastHealth = null;
let lastFood = null;

function pushLog(msg) {
  const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
  console.log(line);
  logs.push(line);
  if (logs.length > 200) logs.shift();
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getInventorySummary(bot) {
  const counts = {};
  for (const item of bot.inventory.items()) {
    counts[item.name] = (counts[item.name] || 0) + item.count;
  }
  return counts;
}

function getNearbyBlocks(bot, mcData) {
  const interesting = [
    'oak_log', 'birch_log', 'spruce_log', 'cherry_log', 'acacia_log', 'dark_oak_log', 'jungle_log',
    'stone', 'cobblestone', 'coal_ore', 'deepslate_coal_ore',
    'iron_ore', 'deepslate_iron_ore', 'diamond_ore', 'deepslate_diamond_ore',
    'ancient_debris', 'crafting_table', 'furnace',
  ];
  const found = {};
  for (const name of interesting) {
    const info = mcData.blocksByName[name];
    if (!info) continue;
    const b = bot.findBlock({ matching: info.id, maxDistance: 48 });
    if (b) {
      const d = Math.round(b.position.distanceTo(bot.entity.position));
      found[name] = { x: b.position.x, y: b.position.y, z: b.position.z, dist: d };
    }
  }
  return found;
}

async function equipBestPickaxe(bot) {
  const order = ['netherite_pickaxe', 'diamond_pickaxe', 'iron_pickaxe', 'stone_pickaxe', 'wooden_pickaxe'];
  for (const name of order) {
    const item = bot.inventory.items().find((i) => i.name === name);
    if (item) {
      await bot.equip(item, 'hand');
      return name;
    }
  }
  return null;
}

async function placeNear(bot, itemName) {
  const item = bot.inventory.items().find((i) => i.name === itemName);
  if (!item) return `No ${itemName} in inventory.`;
  await bot.equip(item, 'hand');
  const pos = bot.entity.position.floored();
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      if (dx === 0 && dz === 0) continue;
      for (let dy = -1; dy <= 1; dy++) {
        const spot = pos.offset(dx, dy, dz);
        const ground = spot.offset(0, -1, 0);
        const spotB = bot.blockAt(spot);
        const groundB = bot.blockAt(ground);
        if (!spotB || !groundB || groundB.boundingBox !== 'block') continue;
        if (!['air', 'short_grass', 'tall_grass'].includes(spotB.name)) continue;
        try {
          await bot.lookAt(ground.offset(0.5, 1, 0.5), true);
          await bot.placeBlock(groundB, new Vec3(0, 1, 0));
          await sleep(300);
          return `Placed ${itemName} at ${spot.x},${spot.y},${spot.z}`;
        } catch (_) {}
      }
    }
  }
  return `Failed to find open spot to place ${itemName}`;
}

async function executeAction(bot, mcData, act) {
  try {
    if (act.action === 'mine') {
      const info = mcData.blocksByName[act.block];
      if (!info) return `Unknown block: ${act.block}`;
      const block = bot.findBlock({ matching: info.id, maxDistance: 48 });
      if (!block) return `No ${act.block} within 48 blocks.`;
      await bot.pathfinder.goto(new goals.GoalNear(block.position.x, block.position.y, block.position.z, 2));
      if (act.block.includes('stone') || act.block.includes('ore') || act.block.includes('debris')) {
        const pic = await equipBestPickaxe(bot);
        if (!pic) return 'Cannot mine stone/ore without a pickaxe! Craft wooden_pickaxe first.';
      }
      const target = bot.blockAt(block.position);
      if (target && bot.canDigBlock(target)) {
        await bot.dig(target);
        return `Mined ${act.block}`;
      }
      return `Could not dig ${act.block}`;
    }

    if (act.action === 'craft') {
      const item = mcData.itemsByName[act.item];
      if (!item) return `Unknown item: ${act.item}`;
      const table = bot.findBlock({ matching: (b) => b && b.name === 'crafting_table', maxDistance: 8 });
      if (table) {
        await bot.pathfinder.goto(new goals.GoalNear(table.position.x, table.position.y, table.position.z, 2)).catch(() => {});
      }
      const recipes = bot.recipesFor(item.id, null, 1, table);
      if (!recipes.length) return `Cannot craft ${act.item} (missing ingredients or need crafting_table placed).`;
      await bot.craft(recipes[0], act.count || 1, table);
      return `Crafted ${act.count || 1}x ${act.item}`;
    }

    if (act.action === 'place') return await placeNear(bot, act.item);

    if (act.action === 'equip') {
      const item = bot.inventory.items().find((i) => i.name === act.item);
      if (!item) return `No ${act.item} in inventory.`;
      await bot.equip(item, act.slot || 'hand');
      return `Equipped ${act.item} in ${act.slot || 'hand'}`;
    }

    if (act.action === 'smelt') {
      const fBlock = bot.findBlock({ matching: (b) => b && b.name === 'furnace', maxDistance: 8 });
      if (!fBlock) return 'No furnace nearby. Craft and place a furnace first.';
      await bot.pathfinder.goto(new goals.GoalNear(fBlock.position.x, fBlock.position.y, fBlock.position.z, 2)).catch(() => {});
      const furnace = await bot.openFurnace(fBlock);
      const input = bot.inventory.items().find((i) => i.name === (act.input || 'raw_iron'));
      const fuel = bot.inventory.items().find((i) => i.name === act.fuel || i.name === 'coal' || i.name.endsWith('_planks'));
      if (fuel) await furnace.putFuel(fuel.type, null, Math.min(fuel.count, 8));
      if (input) await furnace.putInput(input.type, null, input.count);
      await sleep(5000);
      if (furnace.outputItem()) await furnace.takeOutput();
      furnace.close();
      return 'Smelted batch in furnace.';
    }

    if (act.action === 'deposit') {
      return await depositToChests(bot, act.items || null, pushLog);
    }

    if (act.action === 'strip_mine') {
      return await stripMine(bot, act.length || 16, pushLog);
    }

    if (act.action === 'build_beacon') {
      return await buildBeaconPyramid(bot, act.origin || null, act.layers || 4, act.block || 'netherite_block', pushLog);
    }

    if (act.action === 'wander') {
      const p = bot.entity.position;
      const dx = (Math.random() - 0.5) * 24;
      const dz = (Math.random() - 0.5) * 24;
      await bot.pathfinder.goto(new goals.GoalNear(p.x + dx, p.y, p.z + dz, 3));
      return 'Wandered to new area.';
    }

    if (act.action === 'chat') {
      bot.chat(String(act.message || '').slice(0, 200));
      return `Chatted: ${act.message}`;
    }

    if (act.action === 'done') {
      bot.chat(String(act.message || 'Done!').slice(0, 200));
      return 'DONE';
    }

    return `Unknown action: ${act.action}`;
  } catch (err) {
    return `Action failed (${act.action}): ${err.message}`;
  }
}

function stopBot() {
  botRunning = false;
  if (activeBot) {
    try { activeBot.quit(); } catch (_) {}
    activeBot = null;
  }
  botStatus = 'idle';
  pushLog('Bot stopped.');
}

function startBot(cfg) {
  stopBot();
  const host = (cfg.host || '').trim();
  const port = parseInt(cfg.port || '25565', 10);
  const username = (cfg.username || 'AIBot').trim();
  const version = (cfg.version || '1.21.4').trim();
  const provider = cfg.provider || 'openrouter';
  const apiKey = (cfg.apiKey || '').trim();
  const baseUrl = (cfg.baseUrl || '').trim();
  const model = (cfg.model || 'auto').trim();
  const budgetUsd = Number(cfg.budgetUsd || 5);
  const goal = (cfg.goal || 'Craft and equip full iron armor.').trim();

  if (!host) throw new Error('Server host is required.');
  if (!apiKey) throw new Error('API key is required.');

  activeModel = selectModel(provider, model, budgetUsd);
  botStatus = 'connecting';
  botRunning = true;
  logs = [];
  pushLog(`Connecting to ${host}:${port} as ${username} (v${version}) using ${provider} -> ${activeModel}`);

  const bot = mineflayer.createBot({
    host,
    port,
    username,
    auth: cfg.auth === 'microsoft' ? 'microsoft' : 'offline',
    version,
  });
  bot.loadPlugin(pathfinder);
  activeBot = bot;

  bot.once('spawn', async () => {
    const mcData = mcDataLoader(bot.version);
    bot.pathfinder.setMovements(new Movements(bot));
    botStatus = 'running';
    pushLog(`Spawned at ${bot.entity.position.floored().toString()}`);

    const history = [];
    const saved = loadState();
    if (!saved.home) {
      const p = bot.entity.position.floored();
      saved.home = { x: p.x, y: p.y, z: p.z };
      saveState(saved);
    }
    let lastResult = 'Just spawned.';

    while (botRunning && activeBot === bot) {
      // Zero-cost survival reflexes before calling the LLM
      await autoEat(bot, pushLog);
      await autoArmor(bot, pushLog);
      const fought = await autoCombat(bot, pushLog);
      if (fought) continue;

      const pos = bot.entity.position.floored();
      lastPosition = { x: pos.x, y: pos.y, z: pos.z };
      lastHealth = Math.round(bot.health);
      lastFood = Math.round(bot.food);
      lastInventory = getInventorySummary(bot);

      const prompt = `You are controlling a Minecraft Java bot (Mineflayer).
Goal: ${goal}

State:
${JSON.stringify({ position: lastPosition, health: lastHealth, food: lastFood, inventory: lastInventory, nearbyBlocks: getNearbyBlocks(bot, mcData), lastResult }, null, 2)}

Recent:
${history.slice(-6).join('\n')}

Respond with ONLY a JSON object (no markdown):
- {"action":"mine","block":"<block_name>","count":1}
- {"action":"craft","item":"<item_name>","count":1}
- {"action":"place","item":"<item_name>"}
- {"action":"equip","item":"<item_name>","slot":"hand|head|torso|legs|feet"}
- {"action":"smelt","input":"raw_iron","fuel":"coal|oak_planks"}
- {"action":"wander"}
- {"action":"chat","message":"<short text>"}
- {"action":"done","message":"<summary>"}`;

      try {
        const res = await callLLM({ provider, apiKey, baseUrl, model, budgetUsd, prompt });
        activeModel = res.model;
        pushLog(`Action: ${JSON.stringify(res.parsed)}`);
        lastResult = await executeAction(bot, mcData, res.parsed);
        history.push(`${JSON.stringify(res.parsed)} -> ${lastResult}`);
        pushLog(`Result: ${lastResult}`);
        if (lastResult === 'DONE') {
          botStatus = 'done';
          botRunning = false;
          break;
        }
      } catch (err) {
        lastResult = `Error: ${err.message}`;
        pushLog(`Error: ${err.message}`);
        await sleep(3000);
      }
      await sleep(1000);
    }
  });

  bot.on('chat', (user, msg) => {
    if (user === bot.username) return;
    pushLog(`[CHAT] <${user}> ${msg}`);
  });
  bot.on('kicked', (r) => { pushLog(`Kicked: ${r}`); botStatus = 'error'; botRunning = false; });
  bot.on('error', (e) => { pushLog(`Error: ${e.message}`); botStatus = 'error'; });
  bot.on('end', (r) => { pushLog(`Disconnected: ${r}`); if (botRunning) botStatus = 'idle'; botRunning = false; });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === '/api/providers' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(PROVIDER_DEFAULTS));
    return;
  }

  if (url.pathname === '/api/status' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: botStatus, model: activeModel, position: lastPosition, health: lastHealth, food: lastFood, inventory: lastInventory, logs: logs.slice(-60) }));
    return;
  }

  if (url.pathname === '/api/start' && req.method === 'POST') {
    try {
      const cfg = await readBody(req);
      startBot(cfg);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, model: activeModel }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }

  if (url.pathname === '/api/stop' && req.method === 'POST') {
    stopBot();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // Serve static GUI
  const filePath = path.join(PUBLIC_DIR, url.pathname === '/' ? 'index.html' : url.pathname);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath);
    const mime = ext === '.html' ? 'text/html' : ext === '.css' ? 'text/css' : ext === '.js' ? 'application/javascript' : 'text/plain';
    res.writeHead(200, { 'Content-Type': mime });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`AI Minecraft Bot GUI running at http://localhost:${PORT}`);
});
