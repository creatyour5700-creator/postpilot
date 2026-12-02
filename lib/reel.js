import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA_DIR, FONT_DIR, MEDIA_DIR, TMP_DIR, db, getSetting } from './db.js';
import { writeScript, langInfo } from './ai.js';

function run(cmd, args, { cwd = process.cwd(), timeout = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    const timer = timeout ? setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`${cmd} timed out`)); }, timeout) : null;
    p.on('error', e => { if (timer) clearTimeout(timer); reject(e); });
    p.on('close', code => {
      if (timer) clearTimeout(timer);
      if (code === 0) resolve({ out, err });
      else reject(new Error(`${cmd} exited ${code}: ${err.slice(-600)}`));
    });
  });
}

export async function probeDuration(file) {
  const { out } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  const d = parseFloat(String(out).trim());
  if (!isFinite(d) || d <= 0) throw new Error('Could not read audio duration');
  return d;
}

function wrap(text, width) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length <= width) cur = (cur + ' ' + w).trim();
    else { if (cur) lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines.join('\n');
}

function filterPath(p) {
  return p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '$1\\:');
}

const startedJobs = new Set();

export function createReelJob(input) {
  const info = db.prepare(`INSERT INTO jobs(type, status, input, log) VALUES('reel','queued',?, '')`).run(JSON.stringify(input));
  const id = Number(info.lastInsertRowid);
  setTimeout(() => runReelJob(id).catch(() => {}), 10);
  return id;
}

function log(jobId, line) {
  const row = db.prepare('SELECT log FROM jobs WHERE id = ?').get(jobId);
  const next = (row?.log || '') + `[${new Date().toLocaleTimeString('en-GB')}] ${line}\n`;
  db.prepare(`UPDATE jobs SET log = ?, updated_at = datetime('now') WHERE id = ?`).run(next.slice(-8000), jobId);
}

function setStatus(jobId, status, extra = {}) {
  db.prepare(`UPDATE jobs SET status = ?, result = COALESCE(?, result), error = COALESCE(?, error), updated_at = datetime('now') WHERE id = ?`)
    .run(status, extra.result || null, extra.error || null, jobId);
}

