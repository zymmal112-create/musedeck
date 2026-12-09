'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, nativeImage } = require('electron');

app.disableHardwareAcceleration();

function buildIco(buffers) {
  const count = buffers.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);
  const entries = Buffer.alloc(16 * count);
  let imageOffset = 6 + 16 * count;
  buffers.forEach((png, index) => {
    const size = [16, 32, 48, 64, 128, 256][index] || 256;
    const entry = index * 16;
    entries.writeUInt8(size === 256 ? 0 : size, entry);
    entries.writeUInt8(size === 256 ? 0 : size, entry + 1);
    entries.writeUInt8(0, entry + 2);
    entries.writeUInt8(0, entry + 3);
    entries.writeUInt16LE(1, entry + 4);
    entries.writeUInt16LE(32, entry + 6);
    entries.writeUInt32LE(png.length, entry + 8);
    entries.writeUInt32LE(imageOffset, entry + 12);
    imageOffset += png.length;
  });
  return Buffer.concat([header, entries, ...buffers]);
}

const html = `<!doctype html><html><body style="margin:0;background:transparent;overflow:hidden">
  <div style="width:256px;height:256px;border-radius:60px;position:relative;
    background:
      radial-gradient(130% 100% at 18% 0%, rgba(255,255,255,.55) 0%, rgba(255,255,255,0) 52%),
      linear-gradient(142deg,#a899ff 0%,#7c6cff 34%,#5b8cff 66%,#4cc9f0 100%);
    box-shadow: inset 0 2px 0 rgba(255,255,255,.45), inset 0 -18px 40px rgba(7,10,17,.18);">
    <div style="position:absolute;inset:0;border-radius:60px;box-shadow:inset 0 0 0 2px rgba(255,255,255,.22)"></div>
    <div style="position:absolute;inset:0;display:grid;place-items:center;color:#070a11;
      font-family:'Segoe UI Black','Arial Black','Microsoft YaHei UI',sans-serif;font-weight:900;
      font-size:144px;line-height:1;letter-spacing:-11px;transform:translate(-2px,-26px);
      text-shadow:0 2px 0 rgba(255,255,255,.35)">M</div>
    <div style="position:absolute;left:42px;right:42px;bottom:38px;height:10px;border-radius:999px;
      background:rgba(7,10,17,.78);box-shadow:0 8px 18px rgba(7,10,17,.25)"></div>
    <div style="position:absolute;left:78px;right:78px;bottom:64px;height:10px;border-radius:999px;
      background:rgba(7,10,17,.4)"></div>
  </div>
</body></html>`;

app.whenReady().then(async () => {
  const root = path.join(__dirname, '..');
  const buildDir = path.join(root, 'build');
  fs.mkdirSync(buildDir, { recursive: true });

  const win = new BrowserWindow({
    width: 256,
    height: 256,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: false },
  });
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  await new Promise((resolve) => setTimeout(resolve, 700));
  const image = await win.webContents.capturePage({ x: 0, y: 0, width: 256, height: 256 });
  const png = image.toPNG();
  if (!png.length) throw new Error('empty icon capture');

  fs.writeFileSync(path.join(buildDir, 'icon.png'), png);
  const sizes = [16, 32, 48, 64, 128, 256];
  const buffers = sizes.map((size) => (size === 256
    ? png
    : nativeImage.createFromBuffer(png).resize({ width: size, height: size, quality: 'best' }).toPNG()));
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), buildIco(buffers));
  console.log(`icon written: ${path.join(buildDir, 'icon.ico')} (${png.length} bytes png)`);
  app.exit(0);
}).catch((err) => {
  console.error(err);
  app.exit(1);
});
