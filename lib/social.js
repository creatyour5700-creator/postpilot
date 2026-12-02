import fs from 'node:fs';
import path from 'node:path';
import { getSetting } from './db.js';

const UA = { 'user-agent': 'PostPilot/1.0' };

function publicUrl(media) {
  const base = (getSetting('public_base_url', '') || '').replace(/\/$/, '');
  if (!base) throw new Error('Public site URL is not set (Settings → Public site URL). Instagram needs a public link for media.');
  return `${base}${media.url}`;
}

async function tg(account, method, params, files = {}) {
  const token = account.config.botToken;
  if (!token) throw new Error('Bot token missing');
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) form.append(k, String(v));
  for (const [k, file] of Object.entries(files)) {
    form.append(k, new Blob([fs.readFileSync(file.path)], { type: file.type }), file.name);
  }
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', body: form, signal: AbortSignal.timeout(180000) });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(`Telegram: ${data.description || res.status}`);
  return data;
}

async function publishTelegram(account, text, media) {
  const chat_id = account.config.chatId;
  if (!chat_id) throw new Error('Chat ID missing');
  if (!media.length) {
    return tg(account, 'sendMessage', { chat_id, text, disable_web_page_preview: false });
  }
  let first = true;
  for (const m of media) {
    const isVideo = m.type === 'video';
    const method = isVideo ? 'sendVideo' : 'sendPhoto';
    const field = isVideo ? 'video' : 'photo';
    await tg(account, method, {
      chat_id,
      caption: first ? text : undefined,
      parse_mode: undefined
    }, { [field]: { path: m.path, type: isVideo ? 'video/mp4' : 'image/jpeg', name: path.basename(m.path) } });
    first = false;
  }
  if (!first && media.length > 1) await tg(account, 'sendMessage', { chat_id, text: text ? text : ' ', disable_web_page_preview: true });
  return { ok: true };
}

async function publishFacebook(account, text, media) {
  const pageId = account.config.pageId;
  const token = account.config.pageToken;
  if (!pageId || !token) throw new Error('Page ID or Page access token missing');
  const base = `https://graph.facebook.com/v21.0/${pageId}`;

  if (!media.length) {
    const res = await fetch(`${base}/feed`, {
      method: 'POST',
      headers: UA,
      body: new URLSearchParams({ message: text, access_token: token })
    });
    const data = await res.json();
    if (data.error) throw new Error(`Facebook: ${data.error.message}`);
    return data;
  }

  // Multiple photos -> upload unpublished, then one feed post with attachments
  if (media.length > 1 && media.every(m => m.type !== 'video')) {
    const ids = [];
    for (const m of media.slice(0, 10)) {
      const form = new FormData();
      form.append('published', 'false');
      form.append('access_token', token);
      form.append('source', new Blob([fs.readFileSync(m.path)], { type: 'image/jpeg' }), path.basename(m.path));
      const res = await fetch(`${base}/photos`, { method: 'POST', body: form });
      const data = await res.json();
      if (data.error) throw new Error(`Facebook photo: ${data.error.message}`);
      ids.push({ media_fbid: data.id });
    }
    const body = new URLSearchParams({ message: text, access_token: token });
    ids.forEach((obj, i) => body.append(`attached_media[${i}]`, JSON.stringify(obj)));
    const res = await fetch(`${base}/feed`, { method: 'POST', headers: UA, body });
    const data = await res.json();
    if (data.error) throw new Error(`Facebook: ${data.error.message}`);
    return data;
  }

  const m = media[0];
  if (m.type === 'video') {
    const form = new FormData();
    form.append('description', text);
    form.append('access_token', token);
    form.append('source', new Blob([fs.readFileSync(m.path)], { type: 'video/mp4' }), path.basename(m.path));
    const res = await fetch(`${base}/videos`, { method: 'POST', body: form, signal: AbortSignal.timeout(300000) });
    const data = await res.json();
    if (data.error) throw new Error(`Facebook video: ${data.error.message}`);
    return data;
  }
  const form = new FormData();
  form.append('caption', text);
  form.append('access_token', token);
  form.append('source', new Blob([fs.readFileSync(m.path)], { type: 'image/jpeg' }), path.basename(m.path));
  const res = await fetch(`${base}/photos`, { method: 'POST', body: form });
  const data = await res.json();
  if (data.error) throw new Error(`Facebook photo: ${data.error.message}`);
  return data;
}

