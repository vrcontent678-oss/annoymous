// Downloads the prebuilt EasyList / EasyPrivacy / uBlock engine that ships with the app.
import { ElectronBlocker } from '@ghostery/adblocker-electron';
import { writeFileSync } from 'node:fs';
const b = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch);
const out = new URL('../resources/engine.bin', import.meta.url);
writeFileSync(out, b.serialize());
console.log('engine.bin written,', b.getFilters().networkFilters.length, 'network filters,', b.getFilters().cosmeticFilters.length, 'cosmetic');
process.exit(0);
