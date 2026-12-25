export type ScriptCategory = 'farming' | 'trade' | 'pets' | 'graphics';
export interface ScriptDef {
  id: string;
  title: string;
  description: string;
  category: ScriptCategory;
  changelogKey?: string;
  images?: string[];
}
export const SCRIPT_URL =
  "loadstring(game:HttpGet('https://raw.githubusercontent.com/Susibaka2754/apilatest/refs/heads/main/admhub-ou.lua'))()";

const IMAGE_DIMENSIONS: Readonly<Record<string, readonly [number, number]>> = {
  'scripts/axonic-1.webp': [480, 270],
  'scripts/dp-hub-1.webp': [480, 270],
  'scripts/eclipse-autofarm-1.webp': [800, 619],
  'scripts/eclipse-autofarm-2.webp': [800, 626],
  'scripts/food-money-1.webp': [480, 270],
  'scripts/forge-1.webp': [480, 270],
  'scripts/forge-2.webp': [480, 270],
  'scripts/pet-spawner-1.webp': [480, 270],
  'scripts/snowy-1.webp': [480, 270],
  'scripts/snowy-2.webp': [480, 270],
  'scripts/trade-bypass-1.webp': [480, 270],
  'scripts/trade-checker-1.webp': [480, 270],
  'scripts/yt-adoptme-event.webp': [800, 450],
  'scripts/yt-atherhub.webp': [800, 450],
  'scripts/yt-eclipse-hub-video.webp': [800, 450],
  'scripts/yt-eclipse-showcase.webp': [800, 450],
  'scripts/yt-fps-unlock.webp': [800, 450],
  'scripts/yt-fps-unlock2.webp': [800, 450],
  'scripts/yt-keyless-script.webp': [800, 450],
  'scripts/yt-pet-spawner-halloween.webp': [800, 450],
  'scripts/yt-pet-spawner-july.webp': [800, 450],
  'scripts/yt-trade-scam-new.webp': [800, 450],
  'scripts/yt-trade-scam.webp': [800, 450],
};

/** Exact intrinsic [width, height] for full-size WebP assets in public/scripts/. */
export function getImageDimensions(src: string): readonly [number, number] {
  return IMAGE_DIMENSIONS[src] ?? [800, 450];
}

export const SCRIPTS: ScriptDef[] = [
  {
    id: 'auto-farm',
    title: 'Eclipse Hub - Adopt Me Autofarm',
    description:
      "This script for Adopt Me will automatically farm for you, collecting cash and helping you get your dream pets faster than ever before. It's safe, efficient, and easy to use.",
    category: 'farming',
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
    description: 'Spawn and customise pets visually – no serverside.',
    category: 'pets',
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
    description: 'Check trade values instantly to avoid bad trades.',
    category: 'trade',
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
    description: 'Bypass trade restrictions effortlessly.',
    category: 'trade',
    changelogKey: 'trade-bypass',
    images: [
      'scripts/trade-bypass-1.webp',
      'scripts/yt-trade-scam.webp',
    ],
  },
  {
    id: 'food-money',
    title: 'Adopt Me - Food Money Exploit',
    description: 'Exploit food mechanics to earn cash quickly.',
    category: 'farming',
    changelogKey: 'food-money',
    images: [
      'scripts/yt-adoptme-event.webp',
      'scripts/food-money-1.webp',
    ],
  },
  {
    id: 'fps-boost',
    title: 'Adopt Me - FPS Boost & Unlock, Better Graphics, Shaders',
    description:
      'Boost your FPS, unlock better graphics and add beautiful shaders to enhance your Adopt Me gaming experience.',
    category: 'graphics',
    changelogKey: 'fps-boost',
    images: [
      'scripts/yt-fps-unlock.webp',
      'scripts/yt-fps-unlock2.webp',
    ],
  },
  {
    id: 'axonic-keyless',
    title: 'Adopt Me - Axonic Keyless Hub',
    description:
      'Axonic Keyless Hub for Adopt Me — auto-farm, keyless pet collection, and smart task automation in one clean interface.',
    category: 'farming',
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
    description:
      'Snowy Hub delivers full auto-farm for Adopt Me — pet collection, cash farming, and daily tasks automated.',
    category: 'farming',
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
    description:
      'Forge Hub covers every Adopt Me task — auto-farm, pet collection, obby completion, and more in a single script.',
    category: 'farming',
    changelogKey: 'forge-hub',
    images: [
      'scripts/forge-1.webp',
      'scripts/forge-2.webp',
      'scripts/yt-adoptme-event.webp',
    ],
  },
  {
    id: 'dp-hub',
    title: 'Adopt Me - DP Hub House Clone',
    description:
      'DP Hub clones the Adopt Me house system — auto-feed, auto-farm, and pet management all in one.',
    category: 'pets',
    changelogKey: 'dp-hub',
    images: [
      'scripts/dp-hub-1.webp',
      'scripts/yt-pet-spawner-halloween.webp',
    ],
  },
];

export interface ChangelogEntry {
  date: string;
  changes: string;
}

type ChangelogsModule = typeof import('./changelogs');

let cachedChangelogs: ChangelogsModule | null = null;
let changelogsPromise: Promise<ChangelogsModule> | null = null;

function fetchChangelogsModule(): Promise<ChangelogsModule> {
  if (cachedChangelogs) return Promise.resolve(cachedChangelogs);
  if (!changelogsPromise) {
    changelogsPromise = import('./changelogs')
      .then((mod) => {
        cachedChangelogs = mod;
        return mod;
      })
      .catch((err) => {
        changelogsPromise = null;
        throw err;
      });
  }
  return changelogsPromise;
}

export function isChangelogsLoaded(): boolean {
  return cachedChangelogs !== null;
}

export function getChangelog(scriptId: string | undefined): ChangelogEntry[] {
  return cachedChangelogs ? cachedChangelogs.getChangelogFromTable(scriptId) : [];
}

export async function loadChangelog(
  scriptId: string | undefined,
): Promise<ChangelogEntry[]> {
  const mod = await fetchChangelogsModule();
  return mod.getChangelogFromTable(scriptId);
}

export async function preloadChangelogs(): Promise<void> {
  await fetchChangelogsModule();
}
