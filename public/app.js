const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const state = {
  user: null,
  accounts: [],
  posts: [],
  jobs: [],
  feeds: [],
  settings: {},
  langs: [],
  needsSetup: false,
  composeMedia: [],
  feedIds: new Set(),
  activeJob: null,
  pollTimer: null
};

async function api(path, body, method) {
  const res = await fetch(path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

function whenLabel(iso) {
  const d = new Date(iso);
  const now = new Date();
  const opts = { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' };
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleString(undefined, sameYear ? opts : { ...opts, year: 'numeric' });
}

function statusBadge(s) {
  return `<span class="badge ${esc(s)}">${esc(s === 'sent' ? 'sent' : s === 'queued' ? 'scheduled' : s)}</span>`;
}

/* ---------------- boot ---------------- */
async function boot() {
  const data = await api('/api/state');
  Object.assign(state, data);
  $('#loader').hidden = true;

  if (data.needsSetup) return showAuth('setup');
  if (!data.user) return showAuth('login');
  $('#authScreen').hidden = true;
  $('#app').hidden = false;
  $('#userEmail').textContent = data.user.email;
  fillLangSelects();
  renderAll();
  loadTrends();
  scheduleRefresh();
}

function showAuth(mode) {
  state.needsSetup = mode === 'setup';
  $('#authScreen').hidden = false;
  $('#app').hidden = true;
  $('#authSub').textContent = mode === 'setup'
    ? 'Create your admin account to get started'
    : 'Sign in to your dashboard';
  $('#authBtn').textContent = mode === 'setup' ? 'Create account' : 'Sign in';
  $('#authPass2Wrap').hidden = mode !== 'setup';
}

$('#authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#authEmail').value.trim();
  const password = $('#authPass').value;
  $('#authError').textContent = '';
  try {
    if (state.needsSetup) {
      if (password.length < 6) throw new Error('Password must be at least 6 characters');
      if (password !== $('#authPass2').value) throw new Error('Passwords do not match');
      await api('/api/setup', { email, password });
    } else {
      await api('/api/login', { email, password });
    }
    location.reload();
  } catch (err) {
    $('#authError').textContent = err.message;
  }
});

$('#logoutBtn').addEventListener('click', async () => {
  await api('/api/logout', {});
  location.reload();
});

/* ---------------- navigation ---------------- */
function go(view) {
  $$('.navlink').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  $$('.view').forEach(v => { v.hidden = v.id !== `view-${view}`; });
  if (view === 'reels') renderReels();
  if (view === 'compose') renderCompose();
}

$$('.navlink').forEach(b => b.addEventListener('click', () => go(b.dataset.view)));
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-go]');
  if (el) go(el.dataset.go);
});

/* ---------------- render ---------------- */
function fillLangSelects() {
  const opts = (state.langs || []).map(l => `<option value="${esc(l.code)}">${esc(l.name)}</option>`).join('');
  $('#cLang').innerHTML = opts;
  $('#rLang').innerHTML = opts;
  const trOpts = (state.langs || []).filter(l => l.code !== 'hinglish').map(l => `<option value="${esc(l.code)}">${esc(l.name)}</option>`).join('');
  if ($('#tTrLang')) $('#tTrLang').innerHTML = trOpts;
  $('#cLang').value = 'hinglish';
  $('#rLang').value = 'hinglish';
  if ($('#tTrLang')) $('#tTrLang').value = 'en';
}

function renderAll() {
  renderDashboard();
  renderCompose();
  renderAccounts();
  renderFeeds();
  renderSettings();
  renderReels();
}

