'use strict';
// Optional: regenerates the Android launcher icons from public/icon.svg. Needs Playwright (npx playwright install chromium).
// The generated PNGs are committed, so a normal build does not need this.
const fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const res = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'res');
const svg = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'icon.svg'), 'utf8');
const logo = (extra) => svg.replace('<rect width="512" height="512" rx="112" fill="#050806"/>', extra || '');   // hexagon + D only
const DENS = { mdpi: [48, 108], hdpi: [72, 162], xhdpi: [96, 216], xxhdpi: [144, 324], xxxhdpi: [192, 432] };
(async () => {
  const b = await chromium.launch(); const page = await b.newPage();
  const shot = async (html, size, file) => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent('<style>html,body{margin:0;background:transparent}svg{display:block}</style>' + html);
    await page.screenshot({ path: file, omitBackground: true });
  };
  for (const [d, [legacy, adaptive]] of Object.entries(DENS)) {
    const dir = path.join(res, 'mipmap-' + d);
    const full = svg.replace('<svg ', `<svg width="${legacy}" height="${legacy}" `);
    await shot(full, legacy, path.join(dir, 'ic_launcher.png'));
    const round = `<svg xmlns="http://www.w3.org/2000/svg" width="${legacy}" height="${legacy}" viewBox="0 0 512 512"><circle cx="256" cy="256" r="256" fill="#050806"/><g transform="translate(256 256) scale(.78) translate(-256 -256)">${logo().replace(/^<svg[^>]*>/, '').replace('</svg>', '')}</g></svg>`;
    await shot(round, legacy, path.join(dir, 'ic_launcher_round.png'));
    // adaptive foreground: the logo sits inside the central 60% so no launcher mask can cut it
    const fg = `<svg xmlns="http://www.w3.org/2000/svg" width="${adaptive}" height="${adaptive}" viewBox="0 0 512 512"><g transform="translate(256 256) scale(.6) translate(-256 -256)">${logo().replace(/^<svg[^>]*>/, '').replace('</svg>', '')}</g></svg>`;
    await shot(fg, adaptive, path.join(dir, 'ic_launcher_foreground.png'));
  }
  await b.close(); console.log('icons written');
})();
