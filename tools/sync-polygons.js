// From the tour's config.js make
//   data/polygons.json  polygon ids + default show/hide state (plan scene node10)
//   data/units.json     unit codes (LK07-06, ...) whose popup info the admin may edit
// usage: npm run sync-polygons -- "<path to the tour's config.js>"
'use strict';
const fs = require('fs');
const path = require('path');
const src = process.argv[2];
if (!src) { console.error('usage: npm run sync-polygons -- "<path to config.js>"'); process.exit(1); }
const raw = fs.readFileSync(src, 'utf8').replace(/\r\n/g, '\n');
const DATA = path.join(__dirname, '..', 'data');
const stamp = { source: path.basename(src), generated: new Date().toISOString() };

// polygons: one line  window.SKIN_CONFIG.polygonHotspots = [...];
const key = 'window.SKIN_CONFIG.polygonHotspots = ';
const i = raw.indexOf(key);
if (i < 0) { console.error('polygonHotspots not found in', src); process.exit(1); }
const start = i + key.length, end = raw.indexOf('\n', start);
const list = JSON.parse(raw.slice(start, end < 0 ? undefined : end).trim().replace(/;$/, ''));
const polygons = list.filter((p) => p.nodeId === 'node10').map((p) => ({ id: p.id, hidden: p.hidden === true }));
fs.writeFileSync(path.join(DATA, 'polygons.json'), JSON.stringify({ ...stamp, polygons }, null, 1));
console.log(`wrote data/polygons.json: ${polygons.length} polygons (${polygons.filter((p) => !p.hidden).length} visible by default)`);

// units: realEstate.floorplanInfos.items of the main object  window.SKIN_CONFIG = {...};
const mainKey = 'window.SKIN_CONFIG = ';
const m = raw.indexOf(mainKey);
const mEnd = raw.indexOf('\n};', m);
if (m < 0 || mEnd < 0) { console.error('window.SKIN_CONFIG object not found in', src); process.exit(1); }
const cfg = JSON.parse(raw.slice(m + mainKey.length, mEnd + 2));
const items = (((cfg.realEstate || {}).floorplanInfos || {}).items || []).filter((it) => it && it.code);
const units = items.map((it) => ({ code: it.code, id: it.id }));
fs.writeFileSync(path.join(DATA, 'units.json'), JSON.stringify({ ...stamp, units }, null, 1));
console.log(`wrote data/units.json: ${units.length} units`);
