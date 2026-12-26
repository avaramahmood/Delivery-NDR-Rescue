# Trains three MuRIL readers, then teaches one half-size reader from all three: Dellivery's message reader. Runs on Kaggle (GPU, internet on).
# Data: hand-written phrases (split into train/validation BEFORE augmentation, so no phrase leaks), earlier
# generated phrases, and MASSIVE (Apache-2.0) as "not about this delivery".
import subprocess, sys
subprocess.run([sys.executable, '-m', 'pip', 'install', '-q', 'onnx', 'onnxruntime'], check=True)
gpu = subprocess.run(['nvidia-smi', '--query-gpu=name', '--format=csv,noheader'], capture_output=True, text=True).stdout
if 'P100' in gpu:  # Kaggle's own PyTorch no longer runs on a P100, so install one that does before importing it
    subprocess.run([sys.executable, '-m', 'pip', 'uninstall', '-q', '-y', 'torchvision', 'torchaudio'], check=True)
    subprocess.run([sys.executable, '-m', 'pip', 'install', '-q', 'torch==2.7.1', '--index-url', 'https://download.pytorch.org/whl/cu126', '--extra-index-url', 'https://pypi.org/simple'], check=True)
import json, random, re, gzip, urllib.request, collections, os, glob, time
import numpy as np, torch, torch.nn as nn
from transformers import AutoTokenizer, AutoModel, get_linear_schedule_with_warmup

SEED = 7
random.seed(SEED); np.random.seed(SEED); torch.manual_seed(SEED)
dev = 'cuda' if torch.cuda.is_available() else 'cpu'
if dev == 'cuda': (torch.ones(8, 8, device=dev) @ torch.ones(8, 8, device=dev)).sum().item()  # stop now, not after the downloads, if this GPU can't run
print('device', dev, torch.cuda.get_device_name(0) if dev == 'cuda' else '')
find = lambda n: sorted(glob.glob(f'/kaggle/input/**/{n}', recursive=True) + glob.glob(n))[0]
KEEP = (0, 2, 3, 5, 6, 8, 9, 11)  # layers of the full model that start the small one
BOOST = {'en': 2, 'ta': 3}  # the weaker languages are drawn more often
PER = 400  # examples per meaning, per epoch
# emoji carry no meaning for this model, so they are turned into words (the live reader must do the same)
EMO = {'👍': ' ok ', '👌': ' ok ', '✅': ' yes ', '👎': ' no ', '❌': ' no '}
def prep(t):
    for a, b in EMO.items(): t = t.replace(a, b)
    return re.sub(r'\s+', ' ', re.sub('[\U0001F000-\U0001FAFF\u2600-\u27BF\uFE0F]', ' ', t)).strip() or '?'
key = lambda t: re.sub(r'\W+', ' ', t.lower()).strip()

# ---------------------------------------------------------------- data
exam = json.load(open(find('exam.json'), encoding='utf8'))
user_exam = json.load(open(find('user_exam.json'), encoding='utf8'))  # real messages from the project owner: test only
banned = {key(t) for t, _ in exam + user_exam}
base, label = [], None
for line in [*open(find('phrases.txt'), encoding='utf8'), *open(find('round5_new.txt'), encoding='utf8')]:
    line = line.strip()
    if line.startswith('#'): label = line[1:].strip()
    elif ':' in line:
        lang, rest = line.split(':', 1)
        base += [(p.strip(), label, lang) for p in rest.split('|') if p.strip()]
base = [b for b in base if key(b[0]) not in banned]
NEW = {'cash_only', 'payment_trouble', 'personal_upi', 'door_word_mismatch', 'delivery_disputed', 'courier_lost'}  # round 5 meanings
gaps, label = [], None  # written after round 1 to close its gaps: always training, never validation
for line in [*open(find('gaps.txt'), encoding='utf8'), *open(find('round5_gaps.txt'), encoding='utf8')]:
    line = line.strip()
    if line.startswith('#'): label = line[1:].strip()
    elif ':' in line: lang, rest = line.split(':', 1); gaps += [(q.strip(), label, lang) for q in rest.split('|') if q.strip() and key(q) not in banned]
