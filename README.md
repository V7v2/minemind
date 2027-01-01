# MineMind

Autonomous AI Minecraft bot with a Koda-style local GUI, multi-provider LLM support, deterministic survival skills, and a milestone planner.

**Website:** https://minemind-bot.vercel.app

## Features
- **Local Web GUI (`localhost:3030`)** — 3-step setup deck with live telemetry, inventory chips, and activity log.
- **Bring Your Own Key** — Google Gemini, Anthropic Claude, OpenAI, OpenRouter, AI Router, and custom OpenAI-compatible endpoints (Ollama).
- **Budget-Aware Auto Model Selection** — automatically picks a model tier based on your budget (`$5`, `$15`, `$30+`).
- **Survival & Defense Skills (`skills.js`)** — `autoEat`, `autoArmor`, `autoCombat` (standard vanilla cooldown), `depositToChests`, and `state.json` persistence.
- **Milestone Planner & Mega Skills (`planner.js`, `skills_mega.js`)** — resumable goal milestones, safe `stripMine`, and `buildBeaconPyramid`.
- **Works with LAN & Servers** — join Aternos, Java servers, or singleplayer LAN worlds (`localhost` + LAN port).

## Quick Start
```bash
git clone https://github.com/V7v2/minemind.git
cd minemind
npm install
node server.js
# Open http://localhost:3030
```

Or download `minemind-v1.2.0.zip` from **Releases**.

## Credits & Acknowledgements
- Built with assistance from **Google Antigravity**
- Built on **Mineflayer** (PrismarineJS)
- **Minecraft** is a trademark of **Mojang AB** (this project is not affiliated with or endorsed by Mojang AB or Google).
