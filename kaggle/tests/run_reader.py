"""Test the trained reader on messages it has never seen. Usage: run_reader.py <model dir> [extra site-packages]"""
import sys, re, json, time, os, difflib, collections
if len(sys.argv) > 2: sys.path.insert(0, sys.argv[2])
import psutil, numpy as np
P = psutil.Process(); mb = lambda: round(P.memory_info().rss / 1e6); base = mb()
import onnxruntime as ort
from tokenizers import Tokenizer
D = sys.argv[1]; H = os.path.dirname(os.path.abspath(__file__)); K = os.path.dirname(H)
META = json.load(open(D + '/reader.json', encoding='utf8')); LABELS = META['labels']
def prep(t):
    for a, b in META.get('emoji', {}).items(): t = t.replace(a, b)
    return re.sub(r'\s+', ' ', re.sub('[\U0001F000-\U0001FAFF\u2600-\u27BF\uFE0F]', ' ', t)).strip() or '?' if 'emoji' in META else t
t = time.time(); tok = Tokenizer.from_file(D + '/tok/tokenizer.json'); tm = mb()
o = ort.SessionOptions(); o.intra_op_num_threads = 1; s = ort.InferenceSession(D + '/reader.q8.onnx', o, providers=['CPUExecutionProvider'])
names = [i.name for i in s.get_inputs()]; load = time.time() - t
def read(text):
    e = tok.encode(prep(text)); n = min(len(e.ids), 64); f = {"input_ids": e.ids[:n], "attention_mask": [1] * n, "token_type_ids": [0] * n}
    z = s.run(None, {n: np.array([f[n]], dtype=np.int64) for n in names})[0][0].astype(float)
    if abs(z.sum() - 1) > 1e-3 or z.min() < 0: z = np.exp(z - z.max()); z /= z.sum()
    r = z.argsort()[::-1]; return [(LABELS[i], float(z[i])) for i in r[:3]]
key = lambda x: re.sub(r'\W+', ' ', x.lower()).strip()
seen = set()
for l in open(K + '/phrases.txt', encoding='utf8'):
    if ':' in l and not l.startswith('#'): seen |= {key(x) for x in l.split(':', 1)[1].split('|')}
gen = [json.loads(l) for l in open(K + '/generated.jsonl', encoding='utf8') if l.strip()]
for g in gen: seen.add(key(str(g.get('text', g.get('t', '')) if isinstance(g, dict) else g[0])))
seen.discard('')
by = collections.defaultdict(list)
for x in seen: by[len(x) // 6].append(x)
def near(x):
    k = key(x)
    if k in seen: return True
    return any(difflib.SequenceMatcher(None, k, c).ratio() > .86 for b in range(len(k) // 6 - 1, len(k) // 6 + 2) for c in by.get(b, ()))
fresh = []
for l in open(H + '/fresh.txt', encoding='utf8'):
    if l.startswith('#') or not l.strip(): continue
    lab, *m = [x.strip() for x in l.split(' ; ')]; assert len(m) == 4 and all(a in LABELS for a in lab.split('|')), l
    fresh += [(x, lab, g) for x, g in zip(m, ('en', 'hinglish', 'hi', 'ta'))]
tricky = [tuple(x.strip() for x in l.split(' => ')) + ('tricky',) for l in open(H + '/tricky.txt', encoding='utf8') if ' => ' in l and not l.startswith('#')]
owner = [(a, b, 'owner') for a, b in json.load(open(K + '/user_exam.json', encoding='utf8'))]
HARM = {('keep_order','refuse'),('refuse','keep_order'),('conditional','confirm_yes'),('confirm_no','confirm_yes'),('already_received','reschedule'),('already_paid','prepaid'),('opt_out','confirm_yes'),('unsure','confirm_yes'),('postpone','confirm_yes'),('not_that_day','confirm_yes'),('not_that_day','reschedule'),('postpone','refuse'),('complaint','refuse'),('question','confirm_yes'),('day_later','day_earlier'),('day_earlier','day_later'),('confirm_yes','refuse'),('keep_order','opt_out'),('confirm_no','refuse')}
def run(name, rows, dedupe):
    drop = [r for r in rows if dedupe and near(r[0])]; rows = [r for r in rows if r not in drop]; out = []; lat = []
    for x, lab, g in rows: a = time.perf_counter(); r = read(x); lat.append((time.perf_counter() - a) * 1000); out.append((x, lab, g, r, r[0][0] in lab.split('|')))
    ok = sum(q[4] for q in out); print(f'\n== {name}: {ok}/{len(out)} = {ok/len(out):.0%}' + (f' (dropped {len(drop)} too close to training)' if dedupe else ''), f'| median {np.median(lat):.0f} ms, slowest {max(lat):.0f} ms')
    gs = sorted({q[2] for q in out})
    if len(gs) > 1: print('   by language', {g: f"{sum(q[4] for q in out if q[2]==g)}/{sum(q[2]==g for q in out)}" for g in gs})
    for th in (.5, .7, .9): a = [q for q in out if q[3][0][1] >= th]; print(f'   when >= {th:.0%} sure: answers {len(a)}/{len(out)}, right {sum(q[4] for q in a)}/{len(a)}')
    print('   right answer in top 3:', sum(any(l in q[1].split('|') for l, _ in q[3]) for q in out), '/', len(out))
    for x, lab, g, r, k in sorted((q for q in out if not q[4]), key=lambda q: -q[3][0][1]): print(f"   {'HARM' if any((l, r[0][0]) in HARM for l in lab.split('|')) else '    '} {r[0][1]:.0%} {x!r} -> {r[0][0]} (should be {lab}; next {r[1][0]} {r[1][1]:.0%})")
    return out
print(f'load {load:.1f}s | memory MB: python {base}, +tokenizer {tm}, +model {mb()} | training texts known: {len(seen)}')
lk = [(r, g) for (x, g) in json.load(open(H + '/locked.json', encoding='utf8')) for r in [read(x)]]; kk = [r[0][0] in g.split('|') for r, g in lk]; su = [k for k, (r, _) in zip(kk, lk) if r[0][1] >= .8]
print(f'\n== LOCKED (totals only): {sum(kk)}/{len(kk)} = {sum(kk)/len(kk):.1%} | harmful {sum((g.split("|")[0], r[0][0]) in HARM for k, (r, g) in zip(kk, lk) if not k)} | when >= 80% sure: {len(su)} answered, {sum(su)/len(su):.1%} right')
A = run('Fresh messages', fresh, True); B = run('Tricky messages', tricky, False); C = run("Owner's messages", owner, False)
json.dump([[q[0], q[1], q[2], q[3]] for q in A + B + C], open(D + '/results.json', 'w', encoding='utf8'), ensure_ascii=False)
print('memory after the run', mb(), 'MB, peak', round(getattr(P.memory_info(), 'peak_wset', 0) / 1e6), 'MB')
