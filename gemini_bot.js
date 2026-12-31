const fs = require('fs');
const path = require('path');
const mineflayer = require('mineflayer');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const mcDataLoader = require('minecraft-data');
const { Vec3 } = require('vec3');

// Load .env if present (simple parser, no extra dependency)
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) {
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim();
      if (!process.env[k]) process.env[k] = v;
    }
  }
}

const API_KEY = process.env.AI_ROUTER_API_KEY || process.env.GEMINI_API_KEY;
if (!API_KEY) {
  console.error('Missing AI_ROUTER_API_KEY / GEMINI_API_KEY in minecraft-bot/.env');
  process.exit(1);
}

const USE_OPENAI_ROUTER = Boolean(process.env.AI_ROUTER_API_KEY);
const BASE_URL = (process.env.AI_ROUTER_BASE_URL || 'https://api.airouter.ai/v1').replace(/\/$/, '');
const MODEL = process.env.AI_ROUTER_MODEL || process.env.GEMINI_MODEL || 'google/gemini-2.5-flash';
const HOST = process.env.MC_HOST || 'The_Deadly_Duo.aternos.me';
const PORT = parseInt(process.env.MC_PORT || '47349', 10);
const USERNAME = process.env.MC_USER || 'AIBot';
const VERSION = process.env.MC_VERSION || '1.21.4';
const GOAL = process.env.MC_GOAL || 'Craft and equip full iron armor (iron_helmet, iron_chestplate, iron_leggings, iron_boots) from scratch.';

console.log(`Connecting to ${HOST}:${PORT} as ${USERNAME} (v${VERSION}) using ${MODEL}...`);

const bot = mineflayer.createBot({
  host: HOST,
  port: PORT,
  username: USERNAME,
  auth: 'offline',
  version: VERSION,
});

bot.loadPlugin(pathfinder);

let mcData = null;
let defaultMove = null;
let lastResult = 'Just spawned.';
const history = [];

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getInventorySummary() {
  const counts = {};
  for (const item of bot.inventory.items()) {
    counts[item.name] = (counts[item.name] || 0) + item.count;
  }
  return counts;
}

function getNearbyBlocks() {
  const interesting = [
    'oak_log', 'birch_log', 'spruce_log', 'cherry_log', 'acacia_log', 'dark_oak_log', 'jungle_log',
    'stone', 'cobblestone', 'coal_ore', 'deepslate_coal_ore',
    'iron_ore', 'deepslate_iron_ore', 'crafting_table', 'furnace',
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

async function askGemini(state) {
  const prompt = `You are controlling a Minecraft Java bot (Mineflayer).
Goal: ${GOAL}

Current state:
${JSON.stringify(state, null, 2)}

Recent actions/results:
${history.slice(-6).join('\n')}

Respond with ONLY a valid JSON object (no markdown fences) picking the single best next action:
- {"action":"mine","block":"<block_name>","count":1}  (mines nearest matching block; equip best pickaxe first automatically for stone/ore)
- {"action":"craft","item":"<item_name>","count":1}   (crafts item; uses nearby crafting_table if available)
- {"action":"place","item":"<item_name>"}             (places crafting_table or furnace near bot)
- {"action":"equip","item":"<item_name>","slot":"hand|head|torso|legs|feet"}
- {"action":"smelt","input":"raw_iron","fuel":"coal|cherry_planks|oak_planks"}
- {"action":"wander"}                                  (move randomly ~12 blocks to explore)
- {"action":"chat","message":"<short text>"}
- {"action":"done","message":"<summary>"}`;

  let text;
  if (USE_OPENAI_ROUTER) {
    const res = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.2,
        response_format: { type: 'json_object' },
      }),
    });
    if (!res.ok) {
      throw new Error(`AI Router API ${res.status}: ${await res.text()}`);
    }
    const data = await res.json();
    text = data.choices?.[0]?.message?.content;
  } else {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${API_KEY}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
      }),
    });
    if (!res.ok) {
      throw new Error(`Gemini API ${res.status}: ${await res.text()}`);
    }
    const data = await res.json();
    text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  }
  if (!text) throw new Error('Empty response from LLM');
  return JSON.parse(text.replace(/^```json\s*|\s*```$/g, '').trim());
}

async function equipBestPickaxe() {
  const order = ['diamond_pickaxe', 'iron_pickaxe', 'stone_pickaxe', 'wooden_pickaxe'];
  for (const name of order) {
    const item = bot.inventory.items().find((i) => i.name === name);
    if (item) {
      await bot.equip(item, 'hand');
      return name;
    }
  }
  return null;
}

async function placeNear(itemName) {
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

async function executeAction(act) {
  console.log('[GEMINI ACTION]', JSON.stringify(act));
  try {
    if (act.action === 'mine') {
      const info = mcData.blocksByName[act.block];
      if (!info) return `Unknown block: ${act.block}`;
      const block = bot.findBlock({ matching: info.id, maxDistance: 48 });
      if (!block) return `No ${act.block} within 48 blocks.`;
      await bot.pathfinder.goto(new goals.GoalNear(block.position.x, block.position.y, block.position.z, 2));
      if (act.block.includes('stone') || act.block.includes('ore')) {
        const pic = await equipBestPickaxe();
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

    if (act.action === 'place') {
      return await placeNear(act.item);
    }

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

async function agentLoop() {
  while (true) {
    const pos = bot.entity.position.floored();
    const state = {
      position: { x: pos.x, y: pos.y, z: pos.z },
      health: Math.round(bot.health),
      food: Math.round(bot.food),
      inventory: getInventorySummary(),
      nearbyBlocks: getNearbyBlocks(),
      lastResult,
    };

    try {
      const action = await askGemini(state);
      lastResult = await executeAction(action);
      history.push(`${JSON.stringify(action)} -> ${lastResult}`);
      console.log(`[RESULT] ${lastResult}`);
      if (lastResult === 'DONE') break;
    } catch (err) {
      lastResult = `Error: ${err.message}`;
      console.error('[LOOP ERROR]', err.message);
      await sleep(3000);
    }
    await sleep(1000);
  }
}

bot.once('spawn', () => {
  mcData = mcDataLoader(bot.version);
  defaultMove = new Movements(bot);
  bot.pathfinder.setMovements(defaultMove);
  console.log(`Spawned at ${bot.entity.position.toString()}`);
  bot.chat('Gemini AI bot online!');
  agentLoop();
});

bot.on('chat', (username, message) => {
  if (username === bot.username) return;
  console.log(`[CHAT] <${username}> ${message}`);
});

bot.on('kicked', (reason) => console.log('Kicked:', reason));
bot.on('error', (err) => console.error('Error:', err));
bot.on('end', (reason) => console.log('Disconnected:', reason));
