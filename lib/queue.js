import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, MEDIA_DIR, safeJson } from './db.js';
import { publishToAccount } from './social.js';

let running = false;

export async function publishPostNow(postId) {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
  if (!post) return;
  if (post.status === 'sent' || post.status === 'sending') return;
  db.prepare(`UPDATE posts SET status = 'sending' WHERE id = ?`).run(postId);

  const media = safeJson(post.media, []);
  const ids = safeJson(post.account_ids, []);
  const results = [];

  for (const id of ids) {
    const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id);
    if (!acc) { results.push({ accountId: id, ok: false, error: 'Account was removed' }); continue; }
    const account = { ...acc, config: safeJson(acc.config, {}) };
    try {
      const out = await publishToAccount(account, post.text, media);
      results.push({ accountId: id, type: account.type, name: account.name, ok: true, detail: out?.link || out?.id || (out?.manual ? 'Manual share link ready' : 'Sent'), manualLink: out?.link || null });
    } catch (e) {
      results.push({ accountId: id, type: account.type, name: account.name, ok: false, error: e.message });
    }
  }

  const anyOk = results.some(r => r.ok);
  db.prepare(`UPDATE posts SET status = ?, results = ?, posted_at = datetime('now') WHERE id = ?`)
    .run(anyOk ? 'sent' : 'failed', JSON.stringify(results), postId);
}

function tick() {
  if (running) return;
  running = true;
  try {
    const now = new Date().toISOString();
    const due = db.prepare(`SELECT id FROM posts WHERE status IN ('queued','failed') AND scheduled_at <= ? ORDER BY scheduled_at LIMIT 10`).all(now);
    for (const row of due) publishPostNow(row.id).catch(e => console.error('publish error', e.message));
  } catch (e) {
    console.error('queue error', e.message);
  } finally {
    setTimeout(() => { running = false; }, 500);
  }
}

function decodeEntities(s) {
  return String(s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
}

function stripTags(s) {
  return decodeEntities(String(s).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function parseFeed(xml) {
  const items = [];
  const blocks = String(xml).split(/<item[\s>]/i).slice(1);
  const entries = blocks.length ? [] : String(xml).split(/<entry[\s>]/i).slice(1);
  const source = blocks.length ? blocks : entries;
  for (const block of source) {
    const get = (tag) => {
      const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
      return m ? m[1] : '';
    };
    const title = stripTags(get('title'));
    let link = stripTags(get('link'));
    if (!link) {
      const m = block.match(/<link[^>]*href="([^"]+)"/i);
      if (m) link = m[1];
    }
    const guid = stripTags(get('guid')) || link || title;
    const desc = stripTags(get('description') || get('summary') || get('content'));
    let image = '';
    const enc = block.match(/<enclosure[^>]*url="([^"]+)"[^>]*type="image/i) || block.match(/<media:content[^>]*url="([^"]+)"/i);
    if (enc) image = enc[1];
    if (!image) {
      const img = block.match(/<img[^>]+src="([^"]+)"/i);
      if (img) image = img[1];
    }
    items.push({ title, link, guid, desc, image });
    if (items.length >= 20) break;
  }
  return items;
}

async function pollFeed(feed) {
  const res = await fetch(feed.url, {
    headers: { 'user-agent': 'PostPilot/1.0 (+rss reader)' },
    signal: AbortSignal.timeout(45000)
  });
  if (!res.ok) throw new Error(`Feed returned ${res.status}`);
  const xml = await res.text();
  const items = parseFeed(xml);
  if (!items.length) return;
  const newest = items[0];
  if (!feed.last_guid) {
    db.prepare('UPDATE feeds SET last_guid = ?, checked_at = datetime(\'now\') WHERE id = ?').run(newest.guid, feed.id);
    return;
  }
  const fresh = [];
  for (const item of items) {
    if (item.guid === feed.last_guid) break;
    fresh.push(item);
  }
  if (!fresh.length) {
    db.prepare(`UPDATE feeds SET checked_at = datetime('now') WHERE id = ?`).run(feed.id);
    return;
  }
  const accountIds = safeJson(feed.account_ids, []);
  for (const item of fresh.reverse()) {
    let text = feed.template
      ? String(feed.template).replace(/\{title\}/g, item.title).replace(/\{link\}/g, item.link).replace(/\{excerpt\}/g, item.desc.slice(0, 180))
      : `${item.title}\n\n${item.desc.slice(0, 180)}${item.desc.length > 180 ? '…' : ''}\n\nRead more: ${item.link}`;
    const media = [];
    if (item.image && /^https?:\/\//.test(item.image)) {
      try {
        const r = await fetch(item.image, { signal: AbortSignal.timeout(30000) });
        if (r.ok) {
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length > 2000) {
            const name = `feed-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.jpg`;
            fs.writeFileSync(path.join(MEDIA_DIR, name), buf);
            media.push({ id: name, type: 'image', url: `/media/${name}`, path: path.join(MEDIA_DIR, name) });
          }
        }
      } catch {}
    }
    db.prepare('INSERT INTO posts(text, media, account_ids, scheduled_at, status) VALUES(?,?,?,?,?)')
      .run(text, JSON.stringify(media), JSON.stringify(accountIds), new Date().toISOString(), 'queued');
  }
  db.prepare(`UPDATE feeds SET last_guid = ?, checked_at = datetime('now') WHERE id = ?`).run(newest.guid, feed.id);
}

let feedBusy = false;
async function pollFeeds() {
  if (feedBusy) return;
  feedBusy = true;
  try {
    const feeds = db.prepare('SELECT * FROM feeds WHERE enabled = 1').all();
    for (const f of feeds) {
      try { await pollFeed(f); } catch (e) { console.error(`feed ${f.url}: ${e.message}`); }
    }
  } finally { feedBusy = false; }
}

export function startQueue() {
  setInterval(tick, 15000);
  setTimeout(tick, 3000);
  setInterval(pollFeeds, 10 * 60 * 1000);
  setTimeout(pollFeeds, 20000);
}
