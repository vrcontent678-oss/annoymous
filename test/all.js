// Runs the independent suites side by side, each with its own data folder.
const { spawn, spawnSync } = require('node:child_process');
const electron = require('electron');
const run = (s) => new Promise((done) => {
  const p = spawn(electron, ['test/run.js', s], { cwd: `${__dirname}/..` });
  let out = '';
  for (const o of [p.stdout, p.stderr]) o.on('data', (d) => { out += d; });
  p.on('close', (code) => {
    console.log(`== ${s}\n${out.split(/\r?\n/).filter((l) => l.trim() && !/desktop_capture|--trace-warnings/.test(l)).join('\n')}`);
    if (s === 'tor') {
      const n = spawnSync(process.execPath, ['test/netlog.js', '.dev-data/test-tor/netlog.json'], { cwd: `${__dirname}/..` });
      console.log(`${n.stdout}${n.stderr}`);
      code ||= n.status;
    }
    done(code);
  });
});
Promise.all([...['local', 'web', 'tor', 'killswitch', 'ext', 'tools'].map(run), run('restart1').then(async (c) => (await run('restart2')) || c)])
  .then((codes) => process.exit(codes.some(Boolean) ? 1 : 0));
