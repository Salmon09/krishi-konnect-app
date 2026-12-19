// api/_retrieval.mjs: the "R" in RAG. BM25 keyword retrieval over the crop knowledge corpus.
// BM25 needs no API call, is deterministic and testable, and works well on short, term-heavy
// farm queries ("brown rings tomato leaves"). Results carry ids so answers can cite sources.
import { DOCS } from './_knowledge.mjs';

const STOP = new Set('a an and are as at be by for from has have in is it of on or the to with my our your this that what how why when which there their they do does did can could should would will on off per'.split(' '));
const SYN = { // farmer words -> corpus words
  yellowing: 'chlorosis yellow', yellow: 'chlorosis yellow', spots: 'spot lesion', spot: 'lesion',
  rings: 'concentric ring', ring: 'concentric', powder: 'powdery mildew', white: 'powdery',
  wilting: 'wilt', drooping: 'wilt', rust: 'pustule rust', holes: 'insect pest', worm: 'larva borer',
  insurance: 'pmfby crop insurance', loan: 'kisan credit card', paddy: 'rice',
};

export function tokenize(s) {
  const base = String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s-]/g, ' ').split(/[\s-]+/)
    .filter(t => t.length > 1 && !STOP.has(t));
  const out = [];
  for (const t of base) {
    out.push(stem(t));
    if (SYN[t]) out.push(...SYN[t].split(' ').map(stem));
  }
  return out;
}
function stem(t) { return t.replace(/(ings|ing|ies|es|s)$/, m => (m === 'ies' ? 'y' : '')) || t; }

// ── index (built once per cold start) ─────────────────────────
const K1 = 1.4, B = 0.75;
const INDEX = DOCS.map(d => {
  const toks = tokenize(`${d.title} ${d.title} ${d.crop} ${d.text}`); // title weighted x2
  const tf = new Map();
  for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
  return { doc: d, tf, len: toks.length };
});
const AVG = INDEX.reduce((s, x) => s + x.len, 0) / INDEX.length;
const DF = new Map();
for (const x of INDEX) for (const t of x.tf.keys()) DF.set(t, (DF.get(t) || 0) + 1);
const idf = t => Math.log(1 + (INDEX.length - (DF.get(t) || 0) + 0.5) / ((DF.get(t) || 0) + 0.5));

/**
 * @param {string} query
 * @param {{crop?:string, k?:number, minScore?:number}} [opts]
 * @returns {{id:string,title:string,type:string,crop:string,text:string,score:number}[]}
 */
export function search(query, { crop = '', k = 3, minScore = 1.0 } = {}) {
  const q = [...new Set(tokenize(query))];
  if (!q.length) return [];
  const c = String(crop).toLowerCase();
  return INDEX.map(x => {
    let s = 0;
    for (const t of q) {
      const f = x.tf.get(t);
      if (f) s += idf(t) * (f * (K1 + 1)) / (f + K1 * (1 - B + B * x.len / AVG));
    }
    if (s && c && x.doc.crop && x.doc.crop.toLowerCase().includes(c)) s *= 1.3; // same-crop boost
    return { ...x.doc, score: +s.toFixed(3) };
  }).filter(r => r.score >= minScore).sort((a, b) => b.score - a.score).slice(0, k);
}

export const CORPUS_SIZE = DOCS.length;