LABELS = sorted({b[1] for b in base}); L = {l: i for i, l in enumerate(LABELS)}
old = [json.loads(l) for l in open(find('generated_clean.jsonl'), encoding='utf8') if l.strip()]
old = [(r['text'], r['label'], r.get('lang', 'en')) for r in old if r['label'] in L and key(r['text']) not in banned and len(r['text']) < 200]

# Hindi -> Roman, the way people type it, for more Hinglish practice (training phrases only)
CONS = dict(zip('कखगघङचछजझञटठडढणतथदधनपफबभमयरलवशषसहक़ज़ड़ढ़फ़', ['k','kh','g','gh','n','ch','chh','j','jh','n','t','th','d','dh','n','t','th','d','dh','n','p','ph','b','bh','m','y','r','l','v','sh','sh','s','h']))
CONS.update({'क़': 'k', 'ज़': 'z', 'ड़': 'd', 'ढ़': 'dh', 'फ़': 'f', 'ख़': 'kh', 'ग़': 'g'})
VOW = {'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'i', 'उ': 'u', 'ऊ': 'u', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o', 'ऋ': 'ri'}
SIGN = {'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ृ': 'ri', '्': ''}
FIX = {'men': 'me', 'nahin': 'nahi', 'haan': 'haan', 'han': 'haan', 'hun': 'hu', 'main': 'main', 'vo': 'wo', 'yah': 'ye', 'kyaa': 'kya'}
def roman(t):
    t = t.replace('\u093c', '\u093c'); words = []
    for w in t.split():
        out, i = '', 0
        cs = re.findall('.\u093c?', w)
        while i < len(cs):
            c = cs[i]; nx = cs[i + 1] if i + 1 < len(cs) else ''
            if c in CONS or c[0] in CONS: out += CONS.get(c, CONS.get(c[0])) + ('' if nx in SIGN or not nx or nx in '.,?!' else 'a')
            elif c in VOW: out += VOW[c]
            elif c in SIGN: out += SIGN[c]
            elif c in 'ंँ': out += 'n'
            else: out += c
            i += 1
        words.append(FIX.get(out, out))
    return ' '.join(words)

