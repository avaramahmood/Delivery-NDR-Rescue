// Landing page behaviour: scroll story, language demo, lost-reply demo, light flash, demo chat form.
// The 3D truck is loaded after the page is readable; everything here works without it.
import { api, REASONS, LANGS, MEANING, el } from '/common.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise((r) => setTimeout(r, calm ? 0 : ms));
document.documentElement.classList.add('js');

// ------------------------------------------------------------------ reveals + scroll progress
const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('seen'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -12% 0px' });
$$('[data-in]').forEach((n) => { n.style.setProperty('--i', [...n.parentElement.children].filter((c) => c.hasAttribute('data-in')).indexOf(n)); n.closest('#top') ? requestAnimationFrame(() => n.classList.add('seen')) : io.observe(n); });

const small = matchMedia('(max-width: 899px) and (orientation: portrait)');
const stage = $('.stage'), scenes = $$('.scene'), route = $('#route');
let truck = null, queued = false;
function onScroll() {
  queued = false;
  const y = scrollY, h = innerHeight, max = document.documentElement.scrollHeight - h;
  // read every position first, write afterwards, so scrolling never forces an extra layout
  const at = scenes.map((s) => [s.offsetTop, s.offsetHeight]), routeTop = route.getBoundingClientRect().top, deskTop = $('#inside').getBoundingClientRect().top;
  $('.meter').style.setProperty('--p', max > 0 ? y / max : 0);
  $('.nav').classList.toggle('solid', y > 30);
  // progress runs 0,1,2... as each section's centre passes the middle of the screen
  const mid = y + h / 2, c = at.map(([top, tall], i) => top + (i === at.length - 1 ? h / 2 : tall / 2));
  let p = 0; for (let i = 0; i < c.length - 1; i++) if (mid >= c[i]) p = i + Math.min(1, (mid - c[i]) / (c[i + 1] - c[i]));
  // on phones nothing is tied to the finger: when a section arrives under the truck, its act plays through while you read
  const pin = small.matches ? stage.getBoundingClientRect() : null;
  if (pin) p = at.reduce((n, [top], i) => (top - y < h * 0.68 ? i : n), 0);
  truck?.setProgress(p, !!pin);
  document.body.classList.toggle('past', !!pin && pin.bottom < 60);
  document.body.classList.toggle('night', p > 0.5 && p < 1.5); // the lights drop further for the failed delivery
  // the route fills as the sheet scrolls in; the 3D rests once the desk section covers it
  const r = Math.min(1, Math.max(0, (h * 0.92 - routeTop) / (h * 0.5)));
  route.style.setProperty('--s', r); [...route.children].forEach((li, i) => li.classList.toggle('past', r >= i / 5 - 0.01));
  truck?.setVisible(pin ? pin.bottom > 0 : deskTop > 120); // 120: a link to the model section stops just under the menu, and the truck must rest while people type there
  // the last two sections cover the 3D scenes, so they are found by where they are on screen
  const now = ['desk', 'inside'].find((id) => $('#' + id).getBoundingClientRect().top < h / 2) ?? scenes[Math.round(p)]?.id;
  $$('.nav a.link').forEach((a) => (a.hash === '#' + now ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current')));
}
addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(onScroll); } }, { passive: true });
addEventListener('resize', onScroll); onScroll();

