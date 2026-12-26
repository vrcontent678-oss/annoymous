'use strict';
// Encrypted settings file (Windows DPAPI through Electron safeStorage).
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { safeStorage } = require('electron');
const { userData, colors, countries, searchEngines } = require('./config');

const file = () => path.join(userData, 'annoymous.dat');

const newProfile = (over = {}) => ({
  id: randomUUID(), name: 'Profile', color: 'mint', ephemeral: false,
  mode: 'direct', proxy: null, bookmarks: [], adblock: true, shieldsOff: [], extensions: [], ...over,
});

const defaults = () => {
  const first = newProfile({ name: 'Personal', color: 'mint' });
  const ghost = newProfile({ name: 'Ghost', color: 'coral', ephemeral: true, mode: 'tor' });
  return { version: 2, active: first.id, search: 'duckduckgo', country: '', profiles: [first, ghost] };
};

class Store {
  static async open() {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Windows encryption is unavailable, refusing to store data in plain text.');
    const store = new Store();
    store.data = await store.read();
    await store.save();
    return store;
  }

  async read() {
    if (!fs.existsSync(file())) return defaults();
    try {
      const data = JSON.parse((await safeStorage.decryptStringAsync(fs.readFileSync(file()))).result);
      if (!Array.isArray(data.profiles) || !data.profiles.length) throw new Error('no profiles');
      if (!data.profiles.some((p) => p.id === data.active)) data.active = data.profiles[0].id;
      if (!searchEngines[data.search]) data.search = 'duckduckgo';
      if (!(data.country in countries)) data.country = '';
      if (data.version < 2) {
        // Version 1 was always anonymous. Now it is a switch, and it starts off except in profiles that forget everything.
        for (const p of data.profiles) { if (p.mode === 'tor' && !p.ephemeral) p.mode = 'direct'; p.adblock = true; p.extensions = []; }
        data.version = 2;
      }
      for (const p of data.profiles) if (!colors.includes(p.color)) p.color = 'mint';
      return data;
    } catch (err) {
      // Never overwrite something we could not read.
      fs.renameSync(file(), `${file()}.unreadable-${Date.now()}`);
      console.error('Settings could not be read, starting fresh:', err.message);
      this.unreadable = true;
      return defaults();
    }
  }

  // Saves run one after another, and each replaces the file in a single step.
  save() {
    this.saving = (this.saving || Promise.resolve()).then(async () => {
      const tmp = `${file()}.tmp`;
      fs.writeFileSync(tmp, await safeStorage.encryptStringAsync(JSON.stringify(this.data)));
      fs.renameSync(tmp, file());
    }).catch((err) => console.error('Settings could not be saved:', err.message));
    return this.saving;
  }

  profile(id) { return this.data.profiles.find((p) => p.id === id); }
}

module.exports = { Store, newProfile };