groups = collections.defaultdict(list)
for b in base: groups[(b[1], b[2])].append(b)
old_all = old
def split(fold):
    rnd = random.Random(100 + fold); tr, va = [], []
    for k in sorted(groups, key=lambda k: (k[0] in NEW, k)):  # new meanings last: older rounds keep the same held-back phrases
        g = groups[k][:]; rnd.shuffle(g); n = max(2, len(g) // 5); va += g[:n]; tr += g[n:]
    tr += [(roman(t), l, 'hinglish') for t, l, g in tr if g == 'hi']
    vk = {key(v[0]) for v in va}; tr += [q for q in gaps if key(q[0]) not in vk]
    return tr, va, [o for o in old_all if key(o[0]) not in vk]
train, val, old = split(0)

# compositional schedules and addresses: endless in real life, cheap to generate
DAY = {'en': ['today', 'tomorrow', 'tmrw', 'day after tomorrow', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'], 'hinglish': ['aaj', 'kal', 'kl', 'parso', 'somvar', 'mangalvar', 'budhvar', 'guruvar', 'shukravar', 'shaniwar'], 'hi': ['आज', 'कल', 'परसों', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'], 'ta': ['இன்னைக்கு', 'நாளைக்கு', 'நாளை மறுநாள்', 'திங்கட்கிழமை', 'செவ்வாய்', 'புதன்', 'வியாழன்', 'வெள்ளி', 'சனிக்கிழமை', 'naalaiku', 'inniku']}
TIME = {'en': ['morning', 'afternoon', 'evening', 'after 6', 'around 11', 'by 5 pm', 'night', 'before 10', 'post lunch'], 'hinglish': ['subah', 'dopahar', 'shaam', '6 baje ke baad', '11 baje', 'raat ko', 'lunch ke baad'], 'hi': ['सुबह', 'दोपहर', 'शाम', 'छह बजे के बाद', 'ग्यारह बजे', 'रात को'], 'ta': ['காலை', 'மதியம்', 'மாலை', 'ஆறு மணிக்கு மேல', 'சாயங்காலம்', 'kaalai', 'maalai']}
FORM = {'en': ['{d} {t}', 'come {d} {t}', '{t} {d} please', 'can you deliver {d} {t}', 'im free {d} {t}', 'i was out, {d} {t} is ok', 'only {d} {t} works'], 'hinglish': ['{d} {t}', '{d} {t} aa jao', '{d} {t} bhej dena', 'main {d} {t} ghar pe hu', '{d} {t} theek rahega', 'ghar pe nahi tha, {d} {t} aana'], 'hi': ['{d} {t}', '{d} {t} आ जाइए', '{d} {t} भेज दीजिए', 'मैं {d} {t} घर पर हूँ', 'घर पर नहीं था, {d} {t} आइए'], 'ta': ['{d} {t}', '{d} {t} வாங்க', '{d} {t} அனுப்புங்க', '{d} {t} வீட்ல இருப்பேன்', 'வீட்ல இல்ல, {d} {t} வாங்க']}
AREA = ['MG Road', 'Gandhi Nagar', 'Sector 14', 'Anna Nagar', 'Lake View Colony', 'Station Road', 'Civil Lines', 'T Nagar', 'HSR Layout', 'Karol Bagh', 'Shastri Nagar']
MARK = ['SBI ATM', 'the temple', 'City Mall', 'Govt school', 'Apollo Pharmacy', 'petrol pump', 'park', 'metro station']
SLOT, PAT, plabel = {}, [], None
for line in [*open(find('patterns.txt'), encoding='utf8'), *open(find('gap_patterns.txt'), encoding='utf8')]:
    line = line.strip()
    if line.startswith('@'): n, g, r = re.match(r'@(\w+) (\w+): (.*)', line).groups(); SLOT[n, g] = [q.strip() for q in r.split('|')]
    elif line.startswith('#'): plabel = line[1:].strip()
    elif ':' in line: g, r = line.split(':', 1); PAT.append((plabel, g, [q.strip() for q in r.split('|')]))
def comp():
    out = []
    for l, g, forms in PAT:
        for _ in range(80):
            t = re.sub(r'\{(\w+)\}', lambda m: random.choice(SLOT[m.group(1), g]), random.choice(forms))
            if key(t) not in banned: out.append((t, l, g))
    for lang in DAY:
        for _ in range(170): out.append((random.choice(FORM[lang]).format(d=random.choice(DAY[lang]), t=random.choice(TIME[lang])), 'reschedule', lang))
        for _ in range(90):
            h = random.choice(['Flat {n}', 'House no {n}', '{n}/A', 'Plot {n}', 'H.No {n}', '#{n}']).format(n=random.randint(1, 900)); a, m, p = random.choice(AREA), random.choice(MARK), random.randint(110001, 799999)
            out.append(({'en': f'{h}, {a}, near {m}, {p}', 'hinglish': f'{h}, {a}, {m} ke paas, pin {p}', 'hi': f'{h}, {a}, {m} के पास, पिनकोड {p}', 'ta': f'{h}, {a}, {m} அருகில், பின்கோடு {p}'}[lang], 'address', lang))
        for _ in range(130): out.append((random.choice(DIR[lang]).format(f=random.choice(FLOOR[lang]), s=random.choice(SIDE[lang]), m=random.choice(SPOT[lang]), c=random.choice(COL[lang])), 'directions', lang))
    return out

FLOOR = {'en': ['1st', '2nd', 'third', '4th', 'fifth', 'ground', 'top'], 'hinglish': ['pehle', 'dusre', 'teesre', 'chauthe', 'ground', 'top'], 'hi': ['पहली', 'दूसरी', 'तीसरी', 'चौथी', 'ऊपर वाली'], 'ta': ['முதல்', 'ரெண்டாவது', 'மூணாவது', 'நாலாவது', 'மேல்']}
SIDE = {'en': ['left', 'right'], 'hinglish': ['left', 'right', 'baaye', 'daaye'], 'hi': ['बाएँ', 'दाएँ'], 'ta': ['லெஃப்ட்', 'ரைட்', 'இடது', 'வலது']}
SPOT = {'en': ['temple', 'school', 'atm', 'bakery', 'park', 'bus stop', 'tea stall', 'metro pillar 40', 'gym', 'mosque', 'hospital'], 'hinglish': ['mandir', 'school', 'atm', 'bakery', 'park', 'bus stand', 'chai ki dukan', 'masjid', 'hospital', 'kirana store'], 'hi': ['मंदिर', 'स्कूल', 'एटीएम', 'पार्क', 'बस स्टैंड', 'चाय की दुकान', 'मस्जिद', 'अस्पताल'], 'ta': ['கோவில்', 'ஸ்கூல்', 'ஏடிஎம்', 'பார்க்', 'பஸ் ஸ்டாண்ட்', 'டீ கடை', 'மசூதி', 'ஆஸ்பத்திரி']}
COL = {'en': ['red', 'blue', 'white', 'yellow', 'black'], 'hinglish': ['laal', 'neela', 'safed', 'peela', 'kaala'], 'hi': ['लाल', 'नीला', 'सफेद', 'पीला', 'काला'], 'ta': ['சிவப்பு', 'நீல', 'வெள்ளை', 'மஞ்சள்', 'கருப்பு']}
DIR = {'en': ['come up to the {f} floor', '{f} floor, door on the {s}', 'take a {s} from the {m}', 'go past the {m} and turn {s}', 'its the {c} gate near the {m}', 'reach the {m} then come {s}', '{c} building, {f} floor', 'im standing near the {m}', 'house is right behind the {m}'], 'hinglish': ['{f} floor pe aana', '{f} manzil {s} wala darwaza', '{m} se {s} lena', '{m} cross karke {s} mudna', '{m} ke paas {c} gate', '{m} pahunch ke {s} aao', '{c} building {f} floor', 'main {m} ke paas khada hu', '{m} ke theek peeche ghar hai'], 'hi': ['{f} मंज़िल पर आना', '{m} से {s} मुड़ना', '{m} पार करके {s}', '{m} के पास {c} गेट', '{c} इमारत {f} मंज़िल', 'मैं {m} के पास खड़ा हूँ', '{m} के ठीक पीछे घर है'], 'ta': ['{f} மாடிக்கு வாங்க', '{m} கிட்ட {s} எடுங்க', '{m} தாண்டி {s} திரும்புங்க', '{m} பக்கத்துல {c} கேட்', '{c} பில்டிங் {f} மாடி', 'நான் {m} கிட்ட நிக்கிறேன்', '{m} பின்னாடி தான் வீடு']}

FILL = {'en': (['hi ', 'hello, ', 'bro ', 'sir ', 'ok so ', 'actually ', 'hmm ', 'pls '], [' please', ' thanks', ' ok?', ' bro', ' sir', '...', '!!', ' 🙏']), 'hinglish': (['bhai ', 'arre ', 'sir ', 'suno ', 'accha ', 'yaar ', 'ji '], [' na', ' bhai', ' yaar', ' please', ' ji', '...', ' 🙏', ' okay']), 'hi': (['भाई ', 'अरे ', 'सर ', 'सुनिए ', 'अच्छा ', 'जी '], [' ना', ' भाई', ' प्लीज़', ' जी', '...', ' 🙏']), 'ta': (['சார் ', 'அண்ணா ', 'ஹலோ ', 'sir ', 'anna '], [' ப்ளீஸ்', ' சார்', ' நன்றி', '...', ' 🙏', ' pa'])}
SMS = [('nahi', 'nhi'), ('hai', 'h'), ('kya', 'kia'), ('main', 'mai'), ('please', 'plz'), ('you', 'u'), ('your', 'ur'), ('kar do', 'krdo'), ('karo', 'kro'), ('mujhe', 'mjhe'), ('bahut', 'bht'), ('theek', 'thik'), ('chahiye', 'chaiye'), ('because', 'bcz'), ('okay', 'k'), ('message', 'msg'), ('tomorrow', 'tmrw'), ('ghar', 'ghr'), ('raha', 'rha')]
def noise(t, lang):
    if random.random() < .35: t = random.choice(FILL[lang][0]) + t
    if random.random() < .35: t += random.choice(FILL[lang][1])
    if lang in ('en', 'hinglish'):
        for a, b in SMS:
            if random.random() < .35: t = re.sub(rf'\b{a}\b', b, t)
        r = random.random()
        t = t.lower() if r < .6 else t.upper() if r < .64 else t[:1].upper() + t[1:]
    if len(t) <= 7 and lang in ('en', 'hinglish') and random.random() < .15: t += t[-1] * random.randint(1, 3)
    elif 3 <= len(t) <= 9 and lang in ('en', 'hinglish') and random.random() < .15:
        i = random.randrange(1, len(t) - 1); t = random.choice([t[:i] + t[i + 1:], t[:i] + t[i + 1] + t[i] + t[i + 2:]])
    if len(t) > 9 and random.random() < .3:
        i = random.randrange(2, len(t) - 2)
        t = random.choice([t[:i] + t[i + 1:], t[:i] + t[i] + t[i:], t[:i] + t[i + 1] + t[i] + t[i + 2:]])
    return t

offtopic = []
SKIP = ('alarm', 'calendar', 'datetime', 'takeaway', 'transport', 'confirm', 'negate', 'iot', 'social', 'email')
for lang in ('en', 'hi', 'ta'):
    try:
        raw = urllib.request.urlopen(f'https://huggingface.co/datasets/mteb/amazon_massive_intent/resolve/main/train/{lang}.json.gz', timeout=60).read()
        rows = [json.loads(l) for l in gzip.decompress(raw).decode('utf8').splitlines() if l.strip()]
        rows = [r['text'] for r in rows if not any(s in str(r.get('label_text', r.get('label'))) for s in SKIP)]
        random.shuffle(rows); offtopic += [(t, 'off_topic', lang) for t in rows[:260]]
    except Exception as e: print('MASSIVE', lang, 'skipped:', e)
print(f'{len(LABELS)} labels | written {len(base)} | earlier generated {len(old)} | off-topic {len(offtopic)} | validation {len(val)}')

def epoch_rows(per_label=PER):
    pool = collections.defaultdict(list)
    for t, l, g in train: pool[l] += [(noise(t, g), l) for _ in range(4 * BOOST.get(g, 1))]
    for t, l, g in old: pool[l].append((noise(t, g) if random.random() < .5 else t, l))
    for t, l, g in comp(): pool[l].append((noise(t, g), l))
    for t, l, g in offtopic: pool[l].append((t, l))
    rows = []
    for l, xs in pool.items(): rows += random.sample(xs, per_label) if len(xs) >= per_label else xs + random.choices(xs, k=per_label - len(xs))
    random.shuffle(rows); return rows

# ---------------------------------------------------------------- compare base models on two different splits
class Reader(nn.Module):
    def __init__(s, name):
        super().__init__(); s.enc = AutoModel.from_pretrained(name); s.drop = nn.Dropout(.15); s.head = nn.Linear(s.enc.config.hidden_size, len(LABELS))
    def forward(s, input_ids, attention_mask):
        h = s.enc(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state; m = attention_mask.unsqueeze(-1).to(h.dtype)
        return s.head(s.drop((h * m).sum(1) / m.sum(1)))
tok, PRE = None, ''
enc = lambda ts: tok([PRE + prep(t) for t in ts], padding=True, truncation=True, max_length=64, return_tensors='pt').to(dev)
def probs(m, ts):
    m.eval(); out = []
    with torch.no_grad():
        for i in range(0, len(ts), 128): b = enc(ts[i:i + 128]); out.append(m(b['input_ids'], b['attention_mask']).float().softmax(-1).cpu())
    return torch.cat(out).numpy()
def fit(name, lr, epochs, fold, seed=0, teachers=None):
    """Without teachers: fine-tune the full model. With teachers: keep the KEEP layers and learn from their answers."""
    global tok, PRE, train, val, old
    torch.manual_seed(SEED + seed); random.seed(SEED + seed); train, val, old = split(fold)
    tok = AutoTokenizer.from_pretrained(name); m = Reader(name)
    if teachers:
        m.load_state_dict(teachers[0].state_dict()); m.enc.encoder.layer = nn.ModuleList([l for i, l in enumerate(m.enc.encoder.layer) if i in KEEP]); m.enc.config.num_hidden_layers = len(m.enc.encoder.layer)
    m.to(dev); steps = epochs * (len(LABELS) * PER // 64 + 1); T = 2.
    opt = torch.optim.AdamW([{'params': m.enc.parameters(), 'lr': lr}, {'params': m.head.parameters(), 'lr': 1e-3 if not teachers else 2e-4}], weight_decay=.01)
    sch = get_linear_schedule_with_warmup(opt, steps // 10, steps); sc = torch.amp.GradScaler(); lf = nn.CrossEntropyLoss(label_smoothing=.05)
    for ep in range(epochs):
        m.train(); rows = epoch_rows()
        for i in range(0, len(rows), 64):
            b = enc([r[0] for r in rows[i:i + 64]]); y = torch.tensor([L[r[1]] for r in rows[i:i + 64]], device=dev)
            with torch.autocast(dev, dtype=torch.float16):
                z = m(b['input_ids'], b['attention_mask']); loss = lf(z, y)
                if teachers:
                    with torch.no_grad(): q = torch.stack([(h(b['input_ids'], b['attention_mask']).float() / T).softmax(-1) for h in teachers]).mean(0)
                    loss = .3 * loss + .7 * T * T * nn.functional.kl_div((z.float() / T).log_softmax(-1), q, reduction='batchmean')
            opt.zero_grad(); sc.scale(loss).backward(); sc.unscale_(opt); nn.utils.clip_grad_norm_(m.parameters(), 1.); sc.step(opt); sc.update(); sch.step()
    m.eval(); return m
HARM = {('keep_order', 'refuse'), ('refuse', 'keep_order'), ('conditional', 'confirm_yes'), ('confirm_no', 'confirm_yes'), ('already_received', 'reschedule'), ('already_received', 'confirm_yes'), ('already_paid', 'prepaid'), ('opt_out', 'confirm_yes'), ('unsure', 'confirm_yes'), ('postpone', 'confirm_yes'), ('not_that_day', 'confirm_yes'), ('not_that_day', 'reschedule'), ('postpone', 'refuse'), ('complaint', 'refuse'), ('question', 'confirm_yes'), ('day_later', 'day_earlier'), ('day_earlier', 'day_later'), ('confirm_yes', 'refuse'), ('confirm_no', 'refuse'), ('cash_only', 'prepaid'), ('personal_upi', 'prepaid'), ('personal_upi', 'confirm_yes'), ('door_word_mismatch', 'confirm_yes'), ('delivery_disputed', 'already_received')}
EQ = {'payment_trouble': 'already_paid', 'delivery_disputed': 'complaint'}  # finer names for what older tests call this; fixed before scoring
practice = [l.rstrip('\n').split(' => ') for l in open(find('tricky.txt'), encoding='utf8') if ' => ' in l and l[0] != '#']
for l in open(find('fresh.txt'), encoding='utf8'):
    if ' ; ' in l and l[0] != '#': a, *ms = l.strip().split(' ; '); practice += [[x.strip(), a.strip()] for x in ms]
round5 = [l.rstrip('\n').split(' => ') for l in open(find('round5.txt'), encoding='utf8') if ' => ' in l and l[0] != '#']
locked = json.load(open(find('locked.json'), encoding='utf8'))
def report(tag, f):
    """val and practice may be studied; the locked test only ever prints totals"""
    global p, y, ok
    for n, rows in (('validation', [(v[0], v[1]) for v in val]), ('practice', practice), ('owner', user_exam), ('round5', round5), ('LOCKED', locked)):
        q = f([r[0] for r in rows]); a = [LABELS[i] for i in q.argmax(1)]; c = q.max(1); k = np.array([x in r[1].split('|') or EQ.get(x) in r[1].split('|') for x, r in zip(a, rows)]); hurt = sum((l, x) in HARM for x, r, g in zip(a, rows, k) if not g for l in r[1].split('|')[:1])
        print(f'RESULT {tag:9} {n:10} {k.sum()}/{len(k)} = {k.mean():.1%} | harmful {hurt} | >=.8 sure: {np.mean(c >= .8):.0%} answered, {k[c >= .8].mean():.1%} right', flush=True)
        if tag == 'student' and n in ('practice', 'owner', 'round5'): print('  misses', [(r[0], x, round(float(s), 2), r[1]) for x, s, r, g in zip(a, c, rows, k) if not g])
        if n == 'validation': p, y, ok = q, np.array([L[r[1]] for r in rows]), k
print('gap examples', len(gaps), '| practice', len(practice), '| locked', len(locked))
t0 = time.time(); win = 'google/muril-base-cased'; teachers = []
for sd in range(3): teachers.append(fit(win, 4e-5, 9, 0, sd)); report(f'teacher{sd}', lambda ts: probs(teachers[-1], ts)); print(f'{time.time() - t0:.0f}s', flush=True)
report('ensemble', lambda ts: np.mean([probs(m, ts) for m in teachers], 0))
model = fit(win, 5e-5, 24, 0, 9, teachers); report('student', lambda ts: probs(model, ts)); print(f'{time.time() - t0:.0f}s', flush=True); del teachers; torch.cuda.empty_cache()
acc = ok.mean(); langs = {g: round(float(np.mean([o for o, v in zip(ok, val) if v[2] == g])), 2) for g in DAY}; print('student by language', langs)
cm = collections.Counter((LABELS[a], LABELS[b]) for a, b, o in zip(y, p.argmax(1), ok) if not o); print('most confused:', cm.most_common(16))
for (t, l, g), r, o in zip(val, p, ok):
    if not o and g in ('en', 'ta'): print('  miss', t, '->', LABELS[r.argmax()], round(float(r.max()), 2), 'want', l)
for th in (0, .6, .8, .9): print(f'HARMFUL at >={th}:', [(v[0], LABELS[a.argmax()], round(float(a.max()), 2)) for v, a in zip(val, p) if a.max() >= th and (v[1], LABELS[a.argmax()]) in HARM][:14])
per = collections.defaultdict(list)
for v, o in zip(val, ok): per[v[1]].append(o)
print('WEAKEST', sorted((round(float(np.mean(x)), 2), l, len(x)) for l, x in per.items())[:14])
q = probs(model, [t for t, _ in exam]); eok = np.array([LABELS[r.argmax()] in g.split('|') for r, (_, g) in zip(q, exam)]); print(f'OLD EXAM {eok.sum()}/{len(eok)}')

torch.save({k: v.half() if v.is_floating_point() else v for k, v in model.state_dict().items()}, 'student_full_vocab.pt')  # safety copy if a later step fails
# ---------------------------------------------------------------- drop vocabulary for scripts we do not serve
from transformers import PreTrainedTokenizerFast
tok.save_pretrained('tok'); J = json.load(open('tok/tokenizer.json', encoding='utf8')); V = J['model']['vocab']; special = {a['content'] for a in J['added_tokens']}
fits = lambda w: w in special or all(ord(c) < 0x250 or 0x900 <= ord(c) <= 0x97F or 0xB80 <= ord(c) <= 0xBFF or 0x2000 <= ord(c) <= 0x20CF for c in w)
kept = [w for w, _ in sorted(V.items(), key=lambda x: x[1]) if fits(w)]; new = {w: i for i, w in enumerate(kept)}; before = probs(model, [v[0] for v in val] + [r[0] for r in practice])
emb = model.enc.embeddings.word_embeddings; cut = nn.Embedding(len(kept), emb.weight.shape[1]); cut.weight.data = emb.weight.data[[V[w] for w in kept]].cpu().clone(); model.enc.embeddings.word_embeddings = cut.to(dev); model.enc.config.vocab_size = len(kept)
J['model']['vocab'] = new
for a in J['added_tokens']: a['id'] = new[a['content']]
pp = J['post_processor']
for k in ('sep', 'cls'):
    if isinstance(pp.get(k), list): pp[k][1] = new[pp[k][0]]
if isinstance(pp.get('special_tokens'), dict):
    for w, d in pp['special_tokens'].items(): d['ids'] = [new[w]]
J['padding'] = J['truncation'] = None; json.dump(J, open('tok/tokenizer.json', 'w', encoding='utf8'), ensure_ascii=False)
tok = PreTrainedTokenizerFast(tokenizer_file='tok/tokenizer.json', unk_token='[UNK]', cls_token='[CLS]', sep_token='[SEP]', pad_token='[PAD]', mask_token='[MASK]')
after = probs(model, [v[0] for v in val] + [r[0] for r in practice]); print(f'VOCAB {len(V)} -> {len(kept)}; same answer on {(before.argmax(1) == after.argmax(1)).sum()}/{len(after)}, largest change {np.abs(before - after).max():.4f}')

# ---------------------------------------------------------------- export: ids in, logits out, 8-bit
from onnxruntime.quantization import quantize_dynamic, QuantType
import onnxruntime as ort
model = model.float().cpu().eval(); dev = 'cpu'; b = enc(['kal shaam', 'tomorrow evening please'])
torch.onnx.export(model, (b['input_ids'], b['attention_mask']), 'reader.onnx', input_names=['input_ids', 'attention_mask'], output_names=['logits'], dynamic_axes={'input_ids': {0: 'b', 1: 's'}, 'attention_mask': {0: 'b', 1: 's'}, 'logits': {0: 'b'}}, opset_version=17, dynamo=False)
from onnxruntime.quantization.shape_inference import quant_pre_process
quant_pre_process('reader.onnx', 'pre.onnx', skip_symbolic_shape=True)
import shutil
def check(f):
    s = ort.InferenceSession(f, providers=['CPUExecutionProvider']); same = right = 0; t = time.time()
    for (tx, l, _), r in zip(val, p):
        e = tok(PRE + prep(tx), return_tensors='np'); g = s.run(None, {'input_ids': e['input_ids'].astype('int64'), 'attention_mask': e['attention_mask'].astype('int64')})[0][0].argmax()
        same += int(g == r.argmax()); right += int(LABELS[g] == l)
    print(f'SHRINK {f}: same as full {same}/{len(val)}, right {right}/{len(val)}, {os.path.getsize(f) / 1e6:.0f} MB, {(time.time() - t) / len(val) * 1000:.0f} ms', flush=True); return right, -os.path.getsize(f)
score = {}
for n, kw in {'a_perch_s8': dict(per_channel=True, weight_type=QuantType.QInt8), 'b_perch_s8_rr': dict(per_channel=True, reduce_range=True, weight_type=QuantType.QInt8), 'c_u8_rr': dict(reduce_range=True, weight_type=QuantType.QUInt8), 'd_words_only': dict(op_types_to_quantize=['Gather'], weight_type=QuantType.QUInt8), 'e_layers_only_rr': dict(op_types_to_quantize=['MatMul'], per_channel=True, reduce_range=True, weight_type=QuantType.QInt8)}.items():
    try: quantize_dynamic('pre.onnx', n + '.onnx', **kw); score[n] = check(n + '.onnx')
    except Exception as e: print('SHRINK failed', n, repr(e)[:200])
check('reader.onnx')
torch.save({k: v.half() if v.is_floating_point() else v for k, v in model.state_dict().items()}, 'reader_fp16.bin')
best = max(v[0] for v in score.values()); pick = min((n for n in score if score[n][0] >= best - 2), key=lambda n: -score[n][1]); print('PICKED', pick)  # smallest file within 2 answers of the best
for n in score:
    if n not in (pick, 'd_words_only'): os.remove(n + '.onnx')
if pick != 'd_words_only': shutil.copy('d_words_only.onnx', 'reader.words.onnx'); os.remove('d_words_only.onnx')
shutil.move(pick + '.onnx', 'reader.q8.onnx'); os.remove('pre.onnx')
json.dump({'labels': LABELS, 'base': win, 'layers': len(KEEP), 'emoji': EMO, 'validation': float(acc), 'by_language': langs, 'picked': pick, 'written': len(base), 'gaps': len(gaps), 'generated': len(old)}, open('reader.json', 'w'), ensure_ascii=False)
os.remove('reader.onnx')
