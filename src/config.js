'use strict';
const path = require('node:path');
const { app } = require('electron');

const root = path.join(__dirname, '..');
const resources = app.isPackaged ? process.resourcesPath : path.join(root, 'resources');

// Data lives beside the app. An override is honoured only in development.
const userData = app.isPackaged
  ? path.join(path.dirname(process.execPath), '..', 'UserData')
  : process.env.ANNOYMOUS_DATA || path.join(root, '.dev-data');

const chromeMajor = process.versions.chrome.split('.')[0];

module.exports = {
  userData,
  torDir: path.join(resources, 'tor'),
  engineFile: path.join(root, 'resources', 'engine.bin'),
  UI_ORIGIN: 'annoymous://ui',
  // Same string real Chrome sends (reduced UA): no app name, no Electron token.
  userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Safari/537.36`,
  languages: 'en-US,en',
  dohServers: ['https://dns.quad9.net/dns-query', 'https://cloudflare-dns.com/dns-query'],
  ipCheckUrl: 'https://check.torproject.org/api/ip',
  searchEngines: {
    duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
    startpage: { name: 'Startpage', url: 'https://www.startpage.com/sp/search?query=' },
    brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=' },
  },
  colors: ['mint', 'coral', 'sun', 'sky', 'rose', 'moss'],
  countries: {
    '': 'Anywhere', us: 'United States', ca: 'Canada', gb: 'United Kingdom', de: 'Germany', nl: 'Netherlands',
    fr: 'France', ch: 'Switzerland', se: 'Sweden', no: 'Norway', fi: 'Finland', at: 'Austria', pl: 'Poland', ro: 'Romania',
  },
};