function renderDashboard() {
  const sent = state.posts.filter(p => p.status === 'sent').length;
  const queued = state.posts.filter(p => p.status === 'queued' || p.status === 'sending').length;
  const reels = state.jobs.filter(j => j.type === 'reel' && j.status === 'done').length;
  $('#statAccounts').textContent = state.accounts.length;
  $('#statQueued').textContent = queued;
  $('#statSent').textContent = sent;
  $('#statReels').textContent = reels;

  const up = state.posts
    .filter(p => p.status === 'queued' || p.status === 'sending')
    .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))
    .slice(0, 5);
  $('#upNext').innerHTML = up.length ? up.map(p => `
    <div class="item">
      <div class="item-text">${esc(p.text.slice(0, 140)) || (p.media.length ? '📷 Media post' : '')}</div>
      <div class="item-meta">${statusBadge(p.status)} <span>${whenLabel(p.scheduled_at)}</span>
        <button class="linkbtn" data-send-now="${p.id}">Send now</button>
        <button class="linkbtn" data-cancel="${p.id}">Cancel</button>
      </div>
    </div>`).join('') : '<div class="empty">Nothing scheduled yet.</div>';

  const recent = state.posts.slice(0, 6);
  $('#recent').innerHTML = recent.length ? recent.map(p => `
    <div class="item">
      <div class="item-text">${esc(p.text.slice(0, 140)) || '📷 Media post'}</div>
      <div class="item-meta">${statusBadge(p.status)} <span>${p.posted_at ? whenLabel(p.posted_at + 'Z') : whenLabel(p.scheduled_at)}</span></div>
    </div>`).join('') : '<div class="empty">No posts yet.</div>';
}

document.addEventListener('click', async (e) => {
  const send = e.target.closest('[data-send-now]');
  if (send) {
    try { await api(`/api/posts/${send.dataset.sendNow}/now`, {}); toast('Sending now…'); setTimeout(refresh, 1500); }
    catch (err) { toast(err.message); }
  }
  const cancel = e.target.closest('[data-cancel]');
  if (cancel) {
    await api(`/api/posts/${cancel.dataset.cancel}`, {}, 'DELETE');
    toast('Cancelled'); refresh();
  }
});

/* ---------------- compose ---------------- */
function renderCompose() {
  $('#accountPicker').innerHTML = state.accounts.length ? state.accounts.map(a => `
    <label class="check">
      <input type="checkbox" value="${a.id}" checked />
      <span>${esc(a.name)} <small>(${esc(a.type)})</small></span>
    </label>`).join('') : '';
  $('#noAccounts').hidden = state.accounts.length > 0;
  renderThumbs();
}

function renderThumbs() {
  $('#thumbs').innerHTML = state.composeMedia.map((m, i) => `
    <div class="thumb">
      ${m.type === 'video'
        ? `<video src="${esc(m.url)}" muted></video>`
        : `<img src="${esc(m.url)}" alt="" />`}
      <button type="button" data-rm-media="${i}">×</button>
    </div>`).join('');
  $('#mediaCount').textContent = state.composeMedia.length ? `${state.composeMedia.length} file(s) attached` : '';
}

document.addEventListener('click', (e) => {
  const rm = e.target.closest('[data-rm-media]');
  if (rm) {
    state.composeMedia.splice(Number(rm.dataset.rmMedia), 1);
    renderThumbs();
  }
});

$('#cFiles').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  for (const f of files) {
    if (f.size > 60 * 1024 * 1024) { toast(`${f.name} is too big (max 60 MB)`); continue; }
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = reject;
        r.readAsDataURL(f);
      });
      const res = await api('/api/upload', { dataUrl });
      state.composeMedia.push(res.media);
    } catch (err) { toast(err.message); }
  }
  e.target.value = '';
  renderThumbs();
});

const aiBtn = $('#aiWriteBtn');
aiBtn.addEventListener('click', async () => {
  const topic = $('#cTopic').value.trim();
  if (!topic) return toast('Write a topic for the AI first');
  aiBtn.disabled = true;
  aiBtn.textContent = 'Writing…';
  try {
    const res = await api('/api/ai/text', { topic, lang: $('#cLang').value });
    $('#cText').value = res.text;
  } catch (err) { toast(err.message); }
  aiBtn.disabled = false;
  aiBtn.textContent = '🪄 AI write';
});

function selectedAccounts() {
  return $$('#accountPicker input:checked').map(i => Number(i.value));
}

async function submitPost(sendNow) {
  const err = $('#composeError');
  err.textContent = '';
  const text = $('#cText').value.trim();
  const accountIds = selectedAccounts();
  if (!accountIds.length) { err.textContent = 'Choose at least one account'; return; }
  if (!text && !state.composeMedia.length) { err.textContent = 'Write something or add a photo/video'; return; }
  const when = $('#cWhen').value;
  const scheduledAt = sendNow ? new Date().toISOString() : (when ? new Date(when).toISOString() : new Date().toISOString());
  try {
    await api('/api/posts', { text, media: state.composeMedia, accountIds, scheduledAt, sendNow });
    toast(sendNow ? 'Posting now…' : 'Post scheduled');
    $('#cText').value = '';
    $('#cTopic').value = '';
    state.composeMedia = [];
    renderThumbs();
    await refresh();
    go('dashboard');
  } catch (e) { err.textContent = e.message; }
}

