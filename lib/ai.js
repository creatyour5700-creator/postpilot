import { getSetting } from './db.js';

export const LANGS = {
  hinglish: { name: 'Hinglish', voice: 'hi-IN-MadhurNeural', font: 'arialbd.ttf' },
  hi: { name: 'Hindi', voice: 'hi-IN-MadhurNeural', font: 'NotoSansDevanagari.ttf' },
  en: { name: 'English', voice: 'en-US-AndrewNeural', font: 'arialbd.ttf' },
  ur: { name: 'Urdu', voice: 'ur-PK-AsadNeural', font: 'arialbd.ttf' },
  ar: { name: 'Arabic', voice: 'ar-EG-SalmaNeural', font: 'arialbd.ttf' },
  bn: { name: 'Bengali', voice: 'bn-IN-TanishaaNeural', font: 'NotoSansDevanagari.ttf' },
  mr: { name: 'Marathi', voice: 'mr-IN-AarohiNeural', font: 'NotoSansDevanagari.ttf' },
  ta: { name: 'Tamil', voice: 'ta-IN-PallaviNeural', font: 'arialbd.ttf' },
  te: { name: 'Telugu', voice: 'te-IN-ShrutiNeural', font: 'arialbd.ttf' },
  gu: { name: 'Gujarati', voice: 'gu-IN-DhwaniNeural', font: 'arialbd.ttf' },
  kn: { name: 'Kannada', voice: 'kn-IN-SapnaNeural', font: 'arialbd.ttf' },
  ml: { name: 'Malayalam', voice: 'ml-IN-SobhanaNeural', font: 'arialbd.ttf' },
  pa: { name: 'Punjabi', voice: 'pa-IN-GurpreetNeural', font: 'NotoSansDevanagari.ttf' },
  ne: { name: 'Nepali', voice: 'ne-NP-HemkalaNeural', font: 'NotoSansDevanagari.ttf' },
  es: { name: 'Spanish', voice: 'es-ES-ElviraNeural', font: 'arialbd.ttf' },
  pt: { name: 'Portuguese', voice: 'pt-BR-FranciscaNeural', font: 'arialbd.ttf' },
  fr: { name: 'French', voice: 'fr-FR-DeniseNeural', font: 'arialbd.ttf' },
  de: { name: 'German', voice: 'de-DE-KatjaNeural', font: 'arialbd.ttf' },
  it: { name: 'Italian', voice: 'it-IT-ElsaNeural', font: 'arialbd.ttf' },
  nl: { name: 'Dutch', voice: 'nl-NL-ColetteNeural', font: 'arialbd.ttf' },
  ru: { name: 'Russian', voice: 'ru-RU-SvetlanaNeural', font: 'arialbd.ttf' },
  uk: { name: 'Ukrainian', voice: 'uk-UA-PolinaNeural', font: 'arialbd.ttf' },
  pl: { name: 'Polish', voice: 'pl-PL-ZofiaNeural', font: 'arialbd.ttf' },
  ro: { name: 'Romanian', voice: 'ro-RO-AlinaNeural', font: 'arialbd.ttf' },
  el: { name: 'Greek', voice: 'el-GR-AthinaNeural', font: 'arialbd.ttf' },
  tr: { name: 'Turkish', voice: 'tr-TR-EmelNeural', font: 'arialbd.ttf' },
  id: { name: 'Indonesian', voice: 'id-ID-GadisNeural', font: 'arialbd.ttf' },
  ms: { name: 'Malay', voice: 'ms-MY-YasminNeural', font: 'arialbd.ttf' },
  vi: { name: 'Vietnamese', voice: 'vi-VN-HoaiMyNeural', font: 'arialbd.ttf' },
  th: { name: 'Thai', voice: 'th-TH-PremwadeeNeural', font: 'arialbd.ttf' },
  ja: { name: 'Japanese', voice: 'ja-JP-NanamiNeural', font: 'arialbd.ttf' },
  ko: { name: 'Korean', voice: 'ko-KR-SunHiNeural', font: 'arialbd.ttf' },
  zh: { name: 'Chinese', voice: 'zh-CN-XiaoxiaoNeural', font: 'arialbd.ttf' },
  fa: { name: 'Persian', voice: 'fa-IR-DilaraNeural', font: 'arialbd.ttf' },
  he: { name: 'Hebrew', voice: 'he-IL-HilaNeural', font: 'arialbd.ttf' },
  sw: { name: 'Swahili', voice: 'sw-KE-ZuriNeural', font: 'arialbd.ttf' },
  cs: { name: 'Czech', voice: 'cs-CZ-VlastaNeural', font: 'arialbd.ttf' },
  sv: { name: 'Swedish', voice: 'sv-SE-SofieNeural', font: 'arialbd.ttf' },
  da: { name: 'Danish', voice: 'da-DK-ChristelNeural', font: 'arialbd.ttf' },
  fi: { name: 'Finnish', voice: 'fi-FI-NooraNeural', font: 'arialbd.ttf' },
  nb: { name: 'Norwegian', voice: 'nb-NO-PernilleNeural', font: 'arialbd.ttf' },
  hu: { name: 'Hungarian', voice: 'hu-HU-NoemiNeural', font: 'arialbd.ttf' }
};

