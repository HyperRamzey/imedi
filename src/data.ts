export interface ScriptDef {
  id: string;
  title: string;
  heading: string;
  description: string;
  changelogKey?: string;
  images?: string[];
}

export const SCRIPT_URL =
  "loadstring(game:HttpGet('https://raw.githubusercontent.com/Susibaka2754/apilatest/refs/heads/main/admhub-ou.lua'))()";

export function generateRandomLoadstring(): string {
  return SCRIPT_URL;
}

export const SCRIPTS: ScriptDef[] = [
  {
    id: 'auto-farm',
    title: 'Eclipse Hub - Adopt Me Autofarm',
    heading: 'eclipse hub - adopt me autofarm',
    description:
      "This script for Adopt Me will automatically farm for you, collecting cash and helping you get your dream pets faster than ever before. It's safe, efficient, and easy to use.",
    changelogKey: 'autofarm',
    images: [
      'scripts/eclipse-autofarm-1.webp',
      'scripts/eclipse-autofarm-2.webp',
      'scripts/yt-eclipse-hub-video.webp',
    ],
  },
  {
    id: 'pet-spawner-visual',
    title: 'Adopt Me - Pet Spawner (Visual)',
    heading: 'adopt me - pet spawner',
    description: 'Spawn and customise pets visually – no serverside.',
    changelogKey: 'pet-spawner',
    images: [
      'scripts/yt-pet-spawner-halloween.webp',
      'scripts/yt-pet-spawner-july.webp',
      'scripts/pet-spawner-1.webp',
    ],
  },
  {
    id: 'trade-checker',
    title: 'Adopt Me - Trade Value Checker',
    heading: 'adopt me - trade value checker',
    description: 'Check trade values instantly to avoid bad trades.',
    changelogKey: 'trade-checker',
    images: [
      'scripts/yt-trade-scam.webp',
      'scripts/yt-trade-scam-new.webp',
      'scripts/trade-checker-1.webp',
    ],
  },
  {
    id: 'trade-bypass',
    title: 'Adopt Me - Trade Bypass',
    heading: 'adopt me - trade bypass',
    description: 'Bypass trade restrictions effortlessly.',
    changelogKey: 'trade-bypass',
    images: [
      'scripts/yt-trade-scam.webp',
      'scripts/trade-bypass-1.webp',
    ],
  },
  {
    id: 'food-money',
    title: 'Adopt Me - Food Money Exploit',
    heading: 'adopt me - food money exploit',
    description: 'Exploit food mechanics to earn cash quickly.',
    changelogKey: 'food-money',
    images: [
      'scripts/yt-adoptme-event.webp',
      'scripts/food-money-1.webp',
    ],
  },
  {
    id: 'fps-boost',
    title: 'Adopt Me - FPS Boost & Unlock, Better Graphics, Shaders',
    heading: 'adopt me fps boost & unlock, better graphics, shaders',
    description:
      'Boost your FPS, unlock better graphics and add beautiful shaders to enhance your Adopt Me gaming experience.',
    changelogKey: 'fps-boost',
    images: [
      'scripts/yt-fps-unlock.webp',
      'scripts/yt-fps-unlock2.webp',
    ],
  },
  {
    id: 'axonic-keyless',
    title: 'Adopt Me - Axonic Keyless Hub',
    heading: 'adopt me axonic keyless hub',
    description:
      'Axonic Keyless Hub for Adopt Me — auto-farm, keyless pet collection, and smart task automation in one clean interface.',
    changelogKey: 'axonic-keyless',
    images: [
      'scripts/yt-atherhub.webp',
      'scripts/yt-keyless-script.webp',
      'scripts/axonic-1.webp',
    ],
  },
  {
    id: 'snowy-hub',
    title: 'Adopt Me - Snowy Hub Autofarm',
    heading: 'adopt me snowy hub autofarm',
    description:
      'Snowy Hub delivers full auto-farm for Adopt Me — pet collection, cash farming, and daily tasks automated.',
    changelogKey: 'snowy-hub',
    images: [
      'scripts/yt-eclipse-showcase.webp',
      'scripts/snowy-1.webp',
      'scripts/snowy-2.webp',
    ],
  },
  {
    id: 'forge-hub',
    title: 'Adopt Me - Forge Hub Full Tasks',
    heading: 'adopt me forge hub full tasks',
    description:
      'Forge Hub covers every Adopt Me task — auto-farm, pet collection, obby completion, and more in a single script.',
    changelogKey: 'forge-hub',
    images: [
      'scripts/yt-adoptme-event.webp',
      'scripts/forge-1.webp',
      'scripts/forge-2.webp',
    ],
  },
  {
    id: 'dp-hub',
    title: 'Adopt Me - DP Hub House Clone',
    heading: 'adopt me dp hub house clone',
    description:
      'DP Hub clones the Adopt Me house system — auto-feed, auto-farm, and pet management all in one.',
    changelogKey: 'dp-hub',
    images: [
      'scripts/yt-pet-spawner-halloween.webp',
      'scripts/dp-hub-1.webp',
    ],
  },
];