// ------------------------------------------------------------------ 3D truck, lazily
async function load3d() {
  try {
    const probe = document.createElement('canvas'); if (!(probe.getContext('webgl2') || probe.getContext('webgl')) || navigator.connection?.saveData) throw new Error('no 3D');
    const { createTruck } = await import('/truck.js');
    truck = await createTruck(stage, { lite: innerWidth < 760 || (navigator.hardwareConcurrency ?? 8) <= 4, still: calm });
    stage.classList.add('on'); onScroll(); stage.dataset.calls = truck.stats().calls;
    if (matchMedia('(hover: hover)').matches) addEventListener('pointermove', (e) => { truck.pointer((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1); }, { passive: true });
    document.addEventListener('click', (e) => { if (!e.target.closest('a,button,select,input,form,.talk,.proof,.desk,.sheet') && truck.hit(e)) honk(); });
  } catch { stage.classList.add('none'); } // the flat drawing stays
}
('requestIdleCallback' in window ? requestIdleCallback : setTimeout)(load3d, { timeout: 900 });

// click the truck: lights flash twice with a soft two-note chirp, like unlocking a car
let audio;
function honk() {
  truck?.honk();
  try {
    audio ??= new AudioContext(); const t = audio.currentTime;
    [[880, 0], [1175, 0.11]].forEach(([f, d]) => { const o = audio.createOscillator(), g = audio.createGain(); o.type = 'sine'; o.frequency.value = f; g.gain.setValueAtTime(0, t + d); g.gain.linearRampToValueAtTime(0.06, t + d + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.13); o.connect(g).connect(audio.destination); o.start(t + d); o.stop(t + d + 0.15); });
  } catch { /* silent is fine */ }
}

// ------------------------------------------------------------------ language demo: the agent's real wording
const TALK = {
  hinglish: ['Aaj courier aap tak nahi pahunch paya. Dobara kab deliver karein?', 'kal shaam ko aa jao', 'Confirm karein: delivery kal, shaam mein hogi. Sahi hai toh HAAN likhein.', 'haan', 'Ho gaya ✅ Kripya phone chalu rakhein.'],
  hi: ['आज कूरियर आप तक नहीं पहुँच पाया। हम दोबारा कब डिलीवर करें?', 'कल शाम को आ जाइए', 'पुष्टि करें: डिलीवरी कल, शाम में होगी। सही है तो "हाँ" लिखिए।', 'हाँ', 'हो गया ✅ कृपया फ़ोन चालू रखें।'],
  ta: ['இன்று கூரியர் உங்களைத் தொடர்பு கொள்ள முடியவில்லை. மீண்டும் எப்போது வரலாம்?', 'நாளை மாலை வாங்க', 'உறுதிசெய்ய: நாளை மாலை டெலிவரி. சரி என்றால் "ஆம்" என்று பதிலளியுங்கள்.', 'ஆம்', 'முடிந்தது ✅ போனை ஆனில் வைத்திருங்கள்.'],
  en: ["Our courier couldn't reach you today. When should we deliver again?", 'tomorrow evening', "To confirm: we'll deliver tomorrow evening. Reply YES to confirm.", 'yes', 'Done ✅ Please keep your phone reachable.'],
};
const tabs = $$('.langs button'), talk = $('#talk'); let run = 0;
async function play(lang) {
  const id = ++run; talk.replaceChildren(); talk.lang = lang === 'hinglish' ? 'hi-Latn' : lang;
  tabs.forEach((b) => { const on = b.dataset.lang === lang; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
  for (const [i, line] of TALK[lang].entries()) { if (id !== run) return; talk.append(el('p', { class: i % 2 ? 'me' : i === 4 ? 'bot ok' : 'bot', text: line })); await wait(i % 2 ? 420 : 760); }
}
tabs.forEach((b, i) => { b.addEventListener('click', () => play(b.dataset.lang)); b.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { const n = tabs[(i + d + tabs.length) % tabs.length]; n.focus(); play(n.dataset.lang); } }); });
new IntersectionObserver((es, o) => { if (es[0].isIntersecting) { o.disconnect(); play('hinglish'); } }, { threshold: 0.35 }).observe(talk);

// ------------------------------------------------------------------ the lost reply, step by step (an illustration)
const steps = $$('#proof li'), lose = $('#lose');
lose.addEventListener('click', async () => {
  lose.disabled = true; steps.forEach((s) => (s.className = ''));
  for (const [i, k] of ['on', 'on bad', 'on', 'on good'].entries()) { steps[i].className = k; await wait(850); }
  lose.disabled = false; lose.textContent = 'Play it again';
});

// ------------------------------------------------------------------ try the model: one message in, its meaning out
const say = $('#say'), read = $('#read'), tryBtn = $('#tryit .sayline button'); let asked = 0;
async function readIt() {
  const text = say.value.trim() || say.placeholder, id = ++asked; say.value = text;
  tryBtn.disabled = true; read.setAttribute('aria-busy', 'true');
  try {
    const r = await api('/api/read', { method: 'POST', body: { text } }); if (id !== asked) return;
    const [a, b] = r.ranked, name = (x) => MEANING[x.meaning] ?? x.meaning;
    const next = a.sure >= 80 ? 'Sure enough to act on, but nothing is booked without a yes.' : a.sure >= 55 ? 'Not fully sure, so the rules get the final say.' : 'Not sure enough. The agent would ask again, or bring in a person.';
    read.replaceChildren(el('p', { class: 'got' }, [el('b', { text: name(a) }), el('span', { text: `${a.sure}% sure` })]), el('p', { class: 'more', text: `${next}${b && b.sure > 0 ? ` Second guess: ${name(b).toLowerCase()}, ${b.sure}%.` : ''} Read in ${r.ms} ms.` }));
  } catch (err) {
    if (id === asked) read.replaceChildren(el('p', { class: 'idle', text: err.status === 429 ? 'That was a lot of messages. Try again in a minute.' : "The model didn't answer. Try again in a moment." }));
  } finally { if (id === asked) { tryBtn.disabled = false; read.removeAttribute('aria-busy'); } }
}
$('#tryit').addEventListener('submit', (e) => { e.preventDefault(); readIt(); });
$$('.tries button').forEach((b) => b.addEventListener('click', () => { say.value = b.textContent; readIt(); }));

// ------------------------------------------------------------------ start a real demo chat
const reason = $('#reason'), language = $('#language'), start = $('#demo-start'), error = $('#demo-error');
for (const [v, t] of Object.entries(REASONS)) reason.append(el('option', { value: v, text: t }));
for (const [v, t] of Object.entries(LANGS)) language.append(el('option', { value: v, text: t }));
const simulate = $('#simulate');
let opening = 0;
async function begin(reason_code, lang, btn, note, simulated = false) {
  const attempt = ++opening;
  const label = btn.textContent; btn.disabled = true; btn.setAttribute('aria-busy', 'true'); btn.textContent = 'Opening…'; note.textContent = '';
  try {
    const r = await api(simulated ? '/api/demo/simulate' : '/api/demo/start', { method: 'POST', body: { reason_code, language: lang } });
    if (attempt !== opening) return;
    location.href = `/chat?c=${encodeURIComponent(r.conversation_id)}`;
  } catch (err) {
    if (attempt !== opening) return;
    if (err.status === 429) note.textContent = 'Too many demo chats from this network. Try again in a minute.';
    else if (!simulated && (err.data?.simulationAvailable || err.status >= 500)) {
      note.textContent = 'The TMS sandbox is unavailable. ';
      const retry = el('button', { type: 'button', class: 'simulate', text: 'Open a simulated chat with no real booking', onclick: () => begin(reason_code, lang, retry, note, true) });
      note.append(retry);
    } else note.textContent = 'Could not open the chat. Please try again.';
  } finally {
    btn.disabled = false; btn.removeAttribute('aria-busy'); btn.textContent = label;
  }
}
simulate.addEventListener('click', () => begin(reason.value, language.value, simulate, error, true));
$('#demo-form').addEventListener('submit', (e) => { e.preventDefault(); begin(reason.value, language.value, start, error); });
$$('[data-reason]').forEach((b) => b.addEventListener('click', () => begin(b.dataset.reason, language.value, b, $('#fix-error'))));
addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });
