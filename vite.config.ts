import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

// For user pages (<user>.github.io) use the domain root; for project pages use
// the repo slug. GITHUB_REPOSITORY is set by GitHub Actions (e.g. 'HyperRamzey/cik').
const repo = process.env.GITHUB_REPOSITORY; // 'owner/repo' or undefined locally
const slug = repo?.split('/')[1];
// User pages (<user>.github.io) deploy at the domain root, not under the slug.
const base = slug ? (slug.toLowerCase().endsWith('.github.io') ? '/' : `/${slug}/`) : './';

/** One build id for the whole deploy: stamped into index.html (meta tag), the
 *  emitted sw.js cache name, and version.json. The inline build check in
 *  index.html compares its meta id with version.json on every load, so a
 *  visitor holding GitHub Pages' 600 s cached HTML reloads once through
 *  `?v=<build>` (a unique URL that defeats both the browser and Fastly
 *  caches); the service worker uses `?_b=<timestamp>` for the same reason.
 *  `sw.js` keeps its URL (a versioned filename creates the classic
 *  "update the SW to update the SW" trap); only its cache name changes. */
const BUILD_ID = (process.env.GITHUB_SHA ?? Date.now().toString(36)).slice(0, 12);

function buildStamp(): Plugin {
  let outDir = 'dist';
  return {
    name: 'xlam-build-stamp',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    transformIndexHtml(html) {
      return html.replaceAll('__BUILD_ID__', BUILD_ID);
    },
    closeBundle() {
      writeFileSync(
        join(outDir, 'version.json'),
        JSON.stringify({ build: BUILD_ID, built: new Date().toISOString() }),
      );
      try {
        const file = join(outDir, 'sw.js');
        const source = readFileSync(file, 'utf8');
        if (source.includes('__BUILD_ID__')) {
          writeFileSync(file, source.replaceAll('__BUILD_ID__', BUILD_ID));
        }
      } catch {
        // No sw.js in this build — nothing to stamp.
      }
    },
  };
}

export default defineConfig({
  base,
  plugins: [buildStamp()],
  build: {
    target: 'es2020',
    cssTarget: 'chrome100',
    assetsInlineLimit: 2048,
  },
});