async function publishInstagram(account, text, media) {
  const igId = account.config.igId;
  const token = account.config.pageToken;
  if (!igId || !token) throw new Error('Instagram account ID or token missing');
  if (!media.length) throw new Error('Instagram needs at least one image or video');
  const m = media[0];
  const isVideo = m.type === 'video';
  const params = isVideo
    ? { media_type: 'REELS', video_url: publicUrl(m), caption: text, access_token: token }
    : { image_url: publicUrl(m), caption: text, access_token: token };
  const create = await fetch(`https://graph.facebook.com/v21.0/${igId}/media`, {
    method: 'POST', headers: UA, body: new URLSearchParams(params), signal: AbortSignal.timeout(180000)
  });
  const created = await create.json();
  if (created.error) throw new Error(`Instagram: ${created.error.message}`);
  // Instagram needs a short processing window for videos
  const waitMs = isVideo ? 25000 : 4000;
  await new Promise(r => setTimeout(r, waitMs));
  const pub = await fetch(`https://graph.facebook.com/v21.0/${igId}/media_publish`, {
    method: 'POST', headers: UA, body: new URLSearchParams({ creation_id: created.id, access_token: token })
  });
  const data = await pub.json();
  if (data.error) throw new Error(`Instagram publish: ${data.error.message}`);
  return data;
}

async function publishWordpress(account, text, media) {
  const { baseUrl, username, appPassword } = account.config;
  if (!baseUrl || !username || !appPassword) throw new Error('WordPress URL, username or application password missing');
  const lines = String(text).split('\n');
  const title = (lines[0] || 'New post').replace(/^#+\s*/, '').slice(0, 120);
  let html = lines.slice(1).join('\n').split('\n').map(p => p.trim()).filter(Boolean).map(p => `<p>${escapeHtml(p)}</p>`).join('\n');
  if (media.length) html += '\n' + media.filter(m => m.type !== 'video').map(m => `<p><img src="${publicUrl(m)}" alt="" /></p>`).join('\n');
  const res = await fetch(`${baseUrl.replace(/\/$/, '')}/wp-json/wp/v2/posts`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Basic ' + Buffer.from(`${username}:${appPassword}`).toString('base64')
    },
    body: JSON.stringify({ title, content: html, status: 'publish' })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`WordPress: ${data.message || res.status}`);
  return { id: data.id, link: data.link };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function publishBluesky(account, text, media) {
  const { handle, appPassword } = account.config;
  if (!handle || !appPassword) throw new Error('Bluesky handle and app password required');
  const sessRes = await fetch('https://bsky.social/xrpc/com.atproto.server.createSession', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: handle, password: appPassword })
  });
  const session = await sessRes.json();
  if (session.error) throw new Error(`Bluesky login: ${session.message || session.error}`);

  const images = [];
  for (const m of media.filter(x => x.type === 'image').slice(0, 4)) {
    const buf = fs.readFileSync(m.path);
    const up = await fetch('https://bsky.social/xrpc/com.atproto.repo.uploadBlob', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${session.accessJwt}`,
        'content-type': 'image/jpeg'
      },
      body: buf
    });
    const upData = await up.json();
    if (upData.blob) images.push({ alt: '', image: upData.blob });
  }

  const record = {
    $type: 'app.bsky.feed.post',
    text: String(text).slice(0, 300),
    createdAt: new Date().toISOString(),
    ...(images.length ? { embed: { $type: 'app.bsky.embed.images', images } } : {})
  };
  const res = await fetch('https://bsky.social/xrpc/com.atproto.repo.createRecord', {
    method: 'POST',
    headers: { authorization: `Bearer ${session.accessJwt}`, 'content-type': 'application/json' },
    body: JSON.stringify({ repo: session.did, collection: 'app.bsky.feed.post', record })
  });
  const data = await res.json();
  if (data.error) throw new Error(`Bluesky: ${data.message || data.error}`);
  return { id: data.uri };
}

export const PUBLISHERS = {
  telegram: publishTelegram,
  facebook: publishFacebook,
  instagram: publishInstagram,
  wordpress: publishWordpress,
  bluesky: publishBluesky
};

export async function publishToAccount(account, text, media) {
  const fn = PUBLISHERS[account.type];
  if (!fn) {
    if (account.type === 'x') {
      return { manual: true, link: `https://twitter.com/intent/tweet?text=${encodeURIComponent(text.slice(0, 250))}` };
    }
    throw new Error(`Posting to ${account.type} is not supported yet`);
  }
  return fn(account, text, media || []);
}
