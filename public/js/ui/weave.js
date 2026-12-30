// La trame : un motif tissé propre à chaque conversation, calculé depuis son nom. Il est pareil pour tout le monde et sur
// tous les appareils, sans image à charger. Construit comme un pagne : des bandes étroites, cousues côte à côte.
const hash = s => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.codePointAt(0), 16777619); return h >>> 0; };
const W = 12, H = 12; // cellules par bande
// Chaque motif dit, pour une cellule (x, y), quel fil passe dessus : 0 fond, 1 et 2 les deux couleurs
const mid = x => Math.abs(x * 2 - W + 1) >> 1; // distance au centre de la bande : 5…0…5
const wrap = y => Math.min(y % H, H - 1 - (y % H)); // 0…5…0
const MOTIFS = [
  (x, y) => { const d = mid(x) + wrap(y); return d === 5 ? 1 : d === 2 || d < 1 ? 2 : d === 8 ? 2 : 0; },        // losanges
  (x, y) => { const d = (mid(x) + y) % 6; return d < 2 ? 1 : d === 3 ? 2 : 0; },                                 // chevrons
  (x, y) => ((x >> 1) + (y >> 1)) % 2 ? 1 : (x % 4 < 2 && y % 6 < 2 ? 2 : 0),                                    // damier
  (x, y) => { const s = Math.max(mid(x), wrap(y)); return s === 5 ? 1 : s === 3 ? 0 : s === 1 ? 2 : s === 0 ? 1 : 0; }, // carrés
  (x, y) => (y % 4 === 0 ? 1 : y % 4 === 2 && x % 3 === 0 ? 2 : 0),                                              // rayures piquées
  (x, y) => { const k = y % 6 < 3 ? x : W - 1 - x; return k % 6 === y % 3 || k % 6 === y % 3 + 1 ? 1 : y % 6 === 5 ? 2 : 0; }, // escalier
];
const path = cells => cells.map(([x, y, w]) => `M${x} ${y}h${w}v1h-${w}z`).join('');
let uid = 0;
export function weave(seed, { cell = 4, cls = '' } = {}) {
  const h = hash(seed), bands = 4, layers = [[], [], []];
  let last = -1;
  for (let b = 0; b < bands; b++) {
    let k = (h >>> (b * 5)) % MOTIFS.length;
    if (k === last) k = (k + 1 + ((h >>> 27) & 1)) % MOTIFS.length; // deux bandes voisines ne sont jamais pareilles
    last = k;
    const shift = (h >>> (b * 3 + 7)) % H, ox = b * (W + 1);
    for (let y = 0; y < H; y++) for (let x = 0, run = 0, v; x <= W; x++) {
      const c = x < W ? MOTIFS[k](x, (y + shift) % H) : -1;
      if (c !== v) { if (v > 0) layers[v].push([ox + run, y, x - run]); run = x; v = c; }
    }
    layers[0].push([ox + W, 0, 1]); // la couture entre deux bandes
  }
  const id = `wv${++uid}`, w = bands * (W + 1);
  return `<svg class="weave${cls ? ' ' + cls : ''}" aria-hidden="true" style="--h:${h % 360}"><defs><pattern id="${id}" width="${w}" height="${H}" patternUnits="userSpaceOnUse" patternTransform="scale(${cell})" shape-rendering="crispEdges">
    <path class="w0" d="${layers[0].map(([x]) => `M${x} 0h1v${H}h-1z`).join('')}"/><path class="w1" d="${path(layers[1])}"/><path class="w2" d="${path(layers[2])}"/></pattern></defs><rect width="100%" height="100%" fill="url(#${id})"/></svg>`;
}
