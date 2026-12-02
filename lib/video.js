import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';import { FONT_DIR, MEDIA_DIR, TMP_DIR, db } from './db.js';
import { chat, langInfo } from './ai.js';

function run(cmd, args, { timeout = 0, cwd = process.cwd() } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    const timer = timeout ? setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`${cmd} timed out`)); }, timeout) : null;
    p.on('error', e => { if (timer) clearTimeout(timer); reject(e); });
    p.on('close', code => {
      if (timer) clearTimeout(timer);
      code === 0 ? resolve({ out, err }) : reject(new Error(`${cmd} failed: ${err.slice(-500)}`));
    });
  });
}

export async function probe(file) {
  const { out } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=width,height', '-of', 'json', file]);
  const data = JSON.parse(out);
  return {
    duration: Number(data.format?.duration || 0),
    width: data.streams?.[0]?.width || 0,
    height: data.streams?.[0]?.height || 0
  };
}

export async function transcribe(file, lang = 'auto') {
  const out = path.join(TMP_DIR, `stt-${Date.now()}.json`);
  await run('python', ['lib/transcribe.py', file, out, lang], { timeout: 30 * 60 * 1000 });
  const data = JSON.parse(fs.readFileSync(out, 'utf8'));
  fs.rmSync(out, { force: true });
  return data;
}