export function langInfo(code) {
  return LANGS[code] || LANGS.hi;
}
export function langList() {
  return Object.entries(LANGS).map(([code, v]) => ({ code, name: v.name, voice: v.voice }));
}

async function callPollinations(messages, { json = false, model = 'openai' } = {}) {
  const res = await fetch('https://text.pollinations.ai/openai', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages, ...(json ? { response_format: { type: 'json_object' } } : {}) }),
    signal: AbortSignal.timeout(120000)
  });
  if (!res.ok) throw new Error(`AI service error ${res.status}`);
  const data = await res.json();
  return data?.choices?.[0]?.message?.content || '';
}

async function callGemini(messages, { json = false } = {}) {
  const key = getSetting('gemini_key', '');
  if (!key) throw new Error('no key');
  const model = getSetting('gemini_model', 'gemini-2.0-flash');
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
  const contents = messages.filter(m => m.role !== 'system').map(m => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }]
  }));
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      contents,
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      ...(json ? { generationConfig: { responseMimeType: 'application/json' } } : {})
    }),
    signal: AbortSignal.timeout(120000)
  });
  if (!res.ok) throw new Error(`Gemini error ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return data?.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || '';
}

async function callOpenAI(messages, { json = false } = {}) {
  const base = getSetting('openai_base', 'https://api.openai.com/v1');
  const key = getSetting('openai_key', '');
  const model = getSetting('openai_model', 'gpt-4o-mini');
  if (!key) throw new Error('no key');
  const res = await fetch(`${base.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages, ...(json ? { response_format: { type: 'json_object' } } : {}) }),
    signal: AbortSignal.timeout(120000)
  });
  if (!res.ok) throw new Error(`AI error ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return data?.choices?.[0]?.message?.content || '';
}

export async function chat(messages, opts = {}) {
  const provider = getSetting('ai_provider', 'pollinations');
  if (provider === 'gemini' && getSetting('gemini_key', '')) return callGemini(messages, opts);
  if (provider === 'openai' && getSetting('openai_key', '')) return callOpenAI(messages, opts);
  return callPollinations(messages, opts);
}

function parseJsonLoose(text) {
  try { return JSON.parse(text); } catch {}
  const m = String(text).match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return null;
}

export async function writePost({ topic, tone = 'friendly', lang = 'hinglish', platform = 'general', extra = '' }) {
  const system = `You are a top social media copywriter. Write in ${langInfo(lang).name}. Output only the post text, no explanations, no markdown code fences.`;
  const prompt = `Write one short, scroll-stopping social media post about: "${topic}".
Tone: ${tone}. Platform: ${platform}.
Rules:
- 2-4 short lines, max 220 characters for the main idea.
- End with 5-8 relevant hashtags on a new line.
- Add one clear call to action.
- No emojis overload: use at most 3 emojis.
${extra}`;
  const text = await chat([{ role: 'system', content: system }, { role: 'user', content: prompt }]);
  return String(text).replace(/^```[\s\S]*?\n|```$/g, '').trim();
}

export async function writeScript({ idea, lang = 'hinglish', lines = 5 }) {
  const system = `You are a short-form video scriptwriter. Reply with strict JSON only. Language: ${langInfo(lang).name}.`;
  const prompt = `Create a vertical 9:16 short video script about: "${idea}".
Return JSON exactly in this shape:
{"title":"string","lines":[{"text":"spoken line","imagePrompt":"english visual description for a stock photo"}]}
Rules:
- exactly ${lines} lines, each spoken line under 110 characters, natural spoken style, hook in the first line.
- imagePrompt must be 3 to 6 simple English keywords for a photo search (e.g. "giant sequoia tree forest"), no text, no logos, no full sentences.
- No markdown, JSON only.`;
  const raw = await chat([{ role: 'system', content: system }, { role: 'user', content: prompt }], { json: true });
  const data = parseJsonLoose(raw);
  if (!data || !Array.isArray(data.lines) || !data.lines.length) throw new Error('AI did not return a valid script');
  return {
    title: String(data.title || idea).slice(0, 120),
    lines: data.lines.slice(0, 12).map(l => ({
      text: String(l.text || '').slice(0, 200),
      imagePrompt: String(l.imagePrompt || idea).slice(0, 300)
    })).filter(l => l.text)
  };
}
