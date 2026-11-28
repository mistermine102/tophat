// The installable app's icons (public/icons, listed in public/manifest.webmanifest), rendered from public/favicon.svg
// (the top hat) on the page colour in Playwright Chromium. Run after changing the favicon, and commit the PNGs:
//   npx tsx client/scripts/make-icons.ts
// `any` icons: the hat fills ~70% of the square. Maskable (Android crops it to a circle / squircle): ~56%, inside the
// 80% safe zone. Every icon is opaque: iOS puts black behind a transparent apple-touch-icon.
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const pub = join(dirname(dirname(fileURLToPath(import.meta.url))), 'public');
const BG = '#f6eedd';
const ICONS = [
  { file: 'icon-192.png', size: 192, hat: 0.7 },
  { file: 'icon-512.png', size: 512, hat: 0.7 },
  { file: 'icon-maskable-512.png', size: 512, hat: 0.56 },
  { file: 'apple-touch-icon.png', size: 180, hat: 0.7 },
];

const svg = readFileSync(join(pub, 'favicon.svg'), 'utf8');
const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
mkdirSync(join(pub, 'icons'), { recursive: true });

const browser = await chromium.launch();
try {
  for (const { file, size, hat } of ICONS) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    const px = Math.round(size * hat);
    await page.setContent(
      `<body style="margin:0;width:${size}px;height:${size}px;background:${BG};display:grid;place-items:center">` +
        `<img src="${src}" width="${px}" height="${px}"></body>`,
    );
    await page.screenshot({ path: join(pub, 'icons', file) });
    await page.close();
    console.log(`public/icons/${file}`);
  }
} finally {
  await browser.close();
}