function tc(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const cs = Math.round((sec - Math.floor(sec)) * 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export function buildAss(segments, { font = 'Arial', width = 1080, height = 1920, fontSize = 54, offset = 0 } = {}) {
  const lines = segments.map(s => {
    const text = String(s.text).replace(/[{}]/g, '').replace(/\n/g, '\\N');
    const start = Math.max(0, s.start - offset);
    const end = Math.max(start + 0.4, s.end - offset);
    return `Dialogue: 0,${tc(start)},${tc(end)},Default,,0,0,0,,${text}`;
  }).join('\n');
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${font},${fontSize},&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,3,2,2,60,60,120,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines}
`;
}

const FONT_NAME = {
  hi: 'Noto Sans Devanagari',
  ur: 'Noto Sans Devanagari',
  hinglish: 'Arial',
  en: 'Arial'
};

function assFilter(assFile, font) {
  const p = assFile.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '$1\\:');
  const fonts = path.join(FONT_DIR).replace(/\\/g, '/').replace(/^([A-Za-z]):/, '$1\\:');
  return `ass='${p}':fontsdir='${fonts}'`;
}

function jobLog(id, line) {
  const row = db.prepare('SELECT log FROM jobs WHERE id = ?').get(id);
  const next = (row?.log || '') + `[${new Date().toLocaleTimeString('en-GB')}] ${line}\n`;
  db.prepare(`UPDATE jobs SET log = ?, updated_at = datetime('now') WHERE id = ?`).run(next.slice(-9000), id);
}

function jobStatus(id, status, extra = {}) {
  db.prepare(`UPDATE jobs SET status = ?, result = COALESCE(?, result), error = COALESCE(?, error), updated_at = datetime('now') WHERE id = ?`)
    .run(status, extra.result || null, extra.error || null, id);
}

/* ---------------- long video -> shorts ---------------- */
export async function runShortsJob(id) {
  const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
  const input = JSON.parse(job.input || '{}');
  const src = path.join(MEDIA_DIR, path.basename(input.mediaId || ''));
  const work = path.join(TMP_DIR, `shorts-${id}`);
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  try {
    jobStatus(id, 'running');
    jobLog(id, 'Reading the video…');
    const meta = await probe(src);
    jobLog(id, `Length ${meta.duration.toFixed(0)}s — listening to the speech (this can take a few minutes)…`);
    const stt = await transcribe(src, input.lang || 'auto');
    if (!stt.segments.length) throw new Error('No speech found in this video');
    jobLog(id, `Understood ${stt.segments.length} speech parts (${stt.language}).`);

    const maxClips = Math.min(Math.max(Number(input.clips) || 3, 1), 5);
    const target = Math.max(20, Math.min(Number(input.clipLength) || 35, 60));
    const chunks = [];
    let cur = [];
    for (const seg of stt.segments) {
      cur.push(seg);
      if (seg.end - cur[0].start >= target) { chunks.push(cur); cur = []; }
    }
    if (cur.length) { if (chunks.length < maxClips) chunks.push(cur); else chunks[chunks.length - 1].push(...cur); }

    const chosen = chunks
      .map(c => ({ c, words: c.reduce((n, s) => n + s.text.split(/\s+/).length, 0) }))
      .sort((a, b) => b.words - a.words)
      .slice(0, maxClips)
      .sort((a, b) => a.c[0].start - b.c[0].start)
      .map(x => x.c);

    const font = FONT_NAME[stt.language] || 'Arial';
    const results = [];
    for (let i = 0; i < chosen.length; i++) {
      const segs = chosen[i];
      const start = Math.max(0, segs[0].start - 0.25);
      const end = Math.min(meta.duration, segs[segs.length - 1].end + 0.35);
      jobLog(id, `Cutting clip ${i + 1}/${chosen.length} (${(end - start).toFixed(0)}s)…`);
      const ass = path.join(work, `clip-${i}.ass`);
      fs.writeFileSync(ass, buildAss(segs, { font, offset: start, fontSize: 50 }), 'utf8');
      const out = path.join(MEDIA_DIR, `short-${Date.now()}-${i + 1}.mp4`);
      const vf = [
        'split=2[bg][fg]',
        '[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=luma_radius=18:luma_power=2[blur]',
        '[fg]scale=1080:-2[fgs]',
        `[blur][fgs]overlay=(W-w)/2:(H-h)/2,${assFilter(ass, font)},fps=30,format=yuv420p`
      ].join(';');
      await run('ffmpeg', [
        '-y', '-ss', String(start), '-to', String(end), '-i', src,
        '-filter_complex', vf, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
        '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out
      ], { timeout: 15 * 60 * 1000 });
      results.push({ video: `/media/${path.basename(out)}`, start, end });
    }

    jobStatus(id, 'done', { result: JSON.stringify({ clips: results, language: stt.language }) });
    jobLog(id, 'Done.');
    fs.rmSync(work, { recursive: true, force: true });
  } catch (e) {
    jobLog(id, 'Error: ' + e.message);
    jobStatus(id, 'error', { error: e.message });
  }
}

/* ---------------- translate / dub ---------------- */
export async function runTranslateJob(id) {
  const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
  const input = JSON.parse(job.input || '{}');
  const src = path.join(MEDIA_DIR, path.basename(input.mediaId || ''));
  const targetLang = input.targetLang || 'en';
  const voice = input.voice || langInfo(targetLang).voice;
  const work = path.join(TMP_DIR, `tr-${id}`);
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });

  try {
    jobStatus(id, 'running');
    jobLog(id, 'Listening to the video…');
    const stt = await transcribe(src, input.lang || 'auto');
    if (!stt.segments.length) throw new Error('No speech found in this video');
    jobLog(id, `${stt.segments.length} lines found (${stt.language}). Translating to ${langInfo(targetLang).name}…`);

    const batchSize = 30;
    const translated = [];
    for (let i = 0; i < stt.segments.length; i += batchSize) {
      const batch = stt.segments.slice(i, i + batchSize);
      const prompt = `Translate each line into ${langInfo(targetLang).name}. Keep it natural and short, same meaning and tone. Reply with JSON only: {"lines":["line 1","line 2"]} — same number of lines, same order.
Lines:
${batch.map((s, n) => `${n + 1}. ${s.text}`).join('\n')}`;
      const raw = await chat([
        { role: 'system', content: 'You are a professional video translator. Reply with JSON only.' },
        { role: 'user', content: prompt }
      ], { json: true });
      let lines = [];
      try {
        const m = String(raw).match(/\{[\s\S]*\}/);
        lines = JSON.parse(m ? m[0] : raw).lines || [];
      } catch { lines = []; }
      batch.forEach((s, n) => translated.push({ ...s, text: String(lines[n] || s.text).trim() }));
      jobLog(id, `Translated ${Math.min(i + batchSize, stt.segments.length)}/${stt.segments.length} lines.`);
    }

    jobLog(id, 'Recording the new voice…');
    const audioParts = [];
    const total = await probe(src);
    for (let i = 0; i < translated.length; i++) {
      const seg = translated[i];
      const dur = Math.max(0.6, seg.end - seg.start);
      const txt = path.join(work, `t-${i}.txt`);
      fs.writeFileSync(txt, seg.text, 'utf8');
      const mp3 = path.join(work, `a-${i}.mp3`);
      await run('python', ['-m', 'edge_tts', '--voice', voice, '--rate=+8%', '--file', txt, '--write-media', mp3], { timeout: 120000 });
      const d = (await probe(mp3)).duration || dur;
      // speed the voice to fit the original timing slot
      const tempo = Math.min(2.0, Math.max(0.6, d / dur));
      const fit = path.join(work, `f-${i}.m4a`);
      await run('ffmpeg', ['-y', '-i', mp3, '-filter:a', `atempo=${tempo.toFixed(3)},apad`, '-t', String(dur), '-ar', '44100', '-ac', '2', '-c:a', 'aac', fit], { timeout: 120000 });
      audioParts.push({ file: fit, start: seg.start });
    }

    jobLog(id, 'Mixing the new audio track…');
    const inputs = audioParts.map(a => ['-i', a.file]).flat();
    const delays = audioParts.map((a, i) => `[${i}:a]adelay=${Math.round(a.start * 1000)}|${Math.round(a.start * 1000)}[d${i}]`).join(';');
    const mixIn = audioParts.map((_, i) => `[d${i}]`).join('');
    const filter = `${delays};${mixIn}amix=inputs=${audioParts.length}:normalize=0:dropout_transition=0,alimiter=limit=0.95[a]`;
    const mixed = path.join(work, 'voice.m4a');
    await run('ffmpeg', ['-y', ...inputs, '-filter_complex', filter, '-map', '[a]', '-t', String(total.duration), '-c:a', 'aac', '-b:a', '160k', mixed], { timeout: 300000 });

    jobLog(id, 'Burning subtitles…');
    const font = FONT_NAME[targetLang] || 'Arial';
    const ass = path.join(work, 'tr.ass');
    fs.writeFileSync(ass, buildAss(translated, { font, fontSize: 48 }), 'utf8');
    const out = path.join(MEDIA_DIR, `translated-${Date.now()}.mp4`);
    await run('ffmpeg', [
      '-y', '-i', src, '-i', mixed,
      '-filter_complex', `[0:v]${assFilter(ass, font)},format=yuv420p[v]`,
      '-map', '[v]', '-map', '1:a', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
      '-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart', out
    ], { timeout: 20 * 60 * 1000 });

    jobStatus(id, 'done', {
      result: JSON.stringify({
        video: `/media/${path.basename(out)}`,
        targetLang,
        lines: translated,
        sourceLang: stt.language
      })
    });
    jobLog(id, 'Done.');
    fs.rmSync(work, { recursive: true, force: true });
  } catch (e) {
    jobLog(id, 'Error: ' + e.message);
    jobStatus(id, 'error', { error: e.message });
  }
}

export function createJob(type, input) {
  const info = db.prepare(`INSERT INTO jobs(type, status, input, log) VALUES(?, 'queued', ?, '')`).run(type, JSON.stringify(input));
  return Number(info.lastInsertRowid);
}