$('#scheduleBtn').addEventListener('click', () => submitPost(false));
$('#nowBtn').addEventListener('click', () => submitPost(true));

/* ---------------- reels ---------------- */
$('#rGo').addEventListener('click', async () => {
  const idea = $('#rIdea').value.trim();
  if (!idea) return toast('Write a video idea first');
  const btn = $('#rGo');
  btn.disabled = true;
  btn.textContent = 'Starting…';
  try {
    const res = await api('/api/reels', { idea, lang: $('#rLang').value, lines: Number($('#rLines').value) });
    state.activeJob = res.jobId;
    $('#rResult').innerHTML = '';
    $('#rLog').textContent = 'Starting…';
    pollJob();
  } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = '🎬 Make reel'; }
});

function pollJob() {
  clearTimeout(state.pollTimer);
  if (!state.activeJob) return;
  state.pollTimer = setTimeout(async () => {
    try {
      const job = await api(`/api/jobs/${state.activeJob}`);
      $('#rLog').textContent = job.log || 'Working…';
      $('#rLog').scrollTop = $('#rLog').scrollHeight;
      if (job.status === 'done') {
        renderJobResult(job);
        $('#rGo').disabled = false;
        $('#rGo').textContent = '🎬 Make reel';
        refresh();
        return;
      }
      if (job.status === 'error') {
        $('#rResult').innerHTML = `<p class="error">${esc(job.error || 'Something failed')}</p>
          <button class="btn small" id="retryReel">Retry</button>`;
        const r = $('#retryReel');
        if (r) r.onclick = async () => { await api(`/api/jobs/${job.id}/retry`, {}); pollJob(); };
        $('#rGo').disabled = false;
        $('#rGo').textContent = '🎬 Make reel';
        return;
      }
      pollJob();
    } catch (e) {
      pollJob();
    }
  }, 2500);
}

function renderJobResult(job) {
  const r = job.result || {};
  $('#rResult').innerHTML = `
    <p class="ok">Reel ready${r.sizeMb ? ` · ${r.sizeMb} MB` : ''}</p>
    <video class="reel-video" src="${esc(r.video)}" controls playsinline></video>
    <div class="row gap wrap" style="margin-top:12px">
      <a class="btn small" href="${esc(r.video)}?download=1">⬇ Download MP4</a>
      <button class="btn small" data-reel-use="${esc(r.video)}">Schedule this reel</button>
    </div>`;
}

document.addEventListener('click', (e) => {
  const use = e.target.closest('[data-reel-use]');
  if (use) {
    const url = use.dataset.reelUse;
    state.composeMedia = [{ id: url.split('/').pop(), url, type: 'video' }];
    $('#cText').value = '';
    renderThumbs();
    go('compose');
    toast('Reel attached — write a caption and schedule it');
  }
});

function renderReels() {
  const reels = state.jobs.filter(j => j.type === 'reel').slice(0, 8);
  $('#reelList').innerHTML = reels.length ? reels.map(j => {
    const r = j.result || {};
    return `<div class="item">
      <div class="item-head">
        <div class="item-text">${esc(j.input?.idea || 'Reel')}</div>
        <span class="badge ${j.status === 'done' ? 'sent' : j.status === 'error' ? 'failed' : 'queued'}">${esc(j.status)}</span>
      </div>
      <div class="item-meta">
        ${r.video ? `<a class="linkbtn" href="${esc(r.video)}" target="_blank">Watch</a>` : ''}
        <span>${whenLabel(j.created_at + 'Z')}</span>
      </div>
    </div>`;
  }).join('') : '<div class="empty">No reels yet.</div>';
}

