// かみひこうきの手紙箱 — サイトのフォームから届いた手紙を預かる（Upstash Redis）
// 読む・消すには、Vercel の環境変数 TEGAMI_KEY に入れた合言葉がいります。
import { timingSafeEqual } from 'node:crypto';

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const KEY = process.env.TEGAMI_KEY || '';
const BOX = 'kami:letters', MAX_LETTERS = 5000, PER_10MIN = 5;

async function redis(cmd) {
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
const parse = s => { try { return JSON.parse(s) } catch { return null } };
const okKey = k => { if (!KEY || typeof k !== 'string') return false; const a = Buffer.from(k), b = Buffer.from(KEY); return a.length === b.length && timingSafeEqual(a, b) };
const body = req => (typeof req.body === 'string' ? parse(req.body) : req.body) || {};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!URL_ || !TOKEN) return res.status(503).json({ error: 'storage not connected' });
  try {
    // 手紙を受けとる
    if (req.method === 'POST') {
      const b = body(req);
      if (b.website) return res.status(200).json({ ok: true }); // 見えない欄に書きこむのは機械なので、受けとったふりだけ
      const name = String(b.name || '').trim().slice(0, 60);
      const message = String(b.message || '').trim().slice(0, 4000);
      if (!message) return res.status(400).json({ error: 'empty' });
      const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'x';
      const n = await redis(['INCR', 'kami:rl:' + ip]);
      if (n === 1) await redis(['EXPIRE', 'kami:rl:' + ip, 600]);
      if (n > PER_10MIN) return res.status(429).json({ error: 'slow down' });
      if ((await redis(['LLEN', BOX])) >= MAX_LETTERS) return res.status(507).json({ error: 'full' });
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      await redis(['LPUSH', BOX, JSON.stringify({ id, name, message, at: Date.now() })]);
      return res.status(200).json({ ok: true });
    }
    // 読む（合言葉がいる）
    if (req.method === 'GET') {
      if (!okKey(String(req.headers['x-tegami-key'] || ''))) return res.status(401).json({ error: 'key' });
      const list = ((await redis(['LRANGE', BOX, 0, -1])) || []).map(parse).filter(Boolean);
      return res.status(200).json({ letters: list });
    }
    // 消す（合言葉がいる）
    if (req.method === 'DELETE') {
      if (!okKey(String(req.headers['x-tegami-key'] || ''))) return res.status(401).json({ error: 'key' });
      const id = String(body(req).id || '');
      const list = (await redis(['LRANGE', BOX, 0, -1])) || [];
      const raw = list.find(s => { const d = parse(s); return d && d.id === id });
      if (raw) await redis(['LREM', BOX, 1, raw]);
      return res.status(200).json({ ok: true });
    }
    return res.status(405).end();
  } catch (e) {
    return res.status(500).json({ error: 'storage error' });
  }
}
