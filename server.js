import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { URL } from 'node:url';

import { db, ROOT, MEDIA_DIR, getSetting, setSetting, settingsObject, listAccounts, accountById, safeJson } from './lib/db.js';
import { hashPassword, verifyPassword, createSession, clearSession, currentUser, userCount } from './lib/auth.js';
import { writePost, langList } from './lib/ai.js';
import { publishToAccount } from './lib/social.js';
import { createReelJob, runReelJob } from './lib/reel.js';
import { createJob as createVideoJob, runShortsJob, runTranslateJob, transcribe } from './lib/video.js';
import { startQueue, publishPostNow } from './lib/queue.js';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(ROOT, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.woff2': 'font/woff2'
};

function send(res, status, data, headers = {}) {
  const body = typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data);
  res.writeHead(status, {
    'content-type': typeof data === 'object' && !Buffer.isBuffer(data) ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    ...headers
  });
  res.end(body);
}

function json(res, status, obj, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(obj));
}

function parseCookies(req) {
  const out = {};
  const h = req.headers.cookie || '';
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function readBody(req, limit = 40 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('File too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('Invalid request data')); }
    });
    req.on('error', reject);
  });
}

function serveFile(res, filePath, { download = false } = {}) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return json(res, 404, { error: 'Not found' });
  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': ext === '.mp4' ? 'public, max-age=86400' : 'no-cache',
    'accept-ranges': 'bytes'
  };
  if (download) headers['content-disposition'] = `attachment; filename="${path.basename(filePath)}"`;
  const stat = fs.statSync(filePath);
  const range = null;
  res.writeHead(200, { ...headers, 'content-length': stat.size });
  fs.createReadStream(filePath).pipe(res);
}

function requireUser(req, res, cookies) {
  const user = currentUser(req, cookies);
  if (!user) { json(res, 401, { error: 'Please sign in' }); return null; }
  return user;
}

function saveMediaFromDataUrl(dataUrl, kind = 'image') {
  const m = String(dataUrl).match(/^data:([^;]+);base64,(.+)$/);
  if (!m) throw new Error('Bad file data');
  const mime = m[1];
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 60 * 1024 * 1024) throw new Error('File too large (max 60 MB)');
  const ext = mime.includes('mp4') ? '.mp4' : mime.includes('webm') ? '.webm' : mime.includes('png') ? '.png' : mime.includes('gif') ? '.gif' : '.jpg';
  const name = `${kind}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(MEDIA_DIR, name), buf);
  return { id: name, type: ext === '.mp4' || ext === '.webm' ? 'video' : 'image', url: `/media/${name}`, path: path.join(MEDIA_DIR, name), name };
}

const PUBLIC_KEYS = [
  'ai_provider', 'gemini_model', 'openai_base', 'openai_model', 'public_base_url',
  'brand_name', 'signup_disabled', 'reel_style'
];

function publicSettings() {
  const all = settingsObject();
  const out = {};
  for (const k of PUBLIC_KEYS) out[k] = all[k] ?? '';
  for (const k of ['gemini_key', 'openai_key', 'pexels_key']) out[k + '_set'] = all[k] ? true : false;
  return out;
}

const startedVideoJobs = new Set();
function launchJob(id, type) {
  if (startedVideoJobs.has(id)) return;
  startedVideoJobs.add(id);
  const fn = type === 'shorts' ? runShortsJob : type === 'translate' ? runTranslateJob : type === 'reel' ? runReelJob : null;
  if (!fn) return;
  setTimeout(() => fn(id).catch(e => console.error('job', id, e.message)).finally(() => startedVideoJobs.delete(id)), 10);
}

async function fetchTrending(geo = 'IN') {
  const res = await fetch(`https://trends.google.com/trending/rss?geo=${encodeURIComponent(geo)}`, {
    headers: { 'user-agent': 'Mozilla/5.0 PostPilot/1.0' },
    signal: AbortSignal.timeout(30000)
  });
  if (!res.ok) throw new Error(`Trends returned ${res.status}`);
  const xml = await res.text();
  const items = [];
  for (const block of xml.split(/<item>/i).slice(1)) {
    const title = (block.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '';
    const traffic = (block.match(/<ht:approx_traffic>([\s\S]*?)<\/ht:approx_traffic>/i) || [])[1] || '';
    const news = (block.match(/<ht:news_item_title>([\s\S]*?)<\/ht:news_item_title>/i) || [])[1] || '';
    if (title) items.push({ title: decodeTrend(title), traffic: traffic.trim(), news: decodeTrend(news) });
    if (items.length >= 20) break;
  }
  return items;
}

