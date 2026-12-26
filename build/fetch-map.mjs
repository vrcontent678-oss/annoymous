// Draws src/ui/map.js from Natural Earth (public domain), so the app never needs an online map.
import fs from 'node:fs';
const get = async (r) => (await (await fetch(`https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_${r}_admin_0_countries.geojson`)).json()).features;

// Equal Earth projection, 1000 units wide.
const K = 1000 / 5.41326;
const raw = (lon, lat) => {
  const t = Math.asin((Math.sqrt(3) / 2) * Math.sin((lat * Math.PI) / 180)); const t2 = t * t; const t6 = t2 ** 3;
  return [500 + (K * 2 * Math.sqrt(3) * ((lon * Math.PI) / 180) * Math.cos(t)) / (3 * (9 * 0.003796 * t6 * t2 + 7 * 0.000893 * t6 + 3 * -0.081106 * t2 + 1.340264)),
    -K * t * (0.003796 * t6 * t2 + 0.000893 * t6 - 0.081106 * t2 + 1.340264)];
};
const TOP = raw(0, 84)[1];
const HEIGHT = Math.ceil(raw(0, -57)[1] - TOP);
const at = (lon, lat) => { const [x, y] = raw(lon, lat); return [+x.toFixed(1), +(y - TOP).toFixed(1)]; };
const code = (f) => (/^[A-Z]{2}$/.test(f.properties.ISO_A2_EH) ? f.properties.ISO_A2_EH.toLowerCase() : '');
const label = (f) => at(f.properties.LABEL_X, f.properties.LABEL_Y);
const ring = (r) => `M${r.map((p) => at(...p)).filter((p, i, a) => !i || p.join() !== a[i - 1].join()).map((p) => p.join(' ')).join('L')}Z`;
const [coarse, fine] = await Promise.all([get('110m'), get('50m')]);
const rows = coarse.filter((f) => code(f) !== 'aq').map((f) => [code(f), ...label(f), (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates).flat().map(ring).join('')]);
// Small countries have no shape at this size, but the marker still needs their place.
const have = new Set(rows.map((r) => r[0]));
for (const f of fine) if (code(f) && code(f) !== 'aq' && !have.has(code(f))) rows.push([code(f), ...label(f), '']);
fs.writeFileSync(new URL('../src/ui/map.js', import.meta.url), `// Made by build/fetch-map.mjs from Natural Earth (public domain). [country, x, y, shape]\nwindow.WORLD = { width: 1000, height: ${HEIGHT}, places: [\n${rows.map((r) => JSON.stringify(r)).join(',\n')},\n] };\n`);
console.log(`${rows.length} countries, height ${HEIGHT}`);
