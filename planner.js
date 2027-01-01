/**
 * Milestone planner for long-horizon goals (e.g. full netherite beacon, diamond gear).
 * Keeps LLM calls rare and saves progress to state.json so restarts resume cleanly.
 */

const { loadState, saveState } = require('./skills');

const PRESET_PLANS = {
  netherite_beacon: [
    'Gather wood and craft basic stone tools',
    'Mine iron ore, smelt, and equip full iron armor + shield',
    'Mine diamonds at y=-59 for pickaxe, sword, and full diamond armor',
    'Build enchanting table + bookshelves and enchant diamond gear',
    'Build and light a Nether portal near base',
    'Gather 5,904 gold ingots and 5,904 ancient debris at y=15',
    'Smelt ancient debris into netherite scraps and craft 164 netherite blocks',
    'Collect 3 wither skeleton skulls and defeat the Wither for a Nether Star',
    'Craft the beacon and build the 4-tier pyramid near base',
  ],
  diamond_gear: [
    'Gather wood and craft basic stone tools',
    'Mine iron ore, smelt, and equip full iron armor',
    'Strip-mine at y=-59 for 29 diamonds (armor + pickaxe + sword)',
    'Craft and equip full diamond armor and tools',
  ],
  iron_armor: [
    'Gather wood, craft crafting table and wooden pickaxe',
    'Mine cobblestone and craft stone pickaxe + furnace',
    'Mine 24 iron ore, smelt ingots, craft and equip full iron armor',
  ],
};

function getOrCreatePlan(goal) {
  const state = loadState();
  const normalized = String(goal || '').toLowerCase();

  if (state.goal === goal && Array.isArray(state.milestones) && state.milestones.length > 0) {
    return state;
  }

  let steps;
  if (normalized.includes('netherite') && normalized.includes('beacon')) {
    steps = PRESET_PLANS.netherite_beacon;
  } else if (normalized.includes('diamond')) {
    steps = PRESET_PLANS.diamond_gear;
  } else if (normalized.includes('iron')) {
    steps = PRESET_PLANS.iron_armor;
  } else {
    steps = [goal || 'Complete the user goal safely'];
  }

  state.goal = goal;
  state.milestones = steps.map((title, idx) => ({
    id: idx + 1,
    title,
    done: false,
  }));
  saveState(state);
  return state;
}

function getCurrentMilestone(state) {
  return (state.milestones || []).find((m) => !m.done) || null;
}

function completeCurrentMilestone(state) {
  const current = getCurrentMilestone(state);
  if (current) {
    current.done = true;
    saveState(state);
  }
  return getCurrentMilestone(state);
}

module.exports = {
  PRESET_PLANS,
  getOrCreatePlan,
  getCurrentMilestone,
  completeCurrentMilestone,
};
