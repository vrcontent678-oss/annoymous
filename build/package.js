// Builds D:\Annoymous\app\Annoymous.exe with Electron's security fuses locked.
const path = require('node:path');
const fs = require('node:fs');
const root = path.join(__dirname, '..');

(async () => {
  const { packager } = await import('@electron/packager');
  const { flipFuses, FuseVersion, FuseV1Options: F, getCurrentFuseWire } = await import('@electron/fuses');
  const tmp = path.join(root, '.cache', 'build');
  const [out] = await packager({
    dir: root, out: tmp, overwrite: true, platform: 'win32', arch: 'x64', name: 'Annoymous', executableName: 'Annoymous',
    icon: path.join(__dirname, 'icon.ico'), asar: true, prune: true, tmpdir: path.join(root, '.cache', 'tmp'),
    download: { cacheRoot: path.join(root, '.cache') },
    extraResource: [path.join(root, 'resources', 'tor')],
    // Everything except the app itself stays out, above all the profile data.
    ignore: (f) => !!f && !/^\/(package\.json|src|node_modules|resources)(\/|$)/.test(f) || /^\/resources\/tor/.test(f) || /\.map$/.test(f),
    win32metadata: { CompanyName: 'Annoymous', FileDescription: 'Annoymous', ProductName: 'Annoymous' },
  });
  const exe = path.join(out, 'Annoymous.exe');
  await flipFuses(exe, {
    version: FuseVersion.V1,
    [F.RunAsNode]: false, // the exe cannot be used as a script runner
    [F.EnableCookieEncryption]: true, // cookies on disk are encrypted
    [F.EnableNodeOptionsEnvironmentVariable]: false,
    [F.EnableNodeCliInspectArguments]: false,
    [F.EnableEmbeddedAsarIntegrityValidation]: true, // modified app code will not start
    [F.OnlyLoadAppFromAsar]: true,
    [F.GrantFileProtocolExtraPrivileges]: false,
  });
  const app = path.join(root, 'app');
  fs.rmSync(app, { recursive: true, force: true });
  fs.renameSync(out, app);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('Built', path.join(app, 'Annoymous.exe'), JSON.stringify(await getCurrentFuseWire(path.join(app, 'Annoymous.exe'))));
})().catch((err) => { console.error(err); process.exit(1); });
