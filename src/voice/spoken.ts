// Tidies what speech recognition heard before the agent reads it. A spoken pincode arrives as "400 069",
// "4 0 0 0 6 9" or "four zero zero zero six nine"; the agent needs 400069.
// Silent failure: joining digits that were not a pincode. Only a run ending in exactly six digits is joined, a
// ten-digit phone number is left alone, and the agent still reads the address back before saving it.
const DIGIT: Record<string, string> = Object.fromEntries(
  [
    'zero oh sifar शून्य ज़ीरो जीरो பூஜ்ஜியம் பூஜ்யம் ஜீரோ',
    'one ek एक ஒன்று ஒண்ணு ஒன்',
    'two do दो இரண்டு ரெண்டு',
    'three teen तीन மூன்று மூணு',
    'four char chaar चार நான்கு நாலு',
    'five panch paanch पांच पाँच ஐந்து அஞ்சு',
    'six chhe che chhah छह छः छे ஆறு',
    'seven saat सात ஏழு',
    'eight aath आठ எட்டு',
    'nine nau नौ ஒன்பது ஒம்போது',
  ].flatMap((words, n) => words.split(' ').map((w) => [w, String(n)])),
);
const REPEAT: Record<string, number> = { double: 2, triple: 3, डबल: 2, ट्रिपल: 3, டபுள்: 2, டிரிபிள்: 3 };

export function tidySpeech(raw: string): string {
  const tokens = raw.normalize('NFC').replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966)).replace(/[௦-௯]/g, (d) => String(d.charCodeAt(0) - 0x0be6)).trim().split(/\s+/);
  const out: string[] = [];
  let run: { text: string; digits: string }[] = [];
  let tail = '';
  const flush = () => {
    const total = run.reduce((n, t) => n + t.digits.length, 0);
    let from = run.length;
    let n = 0;
    while (from > 0 && n < 6) n += run[--from]!.digits.length;
    if (run.length > 1 && n === 6 && total !== 10 && run.length - from > 1) {
      out.push(...run.slice(0, from).map((t) => t.text), run.slice(from).map((t) => t.digits).join('') + tail);
    } else if (run.length) out.push(...run.slice(0, -1).map((t) => t.text), run.at(-1)!.text + tail);
    run = [];
    tail = '';
  };
  for (let i = 0; i < tokens.length; i++) {
    const [, word = '', end = ''] = tokens[i]!.match(/^(.*?)([.,!?।]*)$/u) ?? [];
    const next = tokens[i + 1]?.replace(/[.,!?।]+$/u, '');
    const times = REPEAT[word.toLowerCase()];
    const nextDigit = next && (DIGIT[next.toLowerCase()] ?? (/^\d$/.test(next) ? next : undefined));
    if (times && nextDigit) {
      run.push({ text: `${word} ${next}`, digits: nextDigit.repeat(times) });
      i++;
      continue;
    }
    const digits = /^\d+$/.test(word) ? word : DIGIT[word.toLowerCase()];
    if (digits) {
      run.push({ text: word, digits });
      if (end) (tail = end), flush();
      continue;
    }
    flush();
    out.push(tokens[i]!);
  }
  flush();
  return out.join(' ');
}
