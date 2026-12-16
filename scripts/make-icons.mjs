// Render web/public/icon.svg to the PNG sizes Android's home screen wants.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const pub = path.join(import.meta.dirname, '..', 'web', 'public');
const svg = fs.readFileSync(path.join(pub, 'icon.svg'), 'utf8');
const exe = process.env.SKETCHPAD_CHROMIUM;
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
for (const size of [192, 512]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>body{margin:0}svg{width:${size}px;height:${size}px;display:block}</style>${svg}`);
  await page.screenshot({ path: path.join(pub, `icon-${size}.png`), omitBackground: true });
  await page.close();
}
await browser.close();
