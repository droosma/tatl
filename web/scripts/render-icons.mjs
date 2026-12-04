// Renders the PNG icons from the SVG masters. Run: npm run icons --prefix web
import { chromium } from 'playwright';
import { readFile, writeFile } from 'node:fs/promises';

const icons = new URL('../icons/', import.meta.url);
const jobs = [['icon.svg', 192, 'icon-192.png'], ['icon.svg', 512, 'icon-512.png'],
  ['icon-maskable.svg', 192, 'maskable-192.png'], ['icon-maskable.svg', 512, 'maskable-512.png'],
  ['icon-mono.svg', 192, 'mono-192.png'], ['icon-maskable.svg', 180, 'apple-touch-icon.png']];

const browser = await chromium.launch();
try {
  for (const [svg, size, out] of jobs) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    const markup = (await readFile(new URL(svg, icons), 'utf8')).replace('<svg ', `<svg width="${size}" height="${size}" `);
    await page.setContent(`<!doctype html><body style="margin:0;overflow:hidden">${markup}</body>`);
    await writeFile(new URL(out, icons), await page.screenshot({ omitBackground: true }));
    await page.close();
  }
} finally {
  await browser.close();
}
