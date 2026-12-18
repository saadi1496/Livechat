// Render the VYRO logo into PWA / app icon PNG files.  Usage: node scripts/gen-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const root = path.resolve(import.meta.dirname, '..');
const svg = fs.readFileSync(path.join(root, 'client/public/logo.svg'));
const out = path.join(root, 'client/public');
fs.mkdirSync(path.join(out, 'icons'), { recursive: true });

async function render(size, file, { maskable = false } = {}) {
  let img = sharp(svg, { density: 384 }).resize(size, size);
  if (maskable) {
    // full-bleed gradient background with the mark inside the 80% safe zone
    const inner = Math.round(size * 0.78);
    const mark = await sharp(svg, { density: 384 }).resize(inner, inner).png().toBuffer();
    const bg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6D5DFF"/><stop offset="0.55" stop-color="#4E7BFF"/><stop offset="1" stop-color="#16C7C1"/></linearGradient></defs><rect width="${size}" height="${size}" fill="url(#g)"/></svg>`);
    const pad = Math.round((size - inner) / 2);
    img = sharp(bg).composite([{ input: mark, top: pad, left: pad }]);
  }
  await img.png().toFile(path.join(out, file));
  console.log('wrote', file);
}

await render(192, 'icons/icon-192.png');
await render(512, 'icons/icon-512.png');
await render(180, 'icons/apple-touch-icon.png');
await render(512, 'icons/maskable-512.png', { maskable: true });