export async function runReelJob(jobId) {
  if (startedJobs.has(jobId)) return;
  startedJobs.add(jobId);
  const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
  if (!job || job.status === 'done') { startedJobs.delete(jobId); return; }
  const input = JSON.parse(job.input || '{}');
  const workDir = path.join(TMP_DIR, `reel-${jobId}`);
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });

  try {
    setStatus(jobId, 'running');
    const lang = input.lang || 'hinglish';
    const voice = input.voice || langInfo(lang).voice;
    const lineCount = Math.min(Math.max(Number(input.lines) || 5, 3), 10);

    log(jobId, 'Writing the script…');
    const script = await writeScript({ idea: input.idea, lang, lines: lineCount });
    log(jobId, `Script ready: ${script.lines.length} lines.`);

    const font = path.join(FONT_DIR, langInfo(lang).font);
    const fontArg = fs.existsSync(font) ? font : path.join(FONT_DIR, 'arialbd.ttf');

    const segments = [];
    const audioParts = [];

    for (let i = 0; i < script.lines.length; i++) {
      const line = script.lines[i];
      const n = String(i + 1).padStart(2, '0');
      log(jobId, `Line ${i + 1}/${script.lines.length}: voice…`);

      const txtFile = path.join(workDir, `line-${n}.txt`);
      fs.writeFileSync(txtFile, line.text, 'utf8');
      const mp3 = path.join(workDir, `line-${n}.mp3`);
      await run('python', ['-m', 'edge_tts', '--voice', voice, '--rate=-4%', '--file', txtFile, '--write-media', mp3], { timeout: 180000 });

      const dur = (await probeDuration(mp3)) + 0.35;

      log(jobId, `Line ${i + 1}/${script.lines.length}: photo…`);
      const imgFile = path.join(workDir, `img-${n}.jpg`);
      await fetchImage(line.imagePrompt, imgFile, input.style || '');

      log(jobId, `Line ${i + 1}/${script.lines.length}: rendering…`);
      const seg = path.join(workDir, `seg-${n}.mp4`);
      const capFile = path.join(workDir, `cap-${n}.txt`);
      const charsPerLine = /[\u0900-\u097F]/.test(line.text) ? 20 : 24;
      fs.writeFileSync(capFile, wrap(line.text, charsPerLine), 'utf8');

      const frames = Math.ceil(dur * 30);
      const vf = [
        'scale=1350:2400:force_original_aspect_ratio=increase',
        'crop=1350:2400',
        `zoompan=z='min(zoom+0.0006,1.12)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1080x1920:fps=30`,
        `drawtext=fontfile='${filterPath(fontArg)}':textfile='${filterPath(capFile)}':fontcolor=white:fontsize=54:line_spacing=14:box=1:boxcolor=black@0.38:boxborderw=26:x=(w-text_w)/2:y=h-430:borderw=2:bordercolor=black@0.55`,
        `fade=t=in:st=0:d=0.25`,
        `fade=t=out:st=${Math.max(dur - 0.3, 0.1).toFixed(2)}:d=0.3`
      ].join(',');

      await run('ffmpeg', [
        '-y', '-loop', '1', '-t', dur.toFixed(2), '-i', imgFile,
        '-vf', vf, '-frames:v', String(frames), '-r', '30',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
        '-an', seg
      ], { timeout: 300000 });
      segments.push(seg);

      const audioSeg = path.join(workDir, `aud-${n}.m4a`);
      await run('ffmpeg', [
        '-y', '-i', mp3, '-af', `apad=pad_dur=0.35,aresample=44100`, '-t', dur.toFixed(2),
        '-c:a', 'aac', '-b:a', '160k', '-ac', '2', audioSeg
      ], { timeout: 120000 });
      audioParts.push(audioSeg);
    }

    log(jobId, 'Joining clips…');
    const listFile = path.join(workDir, 'segments.txt');
    fs.writeFileSync(listFile, segments.map(f => `file '${f.replace(/\\/g, '/')}'`).join('\n'));
    const videoOnly = path.join(workDir, 'video.mp4');
    await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', videoOnly], { timeout: 300000 });

    const audioList = path.join(workDir, 'audio.txt');
    fs.writeFileSync(audioList, audioParts.map(f => `file '${f.replace(/\\/g, '/')}'`).join('\n'));
    const fullAudio = path.join(workDir, 'audio.m4a');
    await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', audioList, '-c', 'copy', fullAudio], { timeout: 180000 });

    const outName = `reel-${Date.now()}.mp4`;
    const outFile = path.join(MEDIA_DIR, outName);
    log(jobId, 'Adding sound and finishing…');
    await run('ffmpeg', [
      '-y', '-i', videoOnly, '-i', fullAudio,
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart', outFile
    ], { timeout: 300000 });

    const sizeMb = fs.statSync(outFile).size / 1024 / 1024;
    if (sizeMb > 0.2) fs.rmSync(workDir, { recursive: true, force: true });

    setStatus(jobId, 'done', {
      result: JSON.stringify({
        video: `/media/${outName}`,
        title: script.title,
        lines: script.lines,
        sizeMb: Number(sizeMb.toFixed(2))
      })
    });
    log(jobId, 'Done.');
  } catch (e) {
    log(jobId, 'Error: ' + e.message);
    setStatus(jobId, 'error', { error: e.message });
  } finally {
    startedJobs.delete(jobId);
  }
}

async function downloadImage(url, outFile) {
  const res = await fetch(url, {
    headers: { 'user-agent': 'PostPilot/1.0' },
    signal: AbortSignal.timeout(120000),
    redirect: 'follow'
  });
  if (!res.ok) throw new Error(`image ${res.status}`);
  const type = res.headers.get('content-type') || '';
  if (!type.startsWith('image/')) throw new Error('not an image');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 8000) throw new Error('image too small');
  fs.writeFileSync(outFile, buf);
  return true;
}

