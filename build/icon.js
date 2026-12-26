// Renders src/ui/logo.svg to icon.png and a multi-size icon.ico. Run: npx electron build/icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
app.setPath('userData', path.join(__dirname, '..', '.dev-data', 'icon'));
app.whenReady().then(async () => {
  const ui = path.join(__dirname, '..', 'src', 'ui');
  const svg = fs.readFileSync(path.join(ui, 'logo.svg'), 'utf8').replace('<svg ', '<svg width="512" height="512" ');
  const w = new BrowserWindow({ show: false });
  await w.loadURL('data:text/html,<body>');
  const draw = (n) => w.webContents.executeJavaScript(`new Promise((ok) => { const i = new Image(); i.onload = () => { const c = document.createElement('canvas'); c.width = c.height = ${n}; c.getContext('2d').drawImage(i, 0, 0, ${n}, ${n}); ok(c.toDataURL().split(',')[1]); }; i.src = 'data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}'; })`).then((b) => Buffer.from(b, 'base64'));
  fs.writeFileSync(path.join(ui, 'icon.png'), await draw(512));
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const imgs = [];
  for (const n of sizes) imgs.push(await draw(n));
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let at = head.length;
  sizes.forEach((n, i) => { const o = 6 + 16 * i; head[o] = head[o + 1] = n % 256; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(imgs[i].length, o + 8); head.writeUInt32LE(at, o + 12); at += imgs[i].length; });
  fs.writeFileSync(path.join(__dirname, 'icon.ico'), Buffer.concat([head, ...imgs]));
  app.exit(0);
});
