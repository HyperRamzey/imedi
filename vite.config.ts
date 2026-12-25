import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { transformSync } from 'esbuild';
import { defineConfig, type Plugin } from 'vite';

// For user pages (<user>.github.io) use the domain root; for project pages use
// the repo slug. GITHUB_REPOSITORY is set by GitHub Actions (e.g. 'HyperRamzey/cik').
function resolveBase(repository: string | undefined): string {
  const slug = repository?.split('/')[1];
  if (!slug) return './';
  if (slug.toLowerCase().endsWith('.github.io')) return '/';
  return `/${slug}/`;
}

const base = resolveBase(process.env.GITHUB_REPOSITORY);
const manifestId = base.startsWith('/') ? base : '/';
const fontBase = base === './' ? '' : base;

/** One build id for the whole deploy: stamped into index.html (meta tag), the
 *  emitted sw.js cache name, and version.json. The inline build check in
 *  index.html compares its meta id with version.json on every load, so a
 *  visitor holding GitHub Pages' 600 s cached HTML reloads once through
 *  `?v=<build>` (a unique URL that defeats both the browser and Fastly
 *  caches); the service worker uses `?_b=<timestamp>` for the same reason.
 *  `sw.js` keeps its URL (a versioned filename creates the classic
 *  "update the SW to update the SW" trap); only its cache name changes. */
const BUILD_ID = (process.env.GITHUB_SHA ?? Date.now().toString(36)).slice(0, 12);

interface WebManifest {
  id?: string;
}

function stampManifest(manifestPath: string): void {
  let manifest: WebManifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as WebManifest;
  } catch (err) {
    throw new Error(`Failed to read or parse ${manifestPath}`, { cause: err });
  }
  manifest.id = manifestId;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

function minifyInlineFreshnessScript(html: string): string {
  let minified = false;
  return html.replace(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/gi,
    (full, attrs: string, body: string) => {
      if (minified || /\b(?:type|src)\s*=/i.test(attrs)) return full;
      minified = true;
      const { code } = transformSync(body, {
        loader: 'js',
        minify: true,
        target: 'es2020',
      });
      return `<script${attrs}>${code.trim()}</script>`;
    },
  );
}

function resolveOutRelPath(href: string): string {
  if (href.startsWith('./')) return href.slice(2);
  if (base.startsWith('/') && href.startsWith(base)) return href.slice(base.length);
  return href.replace(/^\/+/, '');
}

function inlineBuiltStylesheet(outDir: string): void {
  const indexPath = join(outDir, 'index.html');
  const html = readFileSync(indexPath, 'utf8');
  const removedCss = new Set<string>();
  let inlinedCount = 0;

  const updated = html.replace(/<link\b[^>]*>/gi, (tag: string) => {
    if (!/\brel\s*=\s*["']stylesheet["']/i.test(tag)) return tag;
    const hrefMatch = /\bhref\s*=\s*["']([^"']*assets\/[^"']+\.css)["']/i.exec(tag);
    if (!hrefMatch) return tag;

    const cssPath = join(outDir, resolveOutRelPath(hrefMatch[1]));
    const cssSource = readFileSync(cssPath, 'utf8');
    // Built CSS lived under assets/, so relative base ('./') emitted ../fonts/.
    // Rewrite ../fonts/ to the page-level fonts path before inlining into index.html.
    const inlinedCss = cssSource
      .replace(/url\(\s*(['"]?)\.\.\/fonts\//g, `url($1${fontBase}fonts/`)
      .trim();

    inlinedCount += 1;
    removedCss.add(cssPath);
    return `<style>${inlinedCss}</style>`;
  });

  if (inlinedCount === 0) {
    throw new Error(`Expected built stylesheet <link> in ${indexPath}`);
  }

  writeFileSync(indexPath, updated);
  for (const cssPath of removedCss) {
    unlinkSync(cssPath);
  }
}

function buildStamp(): Plugin {
  let outDir = 'dist';
  return {
    name: 'xlam-build-stamp',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    transformIndexHtml(html) {
      return minifyInlineFreshnessScript(html.replaceAll('__BUILD_ID__', BUILD_ID));
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ build: BUILD_ID, built: new Date().toISOString() }),
      });
    },
    writeBundle() {
      const swPath = join(outDir, 'sw.js');
      const swSource = readFileSync(swPath, 'utf8');
      if (!swSource.includes('__BUILD_ID__')) {
        throw new Error(`Expected __BUILD_ID__ placeholder in ${swPath}`);
      }
      const stampedSw = swSource.replaceAll('__BUILD_ID__', BUILD_ID);
      if (stampedSw.includes('__BUILD_ID__')) {
        throw new Error(`Unstamped __BUILD_ID__ placeholder remained in ${swPath}`);
      }
      const { code: minifiedSw } = transformSync(stampedSw, {
        loader: 'js',
        minify: true,
        target: 'es2020',
      });
      writeFileSync(swPath, minifiedSw);
      stampManifest(join(outDir, 'manifest.webmanifest'));
      inlineBuiltStylesheet(outDir);
    },
  };
}

export default defineConfig({
  base,
  plugins: [buildStamp()],
  esbuild: {
    pure: ['log', 'logWarn', 'logError'],
  },
  build: {
    target: 'es2020',
    cssTarget: 'chrome100',
    assetsInlineLimit: 2048,
  },
});
