// Packs app into one file: D:\Annoymous\Annoymous-Setup.exe. Uses the C# compiler that is part of Windows.
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const src = path.join(__dirname, 'installer');
const tmp = path.join(root, '.cache', 'installer');
const net = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
const app = path.join(root, 'app');

// The app folder must hold the app and nothing personal.
const names = fs.readdirSync(app, { recursive: true });
if (!names.includes('Annoymous.exe')) throw new Error('Run "npm run build" first.');
if (names.some((n) => /UserData|dev-data|annoymous\.dat|Cookies/i.test(n))) throw new Error('Personal data in the app folder, not packing it.');

fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });
const at = (f) => path.join(tmp, f);
const quote = (s) => `'${s.replace(/'/g, "''")}'`;
execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -A System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory(${quote(app)}, ${quote(at('app.zip'))}, 'Optimal', $false)`], { stdio: 'inherit' });
fs.writeFileSync(at('app.sha256'), createHash('sha256').update(fs.readFileSync(at('app.zip'))).digest('hex'));
fs.writeFileSync(at('version.cs'), `[assembly: System.Reflection.AssemblyVersion("${require('../package.json').version}.0")]`);
const compile = (out, resources) => execFileSync(path.join(net, 'csc.exe'), ['/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/warnaserror+', `/out:${out}`,
  `/win32icon:${path.join(__dirname, 'icon.ico')}`, `/win32manifest:${path.join(src, 'app.manifest')}`, `/lib:${path.join(net, 'WPF')}`,
  ...['PresentationFramework', 'PresentationCore', 'WindowsBase', 'System.Xaml', 'System.Windows.Forms', 'System.IO.Compression', 'System.Core', 'Microsoft.CSharp'].map((r) => `/r:${r}.dll`),
  `/resource:${path.join(src, 'Setup.xaml')},setup.xaml`, ...resources.map((r) => `/resource:${at(r)},${r}`), path.join(src, 'Setup.cs'), at('version.cs')], { stdio: 'inherit' });
compile(at('uninstall.exe'), []);
const out = path.join(root, 'Annoymous-Setup.exe');
compile(out, ['app.zip', 'app.sha256', 'uninstall.exe']);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`Built ${out} (${Math.round(fs.statSync(out).size / 1e6)} MB)`);
