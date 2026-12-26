// Moves to the newest Chromium engine, tests it, and rebuilds the app. Close the browser first.
const { execSync } = require('node:child_process');
const path = require('node:path');
const root = path.join(__dirname, '..');
const env = { ...process.env, electron_config_cache: path.join(root, '.cache') };
for (const c of ['npm install --save-exact @ghostery/adblocker-electron@latest tldts@latest', 'npm install --save-dev --save-exact electron@latest', 'node node_modules/electron/install.js', 'node build/fetch-filters.mjs', 'npm test', 'npm run build']) {
  console.log(`\n> ${c}`);
  execSync(c, { cwd: root, env, stdio: 'inherit' });
}