function decodeTrend(s) {
  return String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;
  const cookies = parseCookies(req);

  try {
    if (p.startsWith('/api/')) return await handleApi(req, res, url, cookies);
    if (p === '/') return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
    if (p.startsWith('/media/')) {
      const file = path.join(MEDIA_DIR, path.basename(p));
      return serveFile(res, file, { download: url.searchParams.has('download') });
    }
    const file = path.join(PUBLIC_DIR, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (file.startsWith(PUBLIC_DIR) && fs.existsSync(file)) return serveFile(res, file);
    return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
  } catch (e) {
    console.error(e);
    return json(res, 500, { error: e.message || 'Something went wrong' });
  }
});

async function handleApi(req, res, url, cookies) {
  const p = url.pathname;
  const method = req.method;

  if (p === '/api/health') return json(res, 200, { ok: true, time: new Date().toISOString() });

  if (p === '/api/setup' && method === 'POST') {
    if (userCount() > 0) return json(res, 400, { error: 'Account already exists' });
    const { email, password } = await readBody(req);
    if (!email || !password || String(password).length < 6) return json(res, 400, { error: 'Enter an email and a password of at least 6 characters' });
    const info = db.prepare('INSERT INTO users(email, pass_hash) VALUES(?,?)').run(String(email).trim().toLowerCase(), hashPassword(String(password)));
    createSession(res, Number(info.lastInsertRowid));
    return json(res, 200, { ok: true });
  }

  if (p === '/api/login' && method === 'POST') {
    const { email, password } = await readBody(req);
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email || '').trim().toLowerCase());
    if (!user || !verifyPassword(String(password || ''), user.pass_hash)) {
      return json(res, 401, { error: 'Wrong email or password' });
    }
    createSession(res, user.id);
    return json(res, 200, { ok: true });
  }

  if (p === '/api/logout' && method === 'POST') {
    clearSession(res);
    return json(res, 200, { ok: true });
  }

  if (p === '/api/state' && method === 'GET') {
    const user = currentUser(req, cookies);
    const accounts = user ? listAccounts() : [];
    const posts = user ? db.prepare('SELECT * FROM posts ORDER BY id DESC LIMIT 60').all().map(x => ({
      ...x, media: safeJson(x.media, []), account_ids: safeJson(x.account_ids, []), results: safeJson(x.results, [])
    })) : [];
    const jobs = user ? db.prepare('SELECT * FROM jobs ORDER BY id DESC LIMIT 20').all().map(x => ({
      ...x, input: safeJson(x.input, {}), result: safeJson(x.result, null)
    })) : [];
    const feeds = user ? db.prepare('SELECT * FROM feeds ORDER BY id DESC').all().map(f => ({ ...f, account_ids: safeJson(f.account_ids, []) })) : [];
    return json(res, 200, {
      needsSetup: userCount() === 0,
      user: user ? { email: user.email } : null,
      accounts,
      posts,
      jobs,
      feeds,
      settings: user ? publicSettings() : {},
      langs: langList(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
    });
  }

  // Everything below requires a signed-in user
  const user = requireUser(req, res, cookies);
  if (!user) return;

  if (p === '/api/settings' && method === 'POST') {
    const body = await readBody(req);
    const allowed = new Set([...PUBLIC_KEYS, 'gemini_key', 'openai_key', 'pexels_key']);
    for (const [k, v] of Object.entries(body)) {
      if (!allowed.has(k)) continue;
      if ((k === 'gemini_key' || k === 'openai_key' || k === 'pexels_key') && v === '') continue;
      setSetting(k, v);
    }
    return json(res, 200, { ok: true, settings: publicSettings() });
  }

  if (p === '/api/accounts' && method === 'POST') {
    const body = await readBody(req);
    const type = String(body.type || '');
    const allowed = ['telegram', 'facebook', 'instagram', 'wordpress', 'bluesky', 'x'];
    if (!allowed.includes(type)) return json(res, 400, { error: 'Unknown account type' });
    const config = body.config && typeof body.config === 'object' ? body.config : {};
    const info = db.prepare('INSERT INTO accounts(type, name, config) VALUES(?,?,?)')
      .run(type, String(body.name || type).slice(0, 60), JSON.stringify(config));
    return json(res, 200, { ok: true, id: Number(info.lastInsertRowid) });
  }

  const accMatch = p.match(/^\/api\/accounts\/(\d+)$/);
  if (accMatch) {
    const id = Number(accMatch[1]);
    if (method === 'DELETE') {
      db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
      return json(res, 200, { ok: true });
    }
    if (method === 'POST') {
      const body = await readBody(req);
      const acc = accountById(id);
      if (!acc) return json(res, 404, { error: 'Account not found' });
      const config = { ...acc.config, ...(body.config || {}) };
      db.prepare('UPDATE accounts SET name = ?, config = ? WHERE id = ?')
        .run(String(body.name || acc.name).slice(0, 60), JSON.stringify(config), id);
      return json(res, 200, { ok: true });
    }
  }

  if (p === '/api/upload' && method === 'POST') {
    const body = await readBody(req);
    if (!body.dataUrl) return json(res, 400, { error: 'No file' });
    const media = saveMediaFromDataUrl(body.dataUrl, 'upload');
    const { path: _p, ...rest } = media;
    return json(res, 200, { ok: true, media: rest });
  }

  if (p === '/api/ai/text' && method === 'POST') {
    const body = await readBody(req);
    if (!body.topic) return json(res, 400, { error: 'Write a topic first' });
    const text = await writePost({
      topic: body.topic,
      tone: body.tone || 'friendly',
      lang: body.lang || 'hinglish',
      platform: body.platform || 'general'
    });
    return json(res, 200, { ok: true, text });
  }

  if (p === '/api/posts' && method === 'POST') {
    const body = await readBody(req);
    const when = body.scheduledAt ? new Date(body.scheduledAt) : new Date();
    if (isNaN(when.getTime())) return json(res, 400, { error: 'Pick a valid date and time' });
    const accountIds = Array.isArray(body.accountIds) ? body.accountIds.map(Number).filter(Boolean) : [];
    if (!accountIds.length) return json(res, 400, { error: 'Choose at least one account' });
    if (!String(body.text || '').trim() && !(body.media || []).length) return json(res, 400, { error: 'Write something or add a photo/video' });
    const media = (body.media || []).map(m => {
      const name = path.basename(String(m.id || m.url || ''));
      const file = path.join(MEDIA_DIR, name);
      return { id: name, type: m.type === 'video' ? 'video' : 'image', url: `/media/${name}`, path: file };
    }).filter(m => fs.existsSync(m.path));
    const info = db.prepare('INSERT INTO posts(text, media, account_ids, scheduled_at, status) VALUES(?,?,?,?,?)')
      .run(String(body.text || ''), JSON.stringify(media), JSON.stringify(accountIds), when.toISOString(), 'queued');
    if (body.sendNow) {
      const id = Number(info.lastInsertRowid);
      setImmediate(() => publishPostNow(id).catch(e => console.error('publish failed', e.message)));
    }
    return json(res, 200, { ok: true, id: Number(info.lastInsertRowid) });
  }

  const postMatch = p.match(/^\/api\/posts\/(\d+)(\/now)?$/);
  if (postMatch) {
    const id = Number(postMatch[1]);
    if (method === 'DELETE') {
      db.prepare(`UPDATE posts SET status = 'cancelled' WHERE id = ? AND status = 'queued'`).run(id);
      return json(res, 200, { ok: true });
    }
    if (method === 'POST' && postMatch[2]) {
      setImmediate(() => publishPostNow(id).catch(e => console.error('publish failed', e.message)));
      return json(res, 200, { ok: true });
    }
  }

  if (p === '/api/reels' && method === 'POST') {
    const body = await readBody(req);
    if (!String(body.idea || '').trim()) return json(res, 400, { error: 'Write a video idea first' });
    const id = createReelJob({
      idea: String(body.idea).slice(0, 400),
      lang: body.lang || 'hinglish',
      voice: body.voice || '',
      lines: body.lines || 5,
      style: body.style || getSetting('reel_style', 'cinematic photo, vertical, high detail')
    });
    return json(res, 200, { ok: true, jobId: id });
  }

  if (p === '/api/tools/shorts' && method === 'POST') {
    const body = await readBody(req);
    if (!body.mediaId) return json(res, 400, { error: 'Upload a video first' });
    const id = createVideoJob('shorts', {
      mediaId: body.mediaId,
      clips: body.clips || 3,
      clipLength: body.clipLength || 35,
      lang: body.lang || 'auto'
    });
    launchJob(id, 'shorts');
    return json(res, 200, { ok: true, jobId: id });
  }

  if (p === '/api/tools/translate' && method === 'POST') {
    const body = await readBody(req);
    if (!body.mediaId) return json(res, 400, { error: 'Upload a video first' });
    const id = createVideoJob('translate', {
      mediaId: body.mediaId,
      targetLang: body.targetLang || 'en',
      voice: body.voice || '',
      lang: body.lang || 'auto'
    });
    launchJob(id, 'translate');
    return json(res, 200, { ok: true, jobId: id });
  }

  if (p === '/api/trending' && method === 'GET') {
    const geo = url.searchParams.get('geo') || 'IN';
    try {
      const items = await fetchTrending(geo);
      return json(res, 200, { ok: true, geo, items });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message, items: [] });
    }
  }

  const jobMatch = p.match(/^\/api\/jobs\/(\d+)$/);
  if (jobMatch) {
    const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(Number(jobMatch[1]));
    if (!job) return json(res, 404, { error: 'Not found' });
    return json(res, 200, {
      ...job,
      input: safeJson(job.input, {}),
      result: safeJson(job.result, null),
      log: job.log || ''
    });
  }

  const jobRun = p.match(/^\/api\/jobs\/(\d+)\/retry$/);
  if (jobRun && method === 'POST') {
    const id = Number(jobRun[1]);
    const job = db.prepare('SELECT type FROM jobs WHERE id = ?').get(id);
    db.prepare(`UPDATE jobs SET status = 'queued', error = NULL, log = '' WHERE id = ?`).run(id);
    if (job) launchJob(id, job.type);
    return json(res, 200, { ok: true });
  }

  if (p === '/api/feeds' && method === 'POST') {
    const body = await readBody(req);
    if (!body.url) return json(res, 400, { error: 'Paste the blog or RSS link' });
    const ids = Array.isArray(body.accountIds) ? body.accountIds.map(Number).filter(Boolean) : [];
    if (!ids.length) return json(res, 400, { error: 'Choose at least one account' });
    const info = db.prepare('INSERT INTO feeds(url, account_ids, template) VALUES(?,?,?)')
      .run(String(body.url), JSON.stringify(ids), String(body.template || ''));
    return json(res, 200, { ok: true, id: Number(info.lastInsertRowid) });
  }

  const feedMatch = p.match(/^\/api\/feeds\/(\d+)$/);
  if (feedMatch && method === 'DELETE') {
    db.prepare('DELETE FROM feeds WHERE id = ?').run(Number(feedMatch[1]));
    return json(res, 200, { ok: true });
  }

  if (p === '/api/test-account' && method === 'POST') {
    const body = await readBody(req);
    const acc = accountById(body.id);
    if (!acc) return json(res, 404, { error: 'Account not found' });
    try {
      const r = await publishToAccount(acc, body.text || 'Test post from PostPilot ✅', []);
      return json(res, 200, { ok: true, result: r });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  return json(res, 404, { error: 'Not found' });
}

server.listen(PORT, HOST, () => {
  console.log(`PostPilot running at http://localhost:${PORT}`);
  startQueue();
});
