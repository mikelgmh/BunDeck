// Generates all app icons from assets/bundeck.svg (canonical asset).
// Usage: cd web && node ../scripts/gen-icons.cjs   (sharp lives in web/node_modules)
const fs = require('fs');
const path = require('path');

(async () => {
  const root = path.join(__dirname, '..');
  const sharp = require(path.join(root, 'web', 'node_modules', 'sharp'));
  const pngToIco = require(path.join(root, 'node_modules', 'png-to-ico'));
  const svg = fs.readFileSync(path.join(root, 'assets/bundeck.svg'));
  const sizes = [16, 32, 48, 180, 256, 512];
  const pngs = {};
  for (const s of sizes) {
    pngs[s] = await sharp(svg, { density: 1024 })
      .resize(s, s, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();
    fs.writeFileSync(path.join(root, `assets/bundeck-${s}.png`), pngs[s]);
  }
  // Tray (electrobun + web): 32px with transparent background
  fs.writeFileSync(path.join(root, 'assets/tray.png'), pngs[32]);

  // Web: Astro serves web/public/* at the root
  const pub = path.join(root, 'web', 'public');
  fs.mkdirSync(pub, { recursive: true });
  fs.copyFileSync(path.join(root, 'assets/bundeck.svg'), path.join(pub, 'favicon.svg'));
  fs.copyFileSync(path.join(root, 'assets/bundeck.svg'), path.join(pub, 'bundeck.svg'));
  fs.writeFileSync(path.join(pub, 'tray.png'), pngs[32]);
  fs.writeFileSync(path.join(pub, 'apple-touch-icon.png'), pngs[180]);
  fs.writeFileSync(path.join(pub, 'favicon-32.png'), pngs[32]);

  // Multi-size ICO for Windows (electrobun taskbar + installer).
  // Only 16/32/48: the 256 entry is stored as an uncompressed BMP (~260KB)
  // and adds nothing to taskbar/tray/installer.
  const ico = await pngToIco([pngs[16], pngs[32], pngs[48]]);
  fs.writeFileSync(path.join(root, 'icon.ico'), ico);
  fs.writeFileSync(path.join(root, 'assets/icon.ico'), ico);

  console.log('icons ok');
})().catch((e) => { console.error(e); process.exit(1); });
