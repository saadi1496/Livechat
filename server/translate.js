import { config } from './config.js';

export const LANGUAGES = {
  en: 'English', es: 'Spanish', fr: 'French', de: 'German', pt: 'Portuguese', it: 'Italian', nl: 'Dutch',
  ru: 'Russian', uk: 'Ukrainian', ar: 'Arabic', hi: 'Hindi', bn: 'Bengali', 'zh-CN': 'Chinese (Simplified)',
  'zh-TW': 'Chinese (Traditional)', ja: 'Japanese', ko: 'Korean', tr: 'Turkish', id: 'Indonesian', vi: 'Vietnamese',
  th: 'Thai', pl: 'Polish', sv: 'Swedish', ro: 'Romanian', el: 'Greek', he: 'Hebrew', fa: 'Persian', ur: 'Urdu',
  sw: 'Swahili', fil: 'Filipino', ms: 'Malay', cs: 'Czech', hu: 'Hungarian', da: 'Danish', fi: 'Finnish',
  no: 'Norwegian', sk: 'Slovak', bg: 'Bulgarian', hr: 'Croatian', sr: 'Serbian', ta: 'Tamil', te: 'Telugu',
  mr: 'Marathi', gu: 'Gujarati', kn: 'Kannada', ml: 'Malayalam', pa: 'Punjabi',
};

export function normalizeLang(l) {
  const s = String(l || '').trim();
  if (/^zh-(tw|hk|mo)$/i.test(s)) return 'zh-TW';
  if (/^zh/i.test(s)) return 'zh-CN';
  if (/^(he|iw)$/i.test(s)) return 'he';
  const base = s.split('-')[0].toLowerCase();
  if (LANGUAGES[base]) return base;
  return null;
}

const cache = new Map();
const CACHE_MAX = 600;

async function googleTranslate(text, source, target) {
  const url = new URL('https://translate.googleapis.com/translate_a/single');
  url.searchParams.set('client', 'gtx');
  url.searchParams.set('sl', source || 'auto');
  url.searchParams.set('tl', target);
  url.searchParams.set('dt', 't');
  url.searchParams.set('dj', '1');
  url.searchParams.set('q', text);
  const r = await fetch(url, { signal: AbortSignal.timeout(9000), headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error('Translation service returned ' + r.status);
  const data = await r.json();
  const translated = Array.isArray(data.sentences) ? data.sentences.map((s) => s.trans || '').join('') : '';
  if (!translated) throw new Error('Translation service returned no text');
  return { translated, detected: normalizeLang(data.src) || data.src || null, provider: 'google' };
}

async function libreTranslate(text, source, target) {
  if (!config.translateUrl) throw new Error('TRANSLATE_URL is not configured');
  const r = await fetch(config.translateUrl.replace(/\/$/, '') + '/translate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: text, source: source || 'auto', target, format: 'text', api_key: config.translateKey || undefined }),
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error('Translation service returned ' + r.status);
  const data = await r.json();
  if (!data.translatedText) throw new Error('Translation service returned no text');
  return { translated: data.translatedText, detected: source && source !== 'auto' ? source : null, provider: 'libretranslate' };
}

/**
 * Translate plaintext. Called ONLY when the user asks for a translation of a
 * message they already decrypted on their device (explicit, per-user action).
 */
export async function translateText(text, target, source = 'auto') {
  const tgt = normalizeLang(target);
  if (!tgt) throw Object.assign(new Error('Unsupported target language'), { status: 400, code: 'UNSUPPORTED_LANGUAGE' });
  const src = source && source !== 'auto' ? normalizeLang(source) : 'auto';
  if (source !== 'auto' && !src) throw Object.assign(new Error('Unsupported source language'), { status: 400, code: 'UNSUPPORTED_LANGUAGE' });
  const clean = String(text || '').trim();
  if (!clean) throw Object.assign(new Error('No text to translate'), { status: 400, code: 'EMPTY' });
  if (clean.length > 3000) throw Object.assign(new Error('Message is too long to translate'), { status: 400, code: 'TOO_LONG' });
  const key = `${config.translateProvider}|${src}|${tgt}|${clean}`;
  if (cache.has(key)) return { ...cache.get(key), cached: true };
  const fn = config.translateProvider === 'libretranslate' ? libreTranslate : googleTranslate;
  const res = await fn(clean, src, tgt);
  if (res.detected === tgt) return { ...res, translated: clean, sameLanguage: true };
  cache.set(key, res);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return res;
}