export interface ChangelogEntry {
  date: string;
  changes: string;
}

const CHANGELOGS: Record<string, ChangelogEntry[]> = {
  'pet-spawner': [
    { date: '2025-03-14', changes: '🆕 First public build: spawn any owned pet locally and dress it with a quick color picker.' },
    { date: '2025-04-22', changes: '✨ Added neon and pastel recolor presets, plus a size slider for oversized showcase pets.' },
    { date: '2025-06-08', changes: '🎨 Menu redesigned into a scrollable pet grid with thumbnails and instant search.' },
    { date: '2025-08-19', changes: '🐛 Fixed pets reverting to default colors after respawn; presets now persist for the session.' },
    { date: '2025-11-03', changes: '📱 Android executor fix: the grid no longer clips on small screens and taps register reliably.' },
    { date: '2026-02-17', changes: '💾 Added named loadout slots so favorite pet looks can be saved and restored in one tap.' },
    { date: '2026-05-29', changes: '⚡ Cached model data on first spawn, cutting repeat-spawn lag roughly in half.' },
    { date: '2026-09-14', changes: '🛠️ Compatibility pass for the pet update: corrected renamed models and missing accessories.' },
    { date: '2026-12-11', changes: '🆕 Added the newest legendary and mega pet models to the spawner library, all client-side only.' },
  ],
  autofarm: [
    { date: '2025-02-11', changes: '🆕 Eclipse Hub v1 released: hands-free cash farming with a simple on/off toggle.' },
    { date: '2025-03-27', changes: '✨ Added auto-collect for nearby pets and a task queue that cycles money-making jobs.' },
    { date: '2025-05-16', changes: '🛠️ Patched after the map reshuffle: waypoints and task targets updated to new locations.' },
    { date: '2025-07-30', changes: '⚡ Rewrote the movement loop, roughly doubling cash earned per hour on low-end devices.' },
    { date: '2025-10-12', changes: '💾 Config saving added: toggle states, task order and walk speed persist between sessions.' },
    { date: '2026-01-24', changes: '🐛 Fixed the farm stalling after a disconnect; the loop now resumes when the server returns.' },
    { date: '2026-04-18', changes: '📱 Mobile UI pass: bigger toggle targets and a compact overlay for small screens.' },
    { date: '2026-08-07', changes: '🔄 Auto-rejoin added so farming continues across server restarts without manual input.' },
    { date: '2026-11-21', changes: '🚀 Reworked pet collection to grab event pets and report inventory counts in the overlay.' },
    { date: '2026-12-11', changes: '🛡️ Anti-AFK hardening plus a stability pass; the farm now runs clean for hours unattended.' },
  ],
  'trade-checker': [
    { date: '2025-04-02', changes: '🆕 Trade Value Checker launched: instant value readout for both sides of any open trade.' },
    { date: '2025-05-21', changes: '✨ Added a fairness bar that flags lopsided offers before you hit accept.' },
    { date: '2025-07-09', changes: '🔄 Value database moved to a remote feed so prices update without a new script build.' },
    { date: '2025-09-25', changes: '🐛 Fixed miscounting for neon and mega variants in bundled trades.' },
    { date: '2025-12-14', changes: '🎨 Reworked the trade window overlay with clearer win/loss coloring and item icons.' },
    { date: '2026-03-06', changes: '💾 Added a watchlist so you can track the value of pets you are hunting.' },
    { date: '2026-06-19', changes: '⚡ Optimized lookups for large inventories; trades with 20+ items no longer stutter.' },
    { date: '2026-09-02', changes: '🛠️ Rebuilt the parser for the new trade UI after the game interface update.' },
    { date: '2026-12-11', changes: '🔄 Refreshed the full value database with the latest demand shifts and new pet entries.' },
  ],
  'trade-bypass': [
    { date: '2025-04-15', changes: '🆕 Released a trade-window helper that unlocks greyed-out item slots in the interface.' },
    { date: '2025-06-03', changes: '🔧 Fixed the helper dropping out when the trade window was reopened quickly.' },
    { date: '2025-08-12', changes: '🛡️ Added a safety check so the script disables itself if the game patches the window.' },
    { date: '2025-10-28', changes: '📱 Compatibility fix for mobile executors where the trade buttons sit off-screen.' },
    { date: '2026-01-16', changes: '✨ Added a lock toggle that keeps the helper paused until you explicitly enable it.' },
    { date: '2026-04-09', changes: '🐛 Fixed duplicate item stacking in the trade list after switching servers.' },
    { date: '2026-07-22', changes: '⚡ Reduced per-frame work so the helper does not affect trade-window framerate.' },
    { date: '2026-10-05', changes: '🛠️ Updated for the revised trade limits; the helper now re-reads restrictions each session.' },
    { date: '2026-12-11', changes: '🔄 Compatibility refresh for the latest trade update, with a clearer status readout.' },
  ],
  'food-money': [
    { date: '2025-05-06', changes: '🆕 Food Money released: converts ordinary food purchases into a steady cash loop.' },
    { date: '2025-06-24', changes: '✨ Added a batch mode that buys, uses and repeats without manual clicks.' },
    { date: '2025-09-11', changes: '🐛 Fixed the loop overspending when the cash balance ran low.' },
    { date: '2025-11-29', changes: '⚡ Sped up the buy-use cycle and added a configurable delay for slower devices.' },
    { date: '2026-02-08', changes: '🛠️ Patched food prices and item names after the kitchen update.' },
    { date: '2026-05-17', changes: '💾 Settings now save per account: batch size, delay and auto-stop threshold.' },
    { date: '2026-08-26', changes: '📱 Fixed the overlay hiding behind the in-game shop on phones.' },
    { date: '2026-11-13', changes: '🔄 Added auto-stop at a target cash amount and a session profit readout.' },
    { date: '2026-12-11', changes: '🚀 Reworked the profit estimator and stabilized the loop after the latest food update.' },
  ],
  'fps-boost': [
    { date: '2025-03-08', changes: '🆕 FPS Boost released: trims particles and shadows for a smoother frame rate.' },
    { date: '2025-04-30', changes: '✨ Added graphics unlock sliders for render distance, texture quality and lighting.' },
    { date: '2025-07-17', changes: '🎨 Shader pack support: bloom, color grading and a lightweight cartoon preset.' },
    { date: '2025-09-08', changes: '⚡ Auto quality mode that steps settings down when frame rate drops below a target.' },
    { date: '2025-12-02', changes: '📱 Mobile preset tuned for low-end Android devices, with a one-tap reset.' },
    { date: '2026-03-19', changes: '🐛 Fixed shaders washing out the sky after the lighting rework.' },
    { date: '2026-06-11', changes: '💾 Presets now save and can be exported as a short shareable settings string.' },
    { date: '2026-09-27', changes: '🖥️ Added an on-screen FPS graph and a quick toggle hotkey for PC executors.' },
    { date: '2026-12-11', changes: '✨ New Cinematic and Max FPS presets pair fresh shader tones with tuned quality levels.' },
  ],
  'axonic-keyless': [
    { date: '2025-06-12', changes: '🆕 Axonic Keyless launched: no key prompt, straight into the auto-farm menu.' },
    { date: '2025-07-28', changes: '✨ Added pet collection and a task automation queue for daily objectives.' },
    { date: '2025-09-19', changes: '🛠️ Patched after the task update; objective names now read dynamically.' },
    { date: '2025-11-23', changes: '⚡ Rewrote the farm loop for lower CPU use and smoother movement.' },
    { date: '2026-02-14', changes: '💾 Added config profiles so different accounts keep their own farm settings.' },
    { date: '2026-05-08', changes: '🐛 Fixed the queue jamming when a task target was already completed.' },
    { date: '2026-08-15', changes: '📱 Compact mobile menu with large toggles and a draggable status bar.' },
    { date: '2026-10-30', changes: '🔄 Auto-rejoin and anti-AFK added; the farm survives kicks and idle timeouts.' },
    { date: '2026-12-11', changes: '🚀 Speed pass on pet collection plus a rebuilt task list for the current rotation.' },
  ],
  'snowy-hub': [
    { date: '2025-07-05', changes: '🆕 Snowy Hub released: cash farming and pet collection in one winter-themed menu.' },
    { date: '2025-08-21', changes: '✨ Added a daily task runner that clears login rewards and simple objectives.' },
    { date: '2025-10-16', changes: '🐛 Fixed pet collection skipping rare spawns during crowded servers.' },
    { date: '2025-12-27', changes: '⚡ Movement and interaction loop optimized; battery drain noticeably lower on phones.' },
    { date: '2026-03-12', changes: '💾 Config saving added for task order, farm route and collect radius.' },
    { date: '2026-06-02', changes: '🛠️ Updated route waypoints for the redesigned map and new shop locations.' },
    { date: '2026-08-19', changes: '📱 iOS executor compatibility pass; the menu no longer freezes on open.' },
    { date: '2026-11-06', changes: '🔄 Added auto-rejoin and a session timer with collected-pet totals.' },
    { date: '2026-12-11', changes: '✨ New daily task entries added and the collection radius now adapts to server lag.' },
  ],
  'forge-hub': [
    { date: '2025-05-24', changes: '🆕 Forge Hub released: auto-farm plus a guided obby runner in one menu.' },
    { date: '2025-07-11', changes: '✨ Added automatic obby completion with checkpoint recovery after a fall.' },
    { date: '2025-09-03', changes: '🛠️ Fixed checkpoints shifting after the obby course was redesigned.' },
    { date: '2025-11-18', changes: '⚡ Farm loop rewritten for steadier FPS and fewer missed interactions.' },
    { date: '2026-01-29', changes: '🐛 Fixed pet collection getting stuck on pets behind locked doors.' },
    { date: '2026-04-26', changes: '💾 Added config saving for obby speed, farm route and collection toggles.' },
    { date: '2026-07-14', changes: '📱 Redesigned menu for phones with a collapsible panel and bigger buttons.' },
    { date: '2026-10-21', changes: '🔄 Auto-rejoin and anti-AFK support added for long unattended sessions.' },
    { date: '2026-12-11', changes: '🚀 Obby runner rebuilt for the new course layout, with a fall-recovery speed boost.' },
  ],
  'dp-hub': [
    { date: '2025-08-09', changes: '🆕 DP Hub released: house cloning, auto-feed and pet management in one panel.' },
    { date: '2025-09-26', changes: '✨ Added auto-farm for cash alongside automatic feeding and pet happiness care.' },
    { date: '2025-11-12', changes: '🐛 Fixed cloned houses dropping furniture after a server hop.' },
    { date: '2026-01-07', changes: '🏠 House cloning sped up with a progress bar and a one-click reapply option.' },
    { date: '2026-03-25', changes: '💾 Saved layouts so favorite house builds can be cloned again instantly.' },
    { date: '2026-06-08', changes: '🛠️ Updated for the housing update: new furniture IDs and room limits.' },
    { date: '2026-08-30', changes: '📱 Mobile layout pass with a compact control dock for touch screens.' },
    { date: '2026-10-17', changes: '🔄 Auto-feed now restocks food and resumes after reconnects without input.' },
    { date: '2026-12-11', changes: '🏠 Added the newest house layouts to the clone library, with room-preset support.' },
  ],
};

export function getChangelog(scriptId: string | undefined): ChangelogEntry[] {
  return (scriptId && CHANGELOGS[scriptId]) || [];
}