/* ---------------- accounts ---------------- */
const ACCOUNT_FIELDS = {
  telegram: [
    { k: 'botToken', label: 'Bot token (from @BotFather)', type: 'password' },
    { k: 'chatId', label: 'Channel chat ID (e.g. @mychannel or -1001234567890)', type: 'text' }
  ],
  facebook: [
    { k: 'pageId', label: 'Page ID', type: 'text' },
    { k: 'pageToken', label: 'Page access token (long-lived)', type: 'password' }
  ],
  instagram: [
    { k: 'igId', label: 'Instagram business account ID', type: 'text' },
    { k: 'pageToken', label: 'Page access token with instagram permissions', type: 'password' }
  ],
  wordpress: [
    { k: 'baseUrl', label: 'WordPress site URL', type: 'text' },
    { k: 'username', label: 'Username', type: 'text' },
    { k: 'appPassword', label: 'Application password', type: 'password' }
  ],
  bluesky: [
    { k: 'handle', label: 'Bluesky handle (e.g. you.bsky.social)', type: 'text' },
    { k: 'appPassword', label: 'App password (Settings → App Passwords)', type: 'password' }
  ],
  x: []
};

const ACCOUNT_HELP = {
  telegram: `<b>Telegram</b> — open <code>@BotFather</code>, send <code>/newbot</code>, copy the token. Add the bot to your channel as admin. For a public channel the chat ID is <code>@yourchannel</code>.`,
  facebook: `<b>Facebook Page</b> — create an app on <code>developers.facebook.com</code>, add the Page, then get a long-lived Page access token from Graph API Explorer with <code>pages_manage_posts</code>.`,
  instagram: `<b>Instagram</b> — works with an Instagram Business account linked to a Facebook Page. Use the Page access token with <code>instagram_content_publish</code>. Your site needs to be public (Settings → Public site URL) so Instagram can fetch the media.`,
  wordpress: `<b>WordPress</b> — in your site admin go to Users → Profile → Application Passwords, create one and paste it here.`,
  bluesky: `<b>Bluesky</b> — Settings → App Passwords → create one. Use that (not your normal password). Free and instant, no approval needed.`,
  x: `<b>X (Twitter)</b> — the free API no longer allows posting. This account creates a one-tap share link instead.`
};

function renderAccountFields() {
  const type = $('#newType').value;
  const fields = ACCOUNT_FIELDS[type] || [];
  $('#accountFields').innerHTML = fields.map(f => `
    <label>${esc(f.label)}
      <input data-field="${esc(f.k)}" type="${f.type}" autocomplete="off" />
    </label>`).join('');
  $('#accountHelp').innerHTML = ACCOUNT_HELP[type] || '';
}

$('#newType').addEventListener('change', renderAccountFields);

$('#addAccountBtn').addEventListener('click', async () => {
  const type = $('#newType').value;
  const config = {};
  $$('#accountFields [data-field]').forEach(i => { config[i.dataset.field] = i.value.trim(); });
  const missing = (ACCOUNT_FIELDS[type] || []).filter(f => !config[f.k]);
  if (missing.length) { $('#accountError').textContent = 'Fill all fields'; return; }
  const names = { telegram: 'Telegram channel', facebook: 'Facebook Page', instagram: 'Instagram', wordpress: 'WordPress', bluesky: 'Bluesky', x: 'X profile' };
  try {
    await api('/api/accounts', { type, name: names[type], config });
    $('#accountError').textContent = '';
    toast('Account added');
    await refresh();
  } catch (e) { $('#accountError').textContent = e.message; }
});

function renderAccounts() {
  renderAccountFields();
  $('#accountList').innerHTML = state.accounts.length ? state.accounts.map(a => `
    <div class="item">
      <div class="item-head">
        <div><b>${esc(a.name)}</b> <span class="badge">${esc(a.type)}</span></div>
        <div class="row gap">
          <button class="btn small" data-test="${a.id}">Test</button>
          <button class="btn small danger" data-del="${a.id}">Remove</button>
        </div>
      </div>
      <div class="item-meta">${Object.entries(a.config).map(([k, v]) =>
        `<span>${esc(k)}: ${esc(String(v).slice(0, 6))}••••</span>`).join('')}</div>
    </div>`).join('') : '<div class="empty">No accounts connected yet.</div>';
  $('#feedPicker').innerHTML = state.accounts.map(a => `
    <label class="check"><input type="checkbox" value="${a.id}" ${state.feedIds.has(a.id) ? 'checked' : ''}
      onchange="toggleFeed(${a.id}, this.checked)" /><span>${esc(a.name)}</span></label>`).join('');
}

window.toggleFeed = (id, on) => { on ? state.feedIds.add(id) : state.feedIds.delete(id); };

