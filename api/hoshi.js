// ゆく星、くる星 — みんなの気配・手紙・住人を預かる小さな保管庫（Upstash Redis）
import { createHash } from 'node:crypto';

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
// 書ける集まりと、ひとり分に残せる数
const COLS = { gifts: 30, res: 40, letters: 30, rpl: 120, replies: 0, config: 0 };
const MAX_DOCS = 3000, MAX_BYTES = 40000, PER_MIN = 30;

async function redis(cmd) {
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
async function pipe(cmds) {
  const r = await fetch(URL_ + '/pipeline', { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmds) });
  const j = await r.json();
  return j.map(x => x.result);
}
const ALL = ['gifts', 'res', 'letters', 'rpl', 'replies'];
const toDocs = flat => { const docs = []; for (let i = 0; i < (flat || []).length; i += 2) { const d = parse(flat[i + 1]); if (d) docs.push({ id: flat[i], data: d }) } return docs };
const idFromKey = k => createHash('sha256').update('yukuhoshi:' + k).digest('hex').slice(0, 24);
const parse = s => { try { return JSON.parse(s) } catch { return null } };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!URL_ || !TOKEN) return res.status(503).json({ error: 'storage not connected' });
  try {
    if (req.method === 'GET') {
      if (req.query.all) {
        // まとめて一度に（呼び出し回数を少なく）
        const res2 = await pipe(ALL.map(c => ['HGETALL', 'hoshi:' + c]));
        const cols = {}; ALL.forEach((c, i) => cols[c] = toDocs(res2[i]));
        return res.status(200).json({ cols });
      }
      const c = String(req.query.c || ''), id = req.query.id && String(req.query.id);
      if (!(c in COLS)) return res.status(400).json({ error: 'bad collection' });
      if (id) return res.status(200).json({ data: parse(await redis(['HGET', 'hoshi:' + c, id])) });
      const flat = (await redis(['HGETALL', 'hoshi:' + c])) || [];
      const docs = [];
      for (let i = 0; i < flat.length; i += 2) { const d = parse(flat[i + 1]); if (d) docs.push({ id: flat[i], data: d }) }
      return res.status(200).json({ docs });
    }
    if (req.method === 'POST') {
      // 2027年1月1日 0時（日本時間）からは見るだけ
      if (Date.now() >= Date.UTC(2026, 11, 31, 15, 0, 0)) return res.status(403).json({ error: 'archived' });
      const b = typeof req.body === 'string' ? parse(req.body) : req.body;
      const c = b && String(b.c || ''), key = b && String(b.key || ''), data = b && b.data;
      if (!COLS[c]) return res.status(403).json({ error: 'read only' });
      if (!/^[A-Za-z0-9-]{20,64}$/.test(key)) return res.status(400).json({ error: 'bad key' });
      if (!data || typeof data !== 'object' || !Array.isArray(data.items) || data.items.length > COLS[c]) return res.status(400).json({ error: 'bad data' });
      const body = JSON.stringify({ items: data.items, at: Date.now() });
      if (body.length > MAX_BYTES) return res.status(413).json({ error: 'too large' });
      const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'x';
      const n = await redis(['INCR', 'hoshi:rl:' + ip]);
      if (n === 1) await redis(['EXPIRE', 'hoshi:rl:' + ip, 60]);
      if (n > PER_MIN) return res.status(429).json({ error: 'slow down' });
      const id = idFromKey(key), h = 'hoshi:' + c;
      if (!(await redis(['HEXISTS', h, id])) && (await redis(['HLEN', h])) >= MAX_DOCS) return res.status(507).json({ error: 'full' });
      await redis(['HSET', h, id, body]);
      return res.status(200).json({ id });
    }
    if (req.method === 'PUT') {
      // 合言葉から、この端末の名札をかえす
      const b = typeof req.body === 'string' ? parse(req.body) : req.body;
      const key = b && String(b.key || '');
      if (!/^[A-Za-z0-9-]{20,64}$/.test(key)) return res.status(400).json({ error: 'bad key' });
      return res.status(200).json({ id: idFromKey(key) });
    }
    return res.status(405).end();
  } catch (e) {
    return res.status(500).json({ error: 'storage error' });
  }
}