async function fromOpenverse(prompt, outFile) {
  const q = encodeURIComponent(prompt.replace(/[^\w\s,]/g, ' ').trim().slice(0, 120));
  const res = await fetch(`https://api.openverse.org/v1/images/?q=${q}&page_size=12&mature=false`, {
    headers: { 'user-agent': 'PostPilot/1.0' },
    signal: AbortSignal.timeout(60000)
  });
  if (!res.ok) throw new Error(`openverse ${res.status}`);
  const data = await res.json();
  const candidates = (data.results || [])
    .filter(r => r.url && (r.width || 0) >= 400 && (r.height || 0) >= 400)
    .sort((a, b) => (b.height / Math.max(b.width, 1)) - (a.height / Math.max(a.width, 1)))
    .slice(0, 6);
  for (const c of candidates) {
    try { await downloadImage(c.url, outFile); return true; } catch {}
  }
  throw new Error('no usable photo');
}

async function fromWikimedia(prompt, outFile) {
  const q = encodeURIComponent(prompt.trim().slice(0, 80));
  const u = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${q}` +
    `&gsrnamespace=6&gsrlimit=8&prop=imageinfo&iiprop=url|size&iiurlwidth=1200&format=json&origin=*`;
  const res = await fetch(u, {
    headers: { 'user-agent': 'PostPilot/1.0 (personal media tool)' },
    signal: AbortSignal.timeout(60000)
  });
  if (!res.ok) throw new Error(`wikimedia ${res.status}`);
  const data = await res.json();
  const pages = Object.values(data?.query?.pages || {});
  const candidates = pages
    .map(p => p.imageinfo?.[0])
    .filter(i => i && i.thumburl)
    .slice(0, 5);
  for (const c of candidates) {
    try { await downloadImage(c.thumburl, outFile); return true; } catch {}
  }
  throw new Error('no usable photo');
}

async function fromPexels(prompt, outFile, key) {
  const q = encodeURIComponent(prompt.split(',')[0].slice(0, 60));
  const res = await fetch(`https://api.pexels.com/v1/search?query=${q}&orientation=portrait&per_page=6`, {
    headers: { authorization: key },
    signal: AbortSignal.timeout(60000)
  });
  if (!res.ok) throw new Error(`pexels ${res.status}`);
  const data = await res.json();
  for (const p of (data.photos || [])) {
    try { await downloadImage(p.src.portrait || p.src.large2x, outFile); return true; } catch {}
  }
  throw new Error('no usable photo');
}

async function fromPollinations(prompt, outFile, style) {
  const seed = Math.floor(Math.random() * 1e6);
  const full = style ? `${prompt}, ${style}` : prompt;
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(full)}?width=1080&height=1920&nologo=true&seed=${seed}`;
  await downloadImage(url, outFile);
}

async function fetchImage(prompt, outFile, style) {
  const pexelsKey = (await import('./db.js')).getSetting('pexels_key', '');
  const clean = String(prompt || '').replace(/["'()]/g, ' ').replace(/\s+/g, ' ').trim();
  const words = clean.split(' ').filter(Boolean);
  const shortQuery = words.slice(0, 5).join(' ');
  const tinyQuery = words.slice(0, 3).join(' ');
  const queries = [...new Set([clean.slice(0, 70), shortQuery, tinyQuery])].filter(q => q.length > 2);

  const tries = [];
  if (pexelsKey) tries.push(() => fromPexels(shortQuery || clean, outFile, pexelsKey));
  for (const q of queries) tries.push(() => fromOpenverse(q, outFile));
  for (const q of queries) tries.push(() => fromWikimedia(q, outFile));
  tries.push(() => fromPollinations(prompt, outFile, style));
  tries.push(() => downloadImage(`https://picsum.photos/seed/${encodeURIComponent(tinyQuery || 'postpilot')}/1080/1920`, outFile));

  const errors = [];
  for (const t of tries) {
    try { await t(); return; } catch (e) { errors.push(e.message); }
  }
  throw new Error('Could not get a photo: ' + errors.slice(-2).join(', '));
}