document.addEventListener('click', async (e) => {
  const del = e.target.closest('[data-del]');
  if (del) {
    if (!confirm('Remove this account?')) return;
    await api(`/api/accounts/${del.dataset.del}`, {}, 'DELETE');
    toast('Removed'); refresh();
  }
  const test = e.target.closest('[data-test]');
  if (test) {
    test.disabled = true;
    try {
      const r = await api('/api/test-account', { id: Number(test.dataset.test) });
      toast(r.ok ? 'Test post sent ✅' : 'Failed: ' + r.error);
    } catch (err) { toast(err.message); }
    test.disabled = false;
  }
});

/* ---------------- feeds ---------------- */
$('#addFeedBtn').addEventListener('click', async () => {
  const url = $('#fUrl').value.trim();
  const accountIds = [...state.feedIds];
  const errEl = $('#feedError');
  errEl.textContent = '';
  if (!url) { errEl.textContent = 'Paste your blog link'; return; }
  if (!accountIds.length) { errEl.textContent = 'Choose at least one account'; return; }
  try {
    await api('/api/feeds', { url, accountIds, template: $('#fTemplate').value.trim() });
    $('#fUrl').value = '';
    $('#fTemplate').value = '';
    toast('Auto-share is on');
    await refresh();
  } catch (e) { errEl.textContent = e.message; }
});

function renderFeeds() {
  $('#feedList').innerHTML = state.feeds.length ? state.feeds.map(f => `
    <div class="item">
      <div class="item-head">
        <div class="item-text">${esc(f.url)}</div>
        <button class="btn small danger" data-del-feed="${f.id}">Remove</button>
      </div>
      <div class="item-meta"><span>${f.checked_at ? 'Last checked ' + whenLabel(f.checked_at + 'Z') : 'Waiting for first check'}</span></div>
    </div>`).join('') : '<div class="empty">No sources yet.</div>';
}

document.addEventListener('click', async (e) => {
  const del = e.target.closest('[data-del-feed]');
  if (del) {
    await api(`/api/feeds/${del.dataset.delFeed}`, {}, 'DELETE');
    toast('Removed'); refresh();
  }
});

/* ---------------- settings ---------------- */
const SETTINGS_FIELDS = [
  ['sProvider', 'ai_provider'], ['sGemini', 'gemini_key'], ['sBase', 'openai_base'],
  ['sOpenai', 'openai_key'], ['sPexels', 'pexels_key'], ['sPublic', 'public_base_url'], ['sBrand', 'brand_name']
];

function renderSettings() {
  const s = state.settings || {};
  for (const [el, key] of SETTINGS_FIELDS) {
    const input = $('#' + el);
    if (!input) continue;
    if (key === 'gemini_key' || key === 'openai_key' || key === 'pexels_key') {
      input.placeholder = s[key + '_set'] ? 'Saved — leave empty to keep' : 'Not set';
      input.value = '';
    } else {
      input.value = s[key] || '';
    }
  }
  $('#sProvider').value = s.ai_provider || 'pollinations';
}

$('#saveSettings').addEventListener('click', async () => {
  const body = {};
  for (const [el, key] of SETTINGS_FIELDS) {
    const v = $('#' + el).value.trim();
    if ((key === 'gemini_key' || key === 'openai_key' || key === 'pexels_key') && !v) continue;
    body[key] = v;
  }
  try {
    const r = await api('/api/settings', body);
    state.settings = r.settings;
    $('#settingsOk').textContent = 'Saved';
    setTimeout(() => { $('#settingsOk').textContent = ''; }, 2000);
    renderSettings();
  } catch (e) { toast(e.message); }
});

/* ---------------- video tools ---------------- */
const toolState = { shortsFile: null, trFile: null, jobId: null, timer: null };

async function uploadVideoFile(file, labelEl) {
  if (file.size > 90 * 1024 * 1024) throw new Error('Video is too big (max 90 MB)');
  labelEl.textContent = 'Uploading…';
  const dataUrl = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
  const res = await api('/api/upload', { dataUrl });
  labelEl.textContent = file.name;
  return res.media.id;
}

$('#tShortsFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try { toolState.shortsFile = await uploadVideoFile(f, $('#tShortsName')); }
  catch (err) { toast(err.message); $('#tShortsName').textContent = ''; }
});

$('#tTrFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try { toolState.trFile = await uploadVideoFile(f, $('#tTrName')); }
  catch (err) { toast(err.message); $('#tTrName').textContent = ''; }
});

