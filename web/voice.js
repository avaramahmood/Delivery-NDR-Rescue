// Speaking and listening with the browser's own voices and speech recognition. Used by the chat and by the call.
// Every path ends in a result the page can show: a missing voice, a blocked microphone or silence is never hidden.
const LISTEN = { en: 'en-IN', hinglish: 'hi-IN', hi: 'hi-IN', ta: 'ta-IN' }; // Hinglish is spoken Hindi: the English recogniser garbles it
// English without an Indian English voice: a Hindi voice reads it with an Indian accent, so it comes before British or American
const VOICES = { en: ['en-IN', 'hi-IN', 'hi', 'en-GB', 'en-US', 'en'], hinglish: ['hi-IN', 'hi', 'en-IN'], hi: ['hi-IN', 'hi'], ta: ['ta-IN', 'ta'] };
const code = (v) => v.lang.replace('_', '-'); // Android writes hi_IN

/** The best voice for a language; null when the device has none; undefined when it doesn't say. */
export function pickVoice(voices, lang) {
  if (!voices.length) return undefined;
  for (const want of VOICES[lang] ?? VOICES.en) {
    const fits = voices.filter((x) => (want.length > 2 ? code(x) === want : code(x).slice(0, 2) === want));
    if (fits.length) return fits.find((x) => /natural|neural|google|enhanced|premium/i.test(x.name ?? '')) ?? fits[0]; // the least robotic one
  }
  return null;
}

/** Links and emoji are not read out; long text is cut into sentences because browsers stop after about 15 seconds. */
export function speakable(text) {
  const clean = text.replace(/https?:\/\/\S+/g, '').replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').replace(/\s+/g, ' ').trim();
  return clean.split(/(?<=[.!?।])\s+/).filter((s) => /[\p{L}\p{N}]/u.test(s));
}

const synth = globalThis.speechSynthesis;
const SR = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
export const canSpeak = !!synth, canListen = !!SR;
synth?.getVoices(); // the list loads in the background: ask early
let turn = 0, live = [], listening = null;

/** Phones only allow sound that starts with a tap: call this inside the tap, before any waiting. */
export function unlock() {
  if (!synth) return;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  synth.speak(u);
}
export function hush() {
  turn++;
  live = [];
  synth?.cancel();
}

/** Some browsers fill the voice list late: without this the first line comes out in the default, often American, voice. */
async function voices() {
  for (let i = 0; i < 10 && !synth.getVoices().length; i++) await new Promise((r) => setTimeout(r, 100));
  return synth.getVoices();
}

/** Reads text aloud. Resolves to 'done', 'stopped' or 'no-voice'. */
export async function say(lines, lang) {
  if (!synth) return 'no-voice';
  hush();
  const mine = turn, voice = pickVoice(await voices(), lang);
  if (mine !== turn) return 'stopped';
  if (voice === null) return 'no-voice';
  let heard = false;
  for (const line of lines.flatMap(speakable)) {
    if (mine !== turn) return 'stopped';
    const u = new SpeechSynthesisUtterance(line);
    u.lang = voice ? code(voice) : (LISTEN[lang] ?? 'en-IN');
    if (voice) u.voice = voice;
    live.push(u); // kept, or some browsers drop it and never report the end
    const ok = await new Promise((resolve) => {
      let limit = setTimeout(() => resolve(false), 4000); // never started
      u.onstart = () => { clearTimeout(limit); limit = setTimeout(() => resolve(true), 5000 + line.length * 160); };
      u.onend = () => { clearTimeout(limit); resolve(true); };
      u.onerror = () => { clearTimeout(limit); resolve(false); };
      synth.speak(u);
    });
    if (mine !== turn) return 'stopped';
    if (!ok) break;
    heard = true;
  }
  return heard ? 'done' : 'no-voice';
}

const onDevice = {};
for (const l of new Set(Object.values(LISTEN))) SR?.available?.({ langs: [l], processLocally: true }).then((a) => { onDevice[l] = a === 'available'; }, () => {});

/** Listens once. Resolves to { text } or { problem: 'blocked' | 'silence' | 'offline' | 'stopped' }. */
export function listen(lang, onPartial = () => {}) {
  if (!SR) return Promise.resolve({ problem: 'blocked' });
  stopListening();
  hush();
  return new Promise((resolve) => {
    const r = new SR();
    const me = { r, dropped: false };
    listening = me;
    r.lang = LISTEN[lang] ?? 'en-IN';
    r.interimResults = true;
    if (onDevice[r.lang]) r.processLocally = true; // the voice then never leaves the phone
    let text = '', problem = 'silence';
    const limit = setTimeout(() => r.stop(), 15000);
    r.onresult = (e) => { text = [...e.results].map((x) => x[0].transcript).join(' ').replace(/\s+/g, ' ').trim(); if (!me.dropped) onPartial(text); };
    r.onerror = (e) => { problem = { 'not-allowed': 'blocked', 'service-not-allowed': 'blocked', 'audio-capture': 'blocked', network: 'offline', 'language-not-supported': 'offline', aborted: 'stopped' }[e.error] ?? 'silence'; };
    r.onend = () => { clearTimeout(limit); if (listening === me) listening = null; resolve(me.dropped ? { problem: 'stopped' } : text ? { text } : { problem }); };
    try { r.start(); } catch { clearTimeout(limit); listening = null; resolve({ problem: 'blocked' }); }
  });
}
/** Finish now and use what was heard. */
export const finishListening = () => listening?.r.stop();
/** Drop it: nothing heard is used. */
export function stopListening() {
  if (!listening) return;
  listening.dropped = true;
  listening.r.abort();
  listening = null;
}
export const isListening = () => !!listening;