async function startToolJob(url, body) {
  try {
    const res = await api(url, body);
    toolState.jobId = res.jobId;
    $('#tResult').innerHTML = '';
    $('#tLog').textContent = 'Starting…';
    pollToolJob();
  } catch (e) { toast(e.message); }
}

$('#tShortsGo').addEventListener('click', () => {
  if (!toolState.shortsFile) return toast('Choose a video first');
  startToolJob('/api/tools/shorts', {
    mediaId: toolState.shortsFile,
    clips: Number($('#tClips').value),
    clipLength: Number($('#tLen').value)
  });
});

$('#tTrGo').addEventListener('click', () => {
  if (!toolState.trFile) return toast('Choose a video first');
  startToolJob('/api/tools/translate', {
    mediaId: toolState.trFile,
    targetLang: $('#tTrLang').value
  });
});

function pollToolJob() {
  clearTimeout(toolState.timer);
  if (!toolState.jobId) return;
  toolState.timer = setTimeout(async () => {
    try {
      const job = await api(`/api/jobs/${toolState.jobId}`);
      $('#tLog').textContent = job.log || 'Working…';
      $('#tLog').scrollTop = $('#tLog').scrollHeight;
      if (job.status === 'done') return renderToolResult(job);
      if (job.status === 'error') {
        $('#tResult').innerHTML = `<p class="error">${esc(job.error || 'Failed')}</p>`;
        return;
      }
      pollToolJob();
    } catch { pollToolJob(); }
  }, 3000);
}

function renderToolResult(job) {
  const r = job.result || {};
  if (Array.isArray(r.clips)) {
    $('#tResult').innerHTML = `<p class="ok">${r.clips.length} shorts ready</p>
      <div class="thumbs">${r.clips.map((c, i) => `
        <div style="width:190px">
          <video class="reel-video" src="${esc(c.video)}" controls playsinline></video>
          <div class="row gap" style="margin:8px 0 16px">
            <a class="btn small" href="${esc(c.video)}?download=1">⬇</a>
            <button class="btn small" data-reel-use="${esc(c.video)}">Schedule</button>
          </div>
        </div>`).join('')}</div>`;
    return;
  }
  if (r.video) {
    $('#tResult').innerHTML = `<p class="ok">Video ready</p>
      <video class="reel-video" src="${esc(r.video)}" controls playsinline></video>
      <div class="row gap wrap" style="margin-top:12px">
        <a class="btn small" href="${esc(r.video)}?download=1">⬇ Download</a>
        <button class="btn small" data-reel-use="${esc(r.video)}">Schedule</button>
      </div>`;
  }
}

/* ---------------- trends ---------------- */
async function loadTrends() {
  const list = $('#trendList');
  if (!list) return;
  list.innerHTML = '<span class="muted small">Loading…</span>';
  try {
    const r = await api(`/api/trending?geo=${$('#trendGeo').value}`);
    if (!r.items.length) { list.innerHTML = `<span class="muted small">${esc(r.error || 'Nothing trending right now')}</span>`; return; }
    list.innerHTML = r.items.map(t => `
      <button class="btn small" data-trend="${esc(t.title)}" title="${esc(t.news || '')}">
        ${esc(t.title)} <span class="muted small">${esc(t.traffic || '')}</span>
      </button>`).join('');
  } catch (e) {
    list.innerHTML = `<span class="muted small">${esc(e.message)}</span>`;
  }
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-trend]');
  if (t) {
    go('compose');
    $('#cTopic').value = t.dataset.trend;
    $('#cTopic').focus();
    toast('Topic added — now press AI write');
  }
  if (e.target.closest('#trendRefresh')) loadTrends();
});

/* ---------------- refresh ---------------- */
async function refresh() {
  try {
    const data = await api('/api/state');
    Object.assign(state, {
      accounts: data.accounts,
      posts: data.posts,
      jobs: data.jobs,
      feeds: data.feeds,
      settings: data.settings
    });
    renderDashboard();
    renderCompose();
    renderAccounts();
    renderFeeds();
    renderReels();
  } catch {}
}

function scheduleRefresh() {
  setInterval(() => {
    if (document.hidden) return;
    if (state.activeJob) return;
    refresh();
  }, 20000);
}

boot().catch(e => {
  $('#loader').textContent = 'Could not load: ' + e.message;
});
