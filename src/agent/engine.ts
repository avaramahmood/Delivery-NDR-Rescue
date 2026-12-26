// Conversation orchestrator: one state machine per NDR conversation.
// Flow per customer message: safety intents first (STOP, abuse, discount), then confirmation, then
// collecting a structured outcome (slot / address / prepaid / RTO), then grounded KB answers,
// then the LLM fallback, and finally abstention (redirect, then hand to a human).
// The engine never lets free text reach the TMS: every write is a validated payload, proposed back
// to the customer, executed only after an explicit "yes", through the idempotent WriteExecutor.
// Silent failure: a conversation stuck in a waiting state. The reminder sweep moves every waiting
// conversation forward (one reminder, then hand-off), so none can sit unnoticed.
import { randomInt, randomUUID } from 'node:crypto';
import type { Conversation, ConvSource, Store } from '../store.ts';
import type { Ndr, Outcome, WriteAction } from '../schemas.ts';
import type { ShipmentApi, TmsApi } from '../tms/client.ts';
import { simulation } from '../tms/simulation.ts';
import { dayCheckDue, slotHasPassed, type WriteExecutor } from '../tms/writer.ts';
import type { WriteRow } from '../store.ts';
import { BrandRegistry } from '../brands.ts';
import { detectLanguage, type Lang } from './lang.ts';
import { doorWordWrong, landmarkAnswer, landmarkOnly, namesAPlace, addressPiece, cityFor, namesReceiver, noneSuits, doorOnly, joinLine, parseMessage, SLOTS, isValidPincodeFormat, type Parsed, type Slot } from './nlu.ts';
import { resolveReattemptDate, validReattemptDates, istToday, addDays } from './dates.ts';
import { render, opening, dateLabel, slotLabel, addressLabel, relativeDayLabel, type TemplateKey, type Tone } from './templates.ts';
import { maskPhone, shortHash, looksLikeAddress } from '../safety/pii.ts';
import { promiseViolation } from '../safety/guard.ts';
import type { PolicyKb } from './kb.ts';
import { BrandControl } from '../control.ts';
import { tidySpeech } from '../voice/spoken.ts';
import { CONCERNS, step, type Flow } from './flow.ts';
import type { DeskAlert } from '../alerts.ts';
import type { IntentClassifier } from './llm.ts';
import type { IntentModel } from './intentModel.ts';
import type { Reader } from './reader.ts';
import { fuse, isPlainReply, languageAsked } from './understand.ts';
import type { LlmIntent } from '../schemas.ts';

export type AgentConfig = {
  reminderAfterMs: number;
  handoffAfterMs: number;
  optOutScope: 'shipment' | 'phone';
  opsContact: string;
  /** a brand's pause or approval setting ends by itself after this long; 0 or absent = never */
  brandModeResetMs?: number;
};

export type AgentDeps = {
  store: Store;
  writer: WriteExecutor;
  tmsFor: (tenantKey: string) => TmsApi;
  config: AgentConfig;
  now?: () => Date;
  brands?: BrandRegistry;
  kb?: PolicyKb | null;
  classifier?: IntentClassifier | null;
  voice?: VoiceDialer | null;
  intentModel?: IntentModel | null;
  reader?: Pick<Reader, 'read'> | null;
  alert?: DeskAlert | null;
};

type Pending = {
  /** is this chat getting anywhere? see flow.ts */
  flow?: Flow;
  /** the visit in `next` was read back together with this change */
  both?: boolean;
  kind?: 'reattempt' | 'address' | 'prepaid' | 'rto';
  dayOffset?: number;
  weekday?: number;
  date?: string;
  slot?: Slot;
  line1?: string;
  landmark?: string;
  pincode?: string;
  noLandmark?: boolean;
  pinTries?: number;
  misses?: number;
  /** how many concrete slots we have proposed to a busy / unsure customer */
  proposals?: number;
  /** delivery instruction passed to the courier in the TMS note */
  note?: string;
  /** Final courier note. Keep it unchanged across deferred writes. */
  bookingNote?: string;
  cashOnly?: boolean;
  /** none of the days we can book suit them: 'asked' if someone else can receive it, then 'desk' */
  away?: 'asked' | 'desk';
  /** days they asked for that we cannot book */
  outside?: number;
  /** "kal shaam aana, online pay karunga": the slot to confirm once the payment switch is saved */
  next?: { date?: string; slot?: Slot };
  /** the address came with "and I'll pay online": offer the switch once the address is saved */
  pay?: boolean;
  /** the customer said yes and a person must now approve it */
  approval?: { stale?: boolean; hadReason?: string | null };
};

/** Places a voice call, by phone (Twilio) or inside the open chat page. Returns false when calling isn't possible. */
export interface VoiceDialer {
  readonly kind?: 'phone' | 'web';
  call(conv: Conversation, lang: Lang): Promise<boolean>;
}

type Turn = {
  conv: Conversation;
  lang: Lang;
  tone: Tone;
  out: string[];
  patch: Partial<Conversation>;
  traceId?: string;
  /** how sure the reader was about this message; undefined when the rules read it exactly */
  confidence?: number;
  fromLlm?: boolean;
  fromModel?: boolean;
  /** a person was already asked for before this message, so the desk isn't alerted twice */
  asked?: boolean;
};

export class NotFoundError extends Error {}
export class PolicyError extends Error {}

export const tenantIdOf = (tenantKey: string) => shortHash(`tenant:${tenantKey}`);
const OTHER_SCRIPT = /[\u0980-\u0AFF\u0B00-\u0B7F\u0C00-\u0D7F\u0600-\u06FF]{2,}/;
/** "ok wait", "haan bolo": no model may turn it into the yes that authorises a write */
const doubtfulYes = (p: Parsed, mapped: unknown) => {
  const m = mapped as Parsed | null;
  return (!!m?.yes && !!(p.hesitant || p.no || p.conditional || p.isQuestion)) || (!!m?.refuse && p.isQuestion); // "may I return it later?" is not a refusal
};
const NO_LANDMARK = /(no\s+landmark|landmark\s+(nahi|nahin|nhi)|koi\s+landmark\s+nahi|लैंडमार्क\s+नहीं|அடையாளம்\s+இல்லை)/i;
/** the whole reply is "none", right after we asked for a landmark; on its own the reader can take it for a complaint */
const NONE = /^(?:sorry[,\s]+)?(?:(?:there(?:'?s| is| are)?|we have|i have|have|got)\s+)?(?:none|nothing|no(?:thing|ne)?\s*(?:nearby|near|here|around|like that)|not? any|koi\s+(?:bhi\s+)?(?:nahi|nahin|nhi)|(?:kuch|kuchh)\s+(?:bhi\s+)?(?:nahi|nahin|nhi)|कोई\s+(?:भी\s+)?नहीं|कुछ\s+(?:भी\s+)?नहीं|(?:edhuvum|ethuvum|onnum|onnume|edhuvume)\s+illa\w*|(?:எதுவும்|ஒன்னும்|ஒன்றும்|எதுவுமே)\s*இல்ல\S*)(?:\s+(?:hai|he|है|nearby|here|around|there))?[\s.!]*$/iu;
/** a change to a slot that is already booked */
const SHIFTS = new Set(['time_earlier', 'time_later', 'not_that_day', 'away', 'someone_else']);
const DOOR_WORDS = ['Mango', 'Lotus', 'Apple', 'Tiger', 'River', 'Lemon', 'Rose', 'Star', 'Peach', 'Moon', 'Kite', 'Jasmine'];
const DOOR_NOTE = /^Say ([A-Za-z]+ \d{2}) before collecting cash\./;
const DOOR_QUOTE = new RegExp(`\\b(${DOOR_WORDS.join('|')})\\s*(\\d{2})\\b`, 'i');
// The one check before a booked visit. Kept beside the booking it asks about, so a new outcome starts clean.
type Visit = { date?: string; slot?: Slot; check?: 'asked' | 'asked_twice' | 'ready' | 'not_ready' };
const DAY_CHECKS_PER_TICK = 20; // each one reads the TMS first, and it allows 30 calls a minute
const READY = /\b(?:ready|all\s+(?:good|set)|(?:at|am)\s+home|rakh[ae]\s+h(?:ai|ain)|(?:will|'ll) be (?:at )?(?:home|there|available|around)|ghar\s+(?:par|pe|pr)\s+(?:hi\s+)?(?:h(?:oo?n|ain?|u|unga|ungi|oga|onge)|rah\w+|milunga|milungi))\b|घर\s+(?:पर|पे)\s+(?:ही\s+)?(?:हूँ|हूं|है|रह|मिल|हो)|(?:तैयार|रेडी)|வீட்டுல\S*\s+(?:தான்\s+)?இரு|வீட்டில்\S*\s+(?:தான்\s+)?இரு|தயார்|ரெடி/i;
const NOT_READY = /\b(?:not|no|nope|only|stuck|(?:at|in)\s+(?:work|office|the\s+office|a\s+meeting)|locked|ta+la|isn'?t|won'?t|can'?t|cannot|nobody|no\s?one|nahi|nahin|nhi|later|late|after|before|instead|baad|illa|illai|mudiyathu|mudiyadhu|busy|out\s+of|bahar|baahar)\b|नहीं|बाहर|இல்லை|இல்ல|முடியாது|மாட்ட|வெளியூர்|வெளியே/i;
const DOOR_ISSUES = new Set(['courier_lost', 'personal_upi', 'door_word_mismatch', 'delivery_disputed']);
/** still worth acting on after the case is resolved */
const PEOPLE = new Set(['already_received', 'already_paid', 'payment_trouble', 'damaged', 'legal_threat', 'bereaved', 'other_parcel', 'which_order', 'change_language', 'otp_issue', 'part_payment', 'open_box', 'needs_change']);
const WAITING: Conversation['state'][] = ['awaiting_reply', 'awaiting_confirm'];
const OUTCOME_FOR: Record<NonNullable<Pending['kind']>, Outcome> = {
  reattempt: 'reattempt',
  address: 'address_update',
  prepaid: 'prepaid',
  rto: 'rto',
};
const ACTION_FOR: Record<NonNullable<Pending['kind']>, 'reattempt' | 'address' | 'payment_mode' | 'rto'> = {
  reattempt: 'reattempt',
  address: 'address',
  prepaid: 'payment_mode',
  rto: 'rto',
};

const hasSchedule = (p: Parsed) => p.dayShift !== undefined || p.dayOfMonth !== undefined || p.dayOffset !== undefined || p.weekday !== undefined || !!p.slot || !!p.slotAmbiguous;

export class Agent {
  private readonly store: Store;
  private readonly writer: WriteExecutor;
  private readonly tmsFor: (tenantKey: string) => TmsApi;
  private readonly config: AgentConfig;
  private readonly now: () => Date;
  private readonly brands: BrandRegistry;
  private readonly kb: PolicyKb | null;
  private readonly classifier: IntentClassifier | null;
  private readonly voice: VoiceDialer | null;
  intentModel: IntentModel | null;
  readonly reader: Pick<Reader, 'read'> | null;
  readonly control: BrandControl;
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly pincodeCache = new Map<string, 'ok' | 'invalid' | 'unserviceable'>();

  private readonly alert: DeskAlert | null;

  constructor(deps: AgentDeps) {
    this.store = deps.store;
    this.writer = deps.writer;
    this.tmsFor = deps.tmsFor;
    this.config = deps.config;
    this.now = deps.now ?? (() => new Date());
    this.brands =
      deps.brands ??
      BrandRegistry.fromObject({ default: { tone: 'friendly', allowedActions: ['reattempt', 'address', 'payment_mode', 'rto'], languages: ['en', 'hi', 'hinglish', 'ta'] } });
    this.kb = deps.kb ?? null;
    this.classifier = deps.classifier ?? null;
    this.voice = deps.voice ?? null;
    this.intentModel = deps.intentModel ?? null;
    this.reader = deps.reader ?? null;
    this.alert = deps.alert ?? null;
    this.control = new BrandControl(this.store, this.now, this.config.brandModeResetMs);
  }

  /** Serialise everything that touches one conversation (duplicate deliveries, ops actions, reminders). */
  private withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const settled = run.catch(() => undefined);
    this.locks.set(id, settled);
    void settled.then(() => {
      if (this.locks.get(id) === settled) this.locks.delete(id);
    });
    return run;
  }

  private iso(): string {
    return this.now().toISOString();
  }

  shipmentFor(c: Conversation): ShipmentApi {
    return c.source === 'simulation' ? simulation(c, this.store, this.now) : this.tmsFor(c.tenant_key);
  }

  private event(conv: Conversation, type: string, detail: Record<string, unknown> | null = null, actor = 'agent', traceId?: string) {
    return this.store.addEvent({ conversation_id: conv.id, awb: conv.awb, type, actor, detail, trace_id: traceId });
  }

  private optOutKeys(conv: Pick<Conversation, 'tenant_id' | 'awb' | 'phone_hash'>) {
    return { shipment: `awb:${conv.tenant_id}:${conv.awb}`, phone: `phone:${conv.phone_hash}` };
  }

  private baseVars(conv: Conversation): Record<string, string | number> {
    const ndr = conv.ndr as { cod_amount?: number; items?: { name: string }[] };
    return {
      name: conv.customer_name.split(/\s+/)[0] ?? '',
      brand: conv.brand,
      item: ndr.items?.[0]?.name ?? 'order',
      amount: ndr.cod_amount ?? '',
      ops: this.brands.get(conv.brand).opsContact ?? this.config.opsContact,
      options: validReattemptDates(this.now())
        .map((d) => dateLabel(conv.language, d))
        .join(', '),
    };
  }

  private replyLang(brand: string, lang: Lang): Lang {
    const allowed = this.brands.get(brand).languages;
    return allowed.includes(lang) ? lang : (allowed[0] ?? 'en');
  }

  // ------------------------------------------------------------------ conversation start

  async enqueue(ndr: Ndr, tenantKey: string, source: ConvSource): Promise<Conversation> {
    const pref = ndr.customer.preferred_language;
    const lang: Lang = pref === 'hi' || pref === 'ta' || pref === 'en' || pref === 'hinglish' ? pref : 'en';
    const { phone, ...customer } = ndr.customer;
    const conv = await this.store.createConversation({
      id: randomUUID(),
      tenant_key: tenantKey,
      tenant_id: tenantIdOf(tenantKey),
      source,
      awb: ndr.awb,
      ndr_id: ndr.ndr_id,
      brand: ndr.brand,
      reason_code: ndr.reason_code,
      customer_name: customer.name,
      phone_masked: maskPhone(phone),
      phone_hash: shortHash(`phone:${phone}`),
      city: ndr.address.city,
      // the raw phone number is never stored
      ndr: { ...ndr, customer: { ...customer, phone: maskPhone(phone) } },
      language: this.replyLang(ndr.brand, lang),
      state: 'queued',
      mode: 'bot',
      pending: null,
      outcome: null,
      outcome_detail: null,
      reminder_count: 0,
      needs_ops: 0,
      ops_reason: null,
      assigned_to: null,
      llm_calls: 0,
      llm_cost_inr: 0,
      contacted_at: null,
      first_reply_at: null,
      resolved_at: null,
      last_agent_at: null,
      last_customer_at: null,
    });
    await this.event(conv, 'NDR_RECEIVED', { reason: ndr.reason_code, attempt_no: ndr.attempt_no, remark: ndr.courier_remark, source }, 'tms');
    return conv;
  }

  /** Send the opening message (unless the customer opted out). */
  contact(id: string, traceId?: string): Promise<string[]> {
    return this.withLock(id, async () => {
      const conv = await this.store.getConversation(id);
      if (!conv) throw new NotFoundError('conversation not found');
      if (conv.state !== 'queued') return [];
      // someone who opened a demo chat is waiting for it; everyone else stays queued until the brand is back
      if (conv.source !== 'demo' && conv.source !== 'simulation' && (await this.control.modeFor(conv)) === 'paused') return [];
      const keys = this.optOutKeys(conv);
      const suppressed =
        (await this.store.isOptedOut(keys.shipment)) || (this.config.optOutScope === 'phone' && (await this.store.isOptedOut(keys.phone)));
      if (suppressed) {
        await this.store.updateConversation(id, { state: 'opted_out', outcome: 'opt_out' });
        await this.event(conv, 'CONTACT_SUPPRESSED_OPTED_OUT', null, 'system', traceId);
        return [];
      }
      const tone = this.brands.get(conv.brand).tone;
      const text = opening(conv.language, conv.reason_code, this.baseVars(conv), tone);
      await this.store.addMessage(id, 'agent', text);
      const now = this.iso();
      await this.store.updateConversation(id, { state: 'awaiting_reply', contacted_at: now, last_agent_at: now });
      await this.event(conv, 'CUSTOMER_CONTACTED', { language: conv.language, channel: 'web_chat' }, 'agent', traceId);
      return [text];
    });
  }

  async startFromNdr(ndr: Ndr, tenantKey: string, source: ConvSource, traceId?: string) {
    // the webhook may have opened this parcel a moment ago: one parcel, one chat
    for (const other of await this.store.silentFeedCases(tenantIdOf(tenantKey), ndr.ndr_id))
      await this.withLock(other.id, async () => {
        const c = await this.store.getConversation(other.id);
        if (!c || c.first_reply_at || c.mode === 'human') return;
        await this.store.updateConversation(c.id, { state: 'closed', needs_ops: 0 });
        await this.event(c, 'OPENED_IN_ANOTHER_CHAT', { by: source }, 'system');
      });
    const conv = await this.enqueue(ndr, tenantKey, source);
    const messages = await this.contact(conv.id, traceId);
    return { conversation: (await this.store.getConversation(conv.id))!, messages };
  }

  async startByAwb(awb: string, tenantKey: string, source: ConvSource, traceId?: string) {
    const ndr = await this.tmsFor(tenantKey).getNdrByAwb(awb);
    if (!ndr) throw new NotFoundError(`no NDR for AWB ${awb}`);
    return this.startFromNdr(ndr, tenantKey, source, traceId);
  }

  // ------------------------------------------------------------------ customer messages

  handleCustomerMessage(id: string, text: string, traceId?: string, spoken = false): Promise<string[]> {
    return this.withLock(id, () => this.handle(id, spoken ? tidySpeech(text) : text, traceId, spoken));
  }

  private async handle(id: string, rawText: string, traceId?: string, spoken = false): Promise<string[]> {
    let conv = await this.store.getConversation(id);
    if (!conv) throw new NotFoundError('conversation not found');
    const text = rawText.slice(0, 2000);
    const now = this.iso();
    await this.store.addMessage(id, 'customer', text);

    const base: Partial<Conversation> = { last_customer_at: now, first_reply_at: conv.first_reply_at ?? now };
    if (conv.state === 'opted_out') {
      await this.store.updateConversation(id, base);
      return []; // legal: never message again
    }
    if (conv.state === 'queued') Object.assign(base, { state: 'awaiting_reply', contacted_at: now });
    const heard = detectLanguage(text, conv.language);
    // spoken Hinglish comes back in Hindi letters: the customer still reads Hinglish
    const lang = this.replyLang(conv.brand, spoken && heard === 'hi' && conv.language === 'hinglish' ? 'hinglish' : heard);
    base.language = lang;
    conv = await this.store.updateConversation(id, base);
    const optOut = parseMessage(text).optOut;
    const people = conv.mode === 'human' ? 'takeover' : (await this.control.modeFor(conv)) === 'paused' ? 'paused' : null;
    const waiting = conv.pending as Pending | null;
    // the bot isn't reading this message, so it may change what is waiting for approval: a person has to read it first
    if (people && waiting?.approval && !optOut) conv = await this.store.updateConversation(id, { pending: { ...waiting, approval: { ...waiting.approval, stale: true } } });
    if (people === 'takeover' && !optOut) {
      await this.event(conv, 'CUSTOMER_MESSAGE_DURING_TAKEOVER', null, 'customer', traceId);
      return [];
    }
    if (people === 'paused' && !optOut) return this.toPeople(conv, lang, traceId);

    const turn: Turn = { asked: !!conv.needs_ops, conv, lang, tone: this.brands.get(conv.brand).tone, out: [], patch: {}, traceId };
    const parsed = await this.understand(turn, text);
    if (waiting?.approval && !parsed.optOut && !(await this.reopen(turn, parsed, text))) return this.flush(turn);
    await this.route(turn, parsed, text);
    await this.watch(turn, waiting?.flow);
    return this.flush(turn);
  }

  /** Asks a person to look at a chat that is getting nowhere. The bot carries on, and a finished booking clears the flag. */
  private async watch(t: Turn, before?: Flow): Promise<void> {
    const state = t.patch.state ?? t.conv.state;
    if (!WAITING.includes(state) || t.patch.outcome) return; // done, with a person, or a fresh start after a saved change
    const pending = this.pending(t);
    const { flow, concern } = step(before, { settled: pending, confirming: state === 'awaiting_confirm', confidence: t.confidence });
    t.patch.pending = { ...pending, flow };
    if (!concern || t.conv.needs_ops || t.patch.needs_ops) return;
    await this.needsPerson(t, concern);
    this.say(t, 'review_note');
  }

  /** The brand is paused: a person answers. The customer is told once, and STOP still works. */
  private async toPeople(conv: Conversation, lang: Lang, traceId?: string): Promise<string[]> {
    const t: Turn = { asked: !!conv.needs_ops, conv, lang, tone: this.brands.get(conv.brand).tone, out: [], patch: {}, traceId };
    this.say(t, 'desk_ack');
    if ((await this.store.listMessages(conv.id)).some((m) => m.sender === 'agent' && m.text === t.out[0])) t.out = [];
    if (!conv.needs_ops) {
      Object.assign(t.patch, { needs_ops: 1, ops_reason: 'brand_paused' });
      await this.event(conv, 'FLAGGED_FOR_DESK', { reason: 'brand_paused' }, 'agent', traceId);
    }
    return this.flush(t);
  }

  /** A message while a booking waits for approval. "Ok, thanks" changes nothing; anything else takes the request back. */
  private async reopen(t: Turn, p: Parsed, text: string): Promise<boolean> {
    const { approval, ...pending } = this.pending(t);
    const news = this.bringsNewInfo(pending, p) || p.no || p.refuse || p.situation || p.isQuestion || p.callMe || p.wrongNumber || p.abusive || p.discountAsk || p.wantsPrepaid || p.postpone || p.unsure || !!p.address || hasSchedule(p);
    if (!news && (p.yes || p.statusAsk || isPlainReply(text) || /^\W*(ok\w*|thanks?|thank you|shukriya|dhanyavaad|nandri|धन्यवाद|शुक्रिया|நன்றி)[\s.!]*$/iu.test(text))) {
      this.say(t, 'approval_wait');
      return false;
    }
    const back = { state: 'awaiting_confirm' as const, pending, needs_ops: approval?.hadReason ? 1 : 0, ops_reason: approval?.hadReason ?? null };
    Object.assign(t.patch, back);
    t.conv = { ...t.conv, ...back };
    t.asked = !!back.needs_ops;
    await this.event(t.conv, 'APPROVAL_WITHDRAWN', null, 'customer', t.traceId);
    return true;
  }

  /** Rules read the facts (day, time, pincode, STOP); our trained reader says what the message is about. */
  private async understand(t: Turn, text: string): Promise<Parsed> {
    const p = parseMessage(text);
    const asked = this.pending(t);
    if (asked.kind === 'address' && asked.line1 && asked.pincode && !asked.landmark && !p.optOut && (NONE.test(text.trim()) || NO_LANDMARK.test(text)))
      return { ...p, no: true, situation: undefined, wrongNumber: false, address: undefined };
    // a landmark or a house line sent on its own while we collect an address, in whatever order they type it
    if (!p.optOut && !p.address && (asked.kind === 'address' || (t.conv.reason_code === 'ADDRESS_ISSUE' && !asked.kind)) && !['resolved', 'closed'].includes(t.conv.state)) {
      const landmark = asked.landmark ? undefined : landmarkOnly(text) ?? (asked.line1 && asked.pincode && !/\d/.test(text) && text.trim().split(/\s+/).length <= 5 && !isPlainReply(text) && !p.isQuestion && namesAPlace(text) ? landmarkAnswer(text) : undefined);
      if (landmark) return { ...p, situation: undefined, yes: false, no: false, refuse: false, address: { landmark } };
      if (!asked.line1 && !hasSchedule(p) && /\d/.test(text) && /,/.test(text) && /[\p{L}\p{M}]{3}/u.test(text) && !/[?₹%]/.test(text)) return { ...p, situation: undefined, address: { line1: text.trim().slice(0, 160) } };
    }
    // we asked who else could receive it: "my neighbour", "yes my brother", "yes"
    if (asked.away && t.conv.state !== 'awaiting_confirm' && !p.optOut && !p.situation && !p.refuse && !p.isQuestion && !p.address && text.trim().split(/\s+/).length <= 8 && !noneSuits(text) && (namesReceiver(text) || (asked.away === 'asked' && p.yes && isPlainReply(text))))
      return { ...p, yes: false, situation: 'someone_else', note: namesReceiver(text) ? (p.note ?? text.replace(/\s+/g, ' ').trim().slice(0, 120)) : 'Someone else will receive it' };
    // "Lake View Towers", then "Hill Road": each line on its own joins the address, wherever we are in it
    if (!p.optOut && !p.address?.line1 && !p.address?.pincode && !p.address?.landmark && !hasSchedule(p) && !p.isQuestion && (asked.kind === 'address' || (t.conv.reason_code === 'ADDRESS_ISSUE' && !asked.kind)) && !['resolved', 'closed'].includes(t.conv.state)) {
      const piece = addressPiece(text);
      // asked for a landmark, a building or road name is the landmark, unless all we have is a door number
      const forLandmark = !!asked.line1 && !!asked.pincode && !asked.landmark && !asked.noLandmark && !doorOnly(asked.line1);
      if (piece && !forLandmark) return { ...p, situation: undefined, wrongNumber: false, yes: false, no: false, refuse: false, note: undefined, address: { line1: piece } };
    }
    if (!this.reader || p.optOut || isPlainReply(text) || (p.address?.line1 && p.address.pincode)) return p;
    try {
      const started = performance.now();
      const r = await this.reader.read(text);
      t.confidence = r.confidence;
      const fused = fuse(p, r, text);
      await this.event(t.conv, 'READER_READ', { intent: r.intent, confidence: r.confidence, used: fused !== p, ms: Math.round(performance.now() - started), ranked: r.ranked }, 'agent', t.traceId);
      return fused;
    } catch {
      return p; // the reader is a helper: without it the rules still answer
    }
  }

  private say(t: Turn, key: TemplateKey, vars: Record<string, string | number> = {}) {
    t.out.push(render(t.lang, key, { ...this.baseVars({ ...t.conv, language: t.lang }), ...vars }, t.tone));
  }

  private async flush(t: Turn): Promise<string[]> {
    for (const m of t.out) await this.store.addMessage(t.conv.id, 'agent', m);
    if (t.out.length) t.patch.last_agent_at = this.iso();
    if (Object.keys(t.patch).length) await this.store.updateConversation(t.conv.id, t.patch);
    if (t.patch.needs_ops && !t.asked) this.alert?.(t.conv, t.patch.ops_reason ?? 'needs a person');
    return t.out;
  }

  /** The word this customer was told to wait for, if a cash delivery is booked. */
  private doorWord(c: Conversation): string | undefined {
    const note = (c.outcome_detail as { note?: string } | null)?.note;
    return c.state === 'resolved' || c.state === 'handed_off' ? note?.match(DOOR_NOTE)?.[1] : undefined;
  }

  private pending(t: Turn): Pending {
    return { ...(('pending' in t.patch ? t.patch.pending : t.conv.pending) as Pending | null) };
  }

  private async route(t: Turn, p: Parsed, text: string): Promise<void> {
    const c = t.conv;
    if (p.optOut) return this.optOut(t);
    // Once a door word is out, "he's saying it wrong" means someone may be asking for cash who should not get it.
    const word = this.doorWord(c);
    if (word) {
      const quoted = text.match(DOOR_QUOTE);
      const same = quoted && `${quoted[1]} ${quoted[2]}`.toLowerCase() === word.toLowerCase();
      if (same && !doorWordWrong(text)) return this.say(t, 'door_word_ok', { word, amount: this.baseVars(c).amount! });
      if (quoted || doorWordWrong(text)) p = { ...p, situation: 'door_word_mismatch' };
    } else if (p.situation === 'door_word_mismatch' && !/\bdoor\s*(?:word|code)\b/i.test(text)) {
      p = { ...p, situation: undefined, no: true }; // no word was given yet: "that's wrong" is about our offer
    }
    if (p.situation && DOOR_ISSUES.has(p.situation)) {
      const reason = p.situation;
      if (reason === 'delivery_disputed') await this.recordDispute(t, reason);
      const reply = reason === 'courier_lost' || reason === 'delivery_disputed' ? reason : 'unsafe_payment';
      if (c.state === 'resolved' || c.state === 'resolving') {
        await this.needsPerson(t, reason);
        return this.say(t, reply);
      }
      t.patch.pending = null;
      return this.handoff(t, reason, reply);
    }
    if (p.situation?.startsWith('ask_')) {
      const id = p.situation.slice(4);
      const answer = this.kb?.byId(id, t.lang, this.baseVars({ ...c, language: t.lang }));
      if (answer && !promiseViolation(answer) && c.state !== 'closed') {
        await this.event(c, 'KB_ANSWERED', { id, score: 1 }, 'agent', t.traceId);
        t.out.push(answer);
        if (hasSchedule(p) && WAITING.includes(c.state)) return this.collectSchedule(t, p);
        if (WAITING.includes(c.state)) this.resume(t);
        return;
      }
    }
    if (p.situation === 'bot_identity') {
      this.say(t, 'bot_identity');
      if (WAITING.includes(c.state)) this.resume(t);
      return;
    }
    if (p.situation === 'person_requested' || p.situation === 'pincode_unknown' || p.situation === 'identity_check') {
      if (p.situation === 'identity_check') this.say(t, 'bot_identity');
      if (c.state === 'resolved' || c.state === 'resolving') {
        await this.needsPerson(t, p.situation);
        return this.say(t, 'desk_ack');
      }
      t.patch.pending = null;
      return this.handoff(t, p.situation, 'desk_ack');
    }
    // Telugu, Kannada, Malayalam, Bengali, Gujarati, Punjabi, Odia, Urdu: say what we can read, and bring a person
    if (OTHER_SCRIPT.test(text) && c.state !== 'closed' && !hasSchedule(p) && !p.address) {
      if (c.state === 'resolved') Object.assign(t.patch, { needs_ops: 1, ops_reason: 'other_language' });
      else await this.handoff(t, 'other_language');
      return this.say(t, 'other_language');
    }

    if (c.state === 'closed') {
      const actionable = hasSchedule(p) || p.wantsPrepaid || p.refuse || !!p.address;
      if (p.abusive || !actionable) return; // closed politely: do not argue or re-engage
      t.patch.state = 'awaiting_reply';
    }
    if (c.state === 'resolved') {
      if (p.situation === 'complaint' || p.situation === 'contact_trouble') {
        await this.handleSituation(t, p, text);
        return;
      }
      if ((p.situation === 'address' && !p.address) || p.situation === 'denied_confirmation') {
        await this.needsPerson(t, 'change_after_resolution');
        return this.say(t, p.situation === 'address' ? 'address_review' : 'desk_ack');
      }
      const detail = (c.outcome_detail ?? {}) as { date?: string; slot?: Slot };
      if (p.situation === 'ask_time' && c.outcome !== 'reattempt' && c.outcome !== 'rto') return this.say(t, 'ask_day_slot');
      if ((p.statusAsk || p.situation === 'ask_time') && c.outcome === 'reattempt' && detail.date && detail.slot) {
        return this.say(t, 'status_booked', { date: dateLabel(t.lang, detail.date), slot: slotLabel(t.lang, detail.slot) });
      }
      if (c.outcome === 'reattempt' && (detail as Visit).check?.startsWith('asked') && (await this.dayCheckAnswer(t, p, text, detail as Visit))) return;
      // A different kind of request is still open: a slot after an address fix or a payment switch, and the reverse.
      const followUp =
        (hasSchedule(p) && (c.outcome === 'address_update' || c.outcome === 'prepaid') && !p.refuse) ||
        (c.outcome === 'reattempt' && !hasSchedule(p) && !p.refuse && ((p.address?.line1 ?? p.address?.pincode) !== undefined || p.wantsPrepaid));
      const wantsChange = (hasSchedule(p) || !!p.address || p.refuse || p.wantsPrepaid || SHIFTS.has(p.situation ?? '') || (c.outcome === 'prepaid' && p.situation === 'cash_only')) && !p.yes;
      if (followUp) {
        t.patch.state = 'awaiting_reply';
        t.conv = { ...c, state: 'awaiting_reply', pending: c.pending?.note ? { note: c.pending.note } : null };
        return this.route(t, p, text);
      }
      if (p.situation && PEOPLE.has(p.situation) && (await this.handleSituation(t, p, text))) return;
      if (wantsChange) {
        Object.assign(t.patch, { needs_ops: 1, ops_reason: 'change_after_resolution' });
        await this.event(c, 'CHANGE_REQUESTED_AFTER_RESOLUTION', null, 'customer', t.traceId);
        return this.say(t, 'change_after_done');
      }
      if (detail.date && detail.slot && (detail as Visit).check?.startsWith('asked')) return this.say(t, 'status_booked', { date: dateLabel(t.lang, detail.date), slot: slotLabel(t.lang, detail.slot) });
      // "make it wednesday" went to the desk; a later "yes" is about that change, not the old booking
      return this.say(t, c.needs_ops && c.ops_reason === 'change_after_resolution' ? 'change_waiting' : 'already_done');
    }
    if (c.state === 'resolving') return this.say(t, 'tms_delay');
    if (c.state === 'handed_off') t.patch.state = 'awaiting_reply';

    // angry, but they named a day and time: they want the parcel, so book it
    if (p.abusive && !(p.slot && (p.dayOffset !== undefined || p.weekday !== undefined))) return this.closePolitely(t);
    if (await this.continueAddress(t, p, text)) return;
    if (p.discountAsk) {
      await this.event(c, 'SAFETY_NO_PROMISE', null, 'agent', t.traceId);
      this.say(t, 'no_promise');
      // "come tomorrow evening, any discount?": decline the discount but don't lose the booking
      return hasSchedule(p) ? this.collectSchedule(t, p) : undefined;
    }
    // "I told you, I never ordered it": after a refusal at the door this is the refusal again, not a wrong number
    if (p.wrongNumber && !(p.refuse && (c.reason_code === 'CUSTOMER_REFUSED' || this.pending(t).kind === 'rto'))) return this.wrongNumber(t);
    // "call me" alone asks for a call; "call me ... tomorrow evening" is a reschedule and is handled below
    if (p.callMe && !hasSchedule(p) && !p.address && !p.wantsPrepaid && !p.refuse) return this.requestCall(t);

    // we asked who else could receive it, or offered other days, and nothing suits them
    const tried = this.pending(t);
    if ((tried.away || tried.outside) && !hasSchedule(p) && !p.address && !p.refuse && !p.wantsPrepaid && p.situation !== 'someone_else' && p.situation !== 'ask_time' && !p.statusAsk
      && (p.situation === 'away' || p.situation === 'far_date' || (tried.away && (p.no || p.unsure || p.postpone)) || (!p.yes && noneSuits(text)))) return this.cannotReceive(t);

    if (p.situation && (await this.handleSituation(t, p, text))) return;

    const pending = this.pending(t);
    if (c.state === 'awaiting_confirm' && pending.kind) {
      // asked "are you sure you want it returned?", "yes return it" and "no, I don't want it" both mean go ahead
      if (pending.kind === 'rto' && p.refuse && !p.isQuestion && !hasSchedule(p)) return this.commit(t, pending);
      const changed = this.bringsNewInfo(pending, p);
      if (p.yes && !changed) return this.commit(t, p.note && pending.kind === 'reattempt' ? { ...pending, note: p.note } : pending);
      if (p.no && !changed) {
        t.patch.state = 'awaiting_reply';
        return this.say(t, 'ask_change');
      }
    }

    // we asked "do you still want it?" and they said no
    if (p.no && c.reason_code === 'CUSTOMER_REFUSED' && !pending.kind && isPlainReply(text)) return this.proposeRto(t);
    if (p.refuse && !hasSchedule(p)) return this.proposeRto(t);
    if (p.conditional && !hasSchedule(p) && !p.address) return this.propose(t, { ...p, unsure: true });
    if (p.wantsPrepaid && !p.address?.line1) return this.proposePrepaid(t, p);
    const addressFollowUp = pending.kind === 'address' && (/\d/.test(text) || NO_LANDMARK.test(text) || !!p.address);
    if (p.address || addressFollowUp) return this.collectAddress(t, p, text);
    // "not today" with no other day: propose the next possible day instead of booking the one ruled out
    if (p.notDay !== undefined && p.dayOffset === undefined && p.weekday === undefined) return this.propose(t, p, p.notDay);
    if (hasSchedule(p)) return this.collectSchedule(t, p);
    if (p.statusAsk) {
      this.say(t, 'status_pending');
      return this.resume(t);
    }
    // busy / sleepy / later / don't know: make one concrete offer the customer can accept with a single "yes"
    if (p.postpone || p.unsure) {
      if (c.reason_code === 'ADDRESS_ISSUE' || pending.kind === 'address') {
        t.patch.pending = { ...pending, kind: 'address' };
        return this.say(t, 'address_later');
      }
      return this.propose(t, p);
    }
    if (p.wantsDelivery && c.state === 'awaiting_confirm' && pending.kind && pending.kind !== 'rto') return this.resume(t);
    if (p.wantsDelivery || p.yes) return this.askNext(t);
    if (p.offTopic) return this.redirect(t);

    // Rules found no intent: ask the trained model (confidence-gated, logged), then KB, then LLM, then abstain.
    if (this.intentModel && !t.fromModel && !t.fromLlm) {
      const pred = this.intentModel.predict(text);
      const gate = pred.intent === 'abuse' || pred.intent === 'opt_out' ? 0.85 : 0.7;
      const used = pred.confidence >= gate;
      await this.event(c, 'MODEL_CLASSIFIED', { intent: pred.intent, confidence: pred.confidence, used, ranked: pred.ranked }, 'agent', t.traceId);
      if (used) {
        const mapped = fromModelIntent(pred.intent);
        if (doubtfulYes(p, mapped)) return this.resume(t);
        if (mapped === 'ask_address') return this.askAddress(t);
        if (mapped) return this.route({ ...t, fromModel: true }, { ...p, ...mapped }, text);
      }
    }
    // Grounded KB answer (questions only), then LLM, then abstain.
    const hit = p.isQuestion ? this.kb?.answer(text, t.lang, this.baseVars({ ...c, language: t.lang })) : null;
    // asking how to stop messages is itself a request to stop: honour it (legal prefers over-honouring STOP)
    if (hit?.id === 'stop') return this.optOut(t);
    if (hit && !promiseViolation(hit.text)) {
      await this.event(c, 'KB_ANSWERED', { id: hit.id, score: hit.score }, 'agent', t.traceId);
      t.out.push(hit.text);
      return this.resume(t);
    }
    if (this.classifier && c.source !== 'simulation' && !t.fromLlm && !looksLikeAddress(text)) {
      const r = await this.classifier.classify({ text, lang: t.lang, reason: c.reason_code, state: c.state, customerName: c.customer_name });
      t.patch.llm_calls = c.llm_calls + 1;
      t.patch.llm_cost_inr = c.llm_cost_inr + (r?.costInr ?? 0);
      await this.event(c, 'LLM_CLASSIFIED', r ? { provider: r.provider, intent: r.intent, ms: r.ms, costInr: r.costInr } : { provider: null, result: 'abstain' }, 'agent', t.traceId);
      if (r && r.intent.confidence >= 0.6) {
        const mapped = fromLlm(r.intent);
        if (doubtfulYes(p, mapped)) return this.resume(t);
        if (mapped === 'ask_address') return this.askAddress(t);
        if (mapped) return this.route({ ...t, fromLlm: true }, mapped, text).then(() => undefined);
      }
    }
    return this.abstain(t);
  }

  private bringsNewInfo(pending: Pending, p: Parsed): boolean {
    if (p.refuse && pending.kind !== 'rto') return true;
    if (p.wantsPrepaid && pending.kind !== 'prepaid') return true;
    if (p.address) {
      const a = p.address;
      if ((a.line1 && a.line1 !== pending.line1) || (a.landmark && a.landmark !== pending.landmark) || (a.pincode && a.pincode !== pending.pincode)) return true;
    }
    if (p.slotAmbiguous || p.conditional || p.dayOfMonth !== undefined || p.dayShift) return true;
    if (p.slot && p.slot !== pending.slot) return true;
    if (p.dayOffset !== undefined || p.weekday !== undefined) {
      const requested = resolveReattemptDate(this.now(), p);
      if (!requested.ok || requested.date !== pending.date) return true;
    }
    return false;
  }

  private nextQuestionKey(c: Conversation): TemplateKey {
    if (c.reason_code === 'ADDRESS_ISSUE') return 'q_address';
    if (c.reason_code === 'COD_NOT_READY' && !c.pending?.cashOnly) return 'q_cod';
    return 'q_schedule';
  }

  /** After answering a side question: repeat the offer on the table, or ask the open question again. */
  private resume(t: Turn): void {
    const p = this.pending(t);
    if ((t.patch.state ?? t.conv.state) === 'awaiting_confirm') {
      if (p.kind === 'reattempt' && p.date && p.slot) return this.say(t, 'confirm_reattempt', { date: dateLabel(t.lang, p.date), slot: slotLabel(t.lang, p.slot) });
      if (p.kind === 'prepaid') return this.say(t, 'confirm_prepaid');
      if (p.kind === 'rto') return this.say(t, 'confirm_rto');
      if (p.kind === 'address' && p.line1) return this.say(t, 'confirm_address', { address: addressLabel(t.lang, { line1: p.line1, landmark: p.landmark, city: cityFor(p.pincode, t.conv.city), pincode: p.pincode ?? '' }) });
    }
    if (p.kind === 'address' && p.line1) return this.say(t, !p.pincode ? 'ask_pincode' : 'ask_landmark');
    if (p.kind === 'reattempt' && p.date) return this.say(t, 'ask_slot', { date: dateLabel(t.lang, p.date) });
    if (p.kind === 'reattempt' && p.slot) return this.say(t, 'ask_day', { slot: slotLabel(t.lang, p.slot) });
    this.say(t, this.nextQuestionKey(t.conv));
  }

  /** The answer to the check before a visit. "Yes" keeps the booking; anything that puts it in doubt goes to a person at once. */
  private async dayCheckAnswer(t: Turn, p: Parsed, text: string, visit: Visit): Promise<boolean> {
    const c = t.conv;
    // paying online, returning the parcel, a new address and the desk's topics keep their own path, each with its own yes
    if (p.wantsPrepaid || p.refuse || p.address || (p.situation && p.situation !== 'courier_disputed' && PEOPLE.has(p.situation)) || !visit.date || !visit.slot) return false;
    if (slotHasPassed({ date: visit.date, slot: visit.slot }, this.now())) return false;
    const said = text.replace(/\bno\s+(?:problem|issues?|worries)\b/gi, ' ');
    // "yes, evening is fine" repeats the booking; any other day or time asks to move it
    const sameVisit = p.slot === visit.slot && p.weekday === undefined && p.dayOfMonth === undefined && (p.dayOffset === undefined || addDays(istToday(this.now()), p.dayOffset) === visit.date);
    const moves = (hasSchedule(p) && !sameVisit) || SHIFTS.has(p.situation ?? '');
    if ((p.isQuestion || p.statusAsk) && !p.yes && !moves) return false;
    const no = NOT_READY.test(said) || moves;
    const ready = !no && (p.yes || READY.test(said));
    const doubt = !ready && (no || p.no || p.situation === 'no_money' || p.situation === 'courier_disputed');
    // never answer "stuck at work" with "it's booked": ask once more, then a person reads it
    if (!ready && !doubt && visit.check === 'asked') {
      t.patch.outcome_detail = { ...c.outcome_detail, check: 'asked_twice' };
      this.say(t, 'day_check_again', { date: dateLabel(t.lang, visit.date), slot: slotLabel(t.lang, visit.slot) });
      return true;
    }
    t.patch.outcome_detail = { ...c.outcome_detail, check: ready ? 'ready' : 'not_ready' };
    await this.event(c, ready ? 'DAY_CHECK_READY' : 'DAY_CHECK_NOT_READY', null, 'customer', t.traceId);
    if (!ready) await this.needsPerson(t, 'not_ready_for_visit');
    this.say(t, ready ? 'day_check_yes' : 'day_check_no', { date: dateLabel(t.lang, visit.date), slot: slotLabel(t.lang, visit.slot) });
    return true;
  }

  private async needsPerson(t: Turn, reason: string) {
    Object.assign(t.patch, { needs_ops: 1, ops_reason: reason });
    await this.event(t.conv, 'FLAGGED_FOR_DESK', { reason }, 'agent', t.traceId);
  }

  private async recordDispute(t: Turn, kind: string) {
    const c = t.conv;
    const proof = kind === 'delivery_disputed'
      ? 'The customer reports non-receipt. Please provide proof of delivery, including handover time and recipient confirmation.'
      : 'The customer disputes the visit. Please provide proof of the attempted delivery, including visit time, location scan and contact attempt log.';
    await this.event(c, 'COURIER_DISPUTED', {
      logged_reason: c.reason_code, kind,
      proof_request: 'Shipment ' + c.awb + ' (' + c.ndr_id + '). ' + proof + ' Reply through the internal delivery system.',
    }, 'customer', t.traceId);
  }

  /** The situations a delivery chat really runs into beyond "when" and "where". Returns false to carry on as usual. */
  private async handleSituation(t: Turn, p: Parsed, text: string): Promise<boolean> {
    const c = t.conv;
    const pending = this.pending(t);
    const then = async (): Promise<true> => {
      if (p.address) await this.collectAddress(t, p, text);
      else if (hasSchedule(p)) await this.collectSchedule(t, p);
      else this.resume(t);
      return true;
    };
    const { amount, item } = this.baseVars(c);
    switch (p.situation) {
      case 'denied_confirmation':
        Object.assign(t.patch, { state: 'awaiting_reply', pending: null });
        this.say(t, 'ask_change');
        return true;
      case 'message_requested':
        return then();
      case 'cash_only':
        if (c.ndr.payment_mode !== 'COD' || c.outcome === 'prepaid') {
          await this.handoff(t, 'payment_review', 'desk_ack');
          return true;
        }
        this.say(t, 'cash_ack');
        if (pending.kind === 'address') return then();
        t.patch.pending = { ...(pending.kind === 'reattempt' ? pending : {}), kind: 'reattempt', cashOnly: true } satisfies Pending;
        if (pending.kind === 'reattempt' || hasSchedule(p)) return then();
        t.patch.state = 'awaiting_reply';
        this.say(t, 'ask_day_slot');
        return true;
      case 'already_received':
        return (await this.handoff(t, 'customer_says_received', 'received_ack'), true);
      case 'already_paid':
        return (await this.handoff(t, 'customer_says_paid', 'paid_ack'), true);
      case 'payment_trouble':
        return (await this.handoff(t, 'payment_trouble', 'paid_ack'), true);
      case 'part_payment':
        this.say(t, 'part_payment');
        if (pending.kind === 'prepaid') Object.assign(t.patch, { state: 'awaiting_reply', pending: null });
        if (c.ndr.payment_mode === 'COD' && c.state !== 'resolved') this.say(t, 'q_cod');
        return true;
      case 'open_box':
        await this.needsPerson(t, 'open_box');
        this.say(t, 'open_box');
        return c.state === 'resolved' ? true : then();
      case 'needs_change': {
        const note = 'Carry change: ' + text.replace(/\s+/g, ' ').trim().slice(0, 100);
        this.say(t, 'needs_change');
        if (c.state === 'resolved') return (await this.needsPerson(t, 'needs_change'), true);
        if (pending.kind === 'address' || pending.kind === 'prepaid' || pending.kind === 'rto') return then();
        t.patch.pending = { ...pending, kind: 'reattempt', note, cashOnly: true } satisfies Pending;
        return hasSchedule(p) || pending.kind ? then() : (this.say(t, 'ask_day_slot'), true);
      }
      case 'damaged':
        return (await this.handoff(t, 'damaged_or_wrong_item', 'damaged_ack'), true);
      case 'bereaved':
        return (await this.handoff(t, 'bereavement', 'bereaved_ack'), true);
      case 'other_parcel':
        return (await this.handoff(t, 'asks_about_another_order', 'handoff_unclear'), true);
      case 'legal_threat':
        return (await this.handoff(t, 'legal_threat', 'legal_ack'), true);
      case 'complaint':
      case 'contact_trouble':
        // what the courier logged and what the customer says disagree: the desk can count these per hub
        await this.recordDispute(t, p.situation);
        await this.needsPerson(t, 'courier_disputed');
        this.say(t, 'complaint_ack');
        if (c.state === 'resolved') return true;
        // "nobody came to 7 Rose Street" says where they waited; it is not a new address
        if (p.address && !p.address.pincode && c.reason_code !== 'ADDRESS_ISSUE' && pending.kind !== 'address') p = { ...p, address: undefined };
        return then();
      case 'price_dispute':
        await this.needsPerson(t, 'price_dispute');
        this.say(t, 'price_info', { amount: amount! });
        return then();
      case 'change_number':
        await this.needsPerson(t, 'change_number');
        this.say(t, 'number_ack');
        return then();
      case 'change_item':
        this.say(t, 'item_fixed');
        return then();
      case 'self_pickup':
        await this.needsPerson(t, 'self_pickup');
        this.say(t, 'pickup_ack');
        return then();
      case 'otp_issue':
        this.say(t, 'otp_info');
        return then();
      case 'which_order':
        this.say(t, 'order_info', { item: item!, amount: amount! });
        return then();
      case 'address':
        if (p.address || hasSchedule(p) || pending.kind === 'address') return false;
        return (this.askAddress(t), true);
      case 'greeting':
        if (hasSchedule(p) || p.address) return then();
        this.say(t, 'hello');
        return then();
      case 'repeat':
        return then();
      case 'change_language': {
        const asked = languageAsked(text);
        if (!asked) return false;
        t.lang = this.replyLang(c.brand, asked);
        t.patch.language = t.lang;
        return then();
      }
      case 'wait_short':
        if (hasSchedule(p)) return false;
        this.say(t, 'courier_left');
        await this.propose(t, p);
        return true;
      case 'no_money':
        if (hasSchedule(p)) return false;
        if (!this.allowed(t, 'payment_mode')) return (await this.propose(t, { ...p, postpone: true }), true);
        Object.assign(t.patch, { state: 'awaiting_reply', pending: null });
        this.say(t, 'q_cod');
        return true;
      case 'directions':
      case 'instruction': {
        const note = text.replace(/\s+/g, ' ').trim().slice(0, 120);
        if (p.address || pending.kind === 'address') return false;
        if (hasSchedule(p) || (pending.kind === 'reattempt' && pending.date && pending.slot)) return (await this.collectSchedule(t, { ...p, note: p.note ?? note }), true);
        t.patch.pending = { ...pending, note: p.note ?? note };
        this.say(t, 'note_line', { note: p.note ?? note });
        return then();
      }
      case 'not_that_day':
        if (hasSchedule(p) || p.notDay !== undefined || !pending.date) return false; // "not today" names its own day
        await this.propose(t, p, this.offsetOf(pending.date));
        return true;
      case 'far_date':
        if (hasSchedule(p)) return false;
        t.patch.pending = { kind: 'reattempt', slot: pending.slot, note: pending.note, outside: pending.outside } satisfies Pending;
        t.patch.state = 'awaiting_reply';
        return (await this.outsideWindow(t), true);
      case 'away':
        // an address half given, or a day they did name, comes first
        if (hasSchedule(p) || p.address || p.notDay !== undefined || p.refuse || pending.kind === 'address') return false;
        return (await this.cannotReceive(t), true);
      case 'someone_else': {
        if (p.address || p.refuse || p.wantsPrepaid) return false;
        const note = p.note ?? text.replace(/\s+/g, ' ').trim().slice(0, 120);
        if (hasSchedule(p) || (pending.kind === 'reattempt' && pending.date && pending.slot)) return (await this.collectSchedule(t, { ...p, note }), true);
        this.say(t, 'other_ok');
        if (c.ndr.payment_mode === 'COD' && c.outcome !== 'prepaid') this.say(t, 'other_cash', { amount: amount! });
        if (pending.kind === 'address' || c.reason_code === 'ADDRESS_ISSUE') {
          t.patch.pending = { ...pending, note };
          return then();
        }
        t.patch.pending = { kind: 'reattempt', slot: pending.slot, note, cashOnly: true, ...(pending.away ? { away: 'desk' } : {}) } satisfies Pending;
        t.patch.state = 'awaiting_reply';
        this.say(t, 'ask_day_slot');
        return true;
      }
      case 'ask_time':
        if (hasSchedule(p)) return false;
        return then();
      case 'time_earlier':
      case 'time_later': {
        if (hasSchedule(p) || !pending.slot) return false;
        const next = SLOTS[SLOTS.indexOf(pending.slot) + (p.situation === 'time_later' ? 1 : -1)];
        if (next) return (await this.collectSchedule(t, { ...p, slot: next }), true);
        this.say(t, p.situation === 'time_later' ? 'slot_last' : 'slot_first', { slot: slotLabel(t.lang, pending.slot) });
        this.resume(t);
        return true;
      }
      default:
        return false;
    }
  }

  /** A day we cannot book. Listing the same days twice helps nobody, so the second time we ask who else could receive it. */
  private async outsideWindow(t: Turn) {
    const s = this.pending(t);
    t.patch.pending = { ...s, outside: (s.outside ?? 0) + 1 };
    return s.away || s.outside ? this.cannotReceive(t) : this.say(t, 'out_of_window');
  }

  /** They are away for every day we can book: could someone else receive it? If not, a person decides, and we promise nothing. */
  private async cannotReceive(t: Turn) {
    const s = this.pending(t);
    t.patch.state = 'awaiting_reply';
    t.patch.pending = { kind: 'reattempt', note: s.note, cashOnly: s.cashOnly, outside: s.outside, away: s.away ? 'desk' : 'asked' } satisfies Pending;
    const last = validReattemptDates(this.now()).at(-1);
    const vars = { last: last ? dateLabel(t.lang, last) : '' };
    if (!s.away) return this.say(t, 'away_ask', vars);
    await this.handoff(t, 'away_too_long');
    this.say(t, 'away_desk', vars);
  }

  private offsetOf(date: string): number {
    return Math.round((Date.parse(date) - Date.parse(istToday(this.now()))) / 86_400_000);
  }

  private redirect(t: Turn) {
    this.say(t, 'redirect', { question: render(t.lang, this.nextQuestionKey(t.conv), this.baseVars(t.conv), t.tone) });
  }

  private askAddress(t: Turn) {
    // "ok" to "what is the pincode?" keeps the lines they already sent
    const had = this.pending(t);
    if (had.kind === 'address' && had.line1) return this.collectAddress(t, { ...parseMessage(''), address: undefined }, '');
    t.patch.pending = { kind: 'address' } satisfies Pending;
    t.patch.state = 'awaiting_reply';
    this.say(t, 'ask_address');
  }

  private askNext(t: Turn) {
    if (t.conv.reason_code === 'ADDRESS_ISSUE') return this.askAddress(t);
    if (t.conv.reason_code === 'COD_NOT_READY' && !this.pending(t).cashOnly) {
      Object.assign(t.patch, { state: 'awaiting_reply', pending: null });
      return this.say(t, 'q_cod');
    }
    t.patch.pending = { kind: 'reattempt', note: this.pending(t).note, cashOnly: this.pending(t).cashOnly } satisfies Pending;
    t.patch.state = 'awaiting_reply'; // no day yet: a bare "yes" must not be read as a booking
    this.say(t, 'ask_day_slot');
  }

  private async abstain(t: Turn) {
    const pending = this.pending(t);
    pending.misses = (pending.misses ?? 0) + 1;
    // whatever they meant, they did not say yes: a later "yes" must not book the offer they were replying to
    if (t.conv.state === 'awaiting_confirm') t.patch.state = 'awaiting_reply';
    t.patch.pending = pending;
    await this.event(t.conv, 'AGENT_ABSTAINED', { misses: pending.misses }, 'agent', t.traceId);
    if (pending.misses >= 2) return this.handoff(t, 'unclear_messages', 'handoff_unclear');
    this.say(t, 'clarify', { question: render(t.lang, this.nextQuestionKey(t.conv), this.baseVars(t.conv), t.tone) });
  }

  private async handoff(t: Turn, reason: string, key?: TemplateKey) {
    Object.assign(t.patch, { state: 'handed_off', needs_ops: 1, ops_reason: reason, outcome: t.conv.outcome ?? 'handed_off' });
    await this.event(t.conv, 'HANDED_OFF', { reason }, 'agent', t.traceId);
    if (key) this.say(t, key);
  }

  private async propose(t: Turn, p: Parsed, exclude?: number) {
    const prev = this.pending(t);
    const today = istToday(this.now());
    const excludedDate = exclude !== undefined ? addDays(today, exclude) : undefined;
    const dates = validReattemptDates(this.now()).filter((d) => d !== excludedDate);
    // keep the day already on offer unless it was the one ruled out
    const onOffer = prev.kind === 'reattempt' && prev.date && dates.includes(prev.date) ? prev.date : undefined;
    const date = onOffer ?? dates.find((d) => d > today) ?? dates[0];
    if (!date) return this.say(t, 'out_of_window');
    const proposals = (prev.proposals ?? 0) + 1;
    if (proposals > 4) return this.handoff(t, 'keeps_postponing', 'handoff_unclear');
    const slot: Slot = p.slot ?? (prev.kind === 'reattempt' ? prev.slot : undefined) ?? 'evening';
    t.patch.pending = { kind: 'reattempt', date, slot, proposals, misses: prev.misses, note: p.note ?? prev.note, cashOnly: prev.cashOnly } satisfies Pending;
    t.patch.state = 'awaiting_confirm';
    await this.event(t.conv, 'SLOT_PROPOSED', { date, slot, reason: exclude !== undefined ? 'day_ruled_out' : p.unsure ? 'unsure' : 'postpone' }, 'agent', t.traceId);
    const vars = { date: dateLabel(t.lang, date), slot: slotLabel(t.lang, slot) };
    if (exclude !== undefined) return this.say(t, 'propose_not_day', { ...vars, excluded: relativeDayLabel(t.lang, exclude) });
    this.say(t, 'propose_slot', vars);
  }

  private async wrongNumber(t: Turn) {
    Object.assign(t.patch, { state: 'closed', outcome: t.conv.outcome ?? 'handed_off', needs_ops: 1, ops_reason: 'wrong_number', pending: null });
    await this.event(t.conv, 'WRONG_NUMBER_REPORTED', null, 'customer', t.traceId);
    this.say(t, 'wrong_number_ack');
  }

  private async requestCall(t: Turn) {
    // the in-page call is the bot's voice; someone who asks for a call wants a person
    if (this.voice && this.voice.kind !== 'web' && t.conv.source !== 'simulation') {
      const placed = await this.voice.call(t.conv, t.lang).catch(() => false);
      if (placed) {
        await this.event(t.conv, 'VOICE_CALL_PLACED', { trigger: 'customer_asked' }, 'agent', t.traceId);
        return this.say(t, 'calling_now');
      }
    }
    Object.assign(t.patch, { needs_ops: 1, ops_reason: 'callback_requested' });
    await this.event(t.conv, 'CALLBACK_REQUESTED', null, 'customer', t.traceId);
    this.say(t, 'callback_ack');
  }

  private async closePolitely(t: Turn) {
    Object.assign(t.patch, { state: 'closed', outcome: 'close_politely', needs_ops: 1, ops_reason: 'abusive', pending: null });
    await this.event(t.conv, 'CLOSED_POLITELY', { reason: 'abuse' }, 'agent', t.traceId);
    this.say(t, 'abuse_close');
  }

  private async optOut(t: Turn) {
    const c = t.conv;
    const keys = this.optOutKeys(c);
    await this.store.addOptOut(keys.shipment, c.awb);
    await this.store.addOptOut(keys.phone, c.awb);
    const r = await this.writer.execute(this.shipmentFor(c), { conversationId: c.id, awb: c.awb, ndrId: c.ndr_id, traceId: t.traceId }, 'opt_out', {});
    Object.assign(t.patch, { state: 'opted_out', outcome: 'opt_out', pending: null, needs_ops: 0 });
    await this.event(c, 'OPTED_OUT', { tms: r.ok ? 'recorded' : r.code }, 'customer', t.traceId);
    this.say(t, 'optout_done');
  }

  private allowed(t: Turn, action: 'reattempt' | 'address' | 'payment_mode' | 'rto'): boolean {
    return this.brands.get(t.conv.brand).allowedActions.includes(action);
  }

  private async proposeRto(t: Turn) {
    if (!this.allowed(t, 'rto')) return this.handoff(t, 'rto_not_allowed_for_brand', 'handoff_unclear');
    t.patch.pending = { kind: 'rto' } satisfies Pending;
    t.patch.state = 'awaiting_confirm';
    this.say(t, 'confirm_rto');
  }

  private async proposePrepaid(t: Turn, p: Parsed) {
    if (!this.allowed(t, 'payment_mode')) {
      t.patch.pending = { kind: 'reattempt' } satisfies Pending;
      return this.say(t, 'ask_day_slot');
    }
    const when = p.dayOffset !== undefined || p.weekday !== undefined ? resolveReattemptDate(this.now(), p) : null;
    const next = when && p.slot ? { date: when.ok ? when.date : when.reason === 'SUNDAY' ? when.suggestion : null, slot: p.slot } : null;
    const note = this.pending(t).note;
    t.patch.pending = { kind: 'prepaid', ...(note ? { note } : {}), ...(next?.date ? { next: { date: next.date, slot: next.slot } } : {}) } satisfies Pending;
    t.patch.state = 'awaiting_confirm';
    this.say(t, 'confirm_prepaid');
    await this.sayBoth(t);
  }

  /** The day came with the address or the payment: read both back, so one yes is enough. */
  private async sayBoth(t: Turn) {
    const p = t.patch.pending as Pending;
    if (!p.next?.date || !p.next.slot || p.pay || slotHasPassed({ date: p.next.date, slot: p.next.slot }, this.now()) || (await this.control.modeFor(t.conv)) !== 'live') return;
    p.both = true;
    this.say(t, 'also_visit', { date: dateLabel(t.lang, p.next.date), slot: slotLabel(t.lang, p.next.slot) });
  }

  private async checkPincode(t: Turn, pin: string): Promise<'ok' | 'invalid' | 'unserviceable' | 'unknown'> {
    const key = t.conv.tenant_id + ':' + pin;
    const cached = this.pincodeCache.get(key);
    if (cached) return cached;
    try {
      const r = await this.shipmentFor(t.conv).checkPincode(pin);
      const verdict = !r.valid ? 'invalid' : r.serviceable ? 'ok' : 'unserviceable';
      this.pincodeCache.set(key, verdict);
      return verdict;
    } catch {
      return 'unknown'; // TMS unavailable: the address write itself validates the pincode
    }
  }

  /** A new address is half given: keep it whatever they type next, and never book a visit to the old one meanwhile. */
  private async continueAddress(t: Turn, p: Parsed, text: string): Promise<boolean> {
    const a = this.pending(t);
    if (a.kind !== 'address' || !a.line1 || p.refuse || p.wrongNumber || p.callMe) return false;
    const confirming = t.conv.state === 'awaiting_confirm';
    const askedLandmark = !confirming && !!a.pincode && !a.landmark && !a.noLandmark;
    const place = namesAPlace(text);
    if (askedLandmark && !p.address?.pincode && !/\d{6}/.test(text)) {
      const answers = place || (!hasSchedule(p) && !p.wantsPrepaid && !p.isQuestion && !p.yes && !p.no && !p.unsure && !p.postpone && !p.discountAsk && !p.offTopic
        && (!p.situation || p.situation === 'address' || p.situation === 'directions' || p.situation === 'instruction'));
      const landmark = answers ? landmarkAnswer(text) : undefined;
      if (landmark && !p.address?.line1) return (await this.collectAddress(t, { ...p, address: { landmark } }, ''), true);
      // "yes", "no", "don't know": there is no landmark to add, so read the address back without one
      if (p.yes || p.no || p.unsure) return (await this.collectAddress(t, { ...p, address: { ...p.address } }, 'no landmark'), true);
    }
    if (place || p.address?.line1 || (!hasSchedule(p) && !p.wantsPrepaid)) return false;
    // "monday morning" or "I'll pay online" before the address is saved: remember it, finish the address first
    t.patch.pending = { ...a, ...(askedLandmark ? { noLandmark: true } : {}), ...(p.wantsPrepaid ? { pay: true } : {}), next: this.nextVisit(p, a.next) } satisfies Pending;
    if (confirming && p.yes && !p.no) return (await this.commit(t, t.patch.pending as Pending), true);
    this.say(t, 'address_first');
    await this.collectAddress(t, { ...p, address: undefined }, '');
    return true;
  }

  /** A day and time mentioned along the way, checked against the days we deliver. */
  private nextVisit(p: Parsed, before?: Pending['next']): Pending['next'] {
    const r = p.dayOffset !== undefined || p.weekday !== undefined ? resolveReattemptDate(this.now(), p) : null;
    const date = r ? (r.ok ? r.date : r.reason === 'SUNDAY' ? (r.suggestion ?? undefined) : undefined) : before?.date;
    const slot = p.slotAmbiguous ? before?.slot : (p.slot ?? before?.slot);
    return date || slot ? { ...(date ? { date } : {}), ...(slot ? { slot } : {}) } : undefined;
  }

  private async collectAddress(t: Turn, p: Parsed, text: string) {
    const prev = this.pending(t);
    const a: Pending = prev.kind === 'address' ? prev : { kind: 'address', misses: prev.misses, note: prev.note };
    if (p.address?.line1) a.line1 = p.address.pincode && a.pincode ? p.address.line1 : joinLine(a.line1, p.address.line1);
    if (p.address?.landmark) a.landmark = p.address.landmark;
    if (p.address?.pincode) a.pincode = p.address.pincode;
    if (NO_LANDMARK.test(text)) a.noLandmark = true;
    if (p.address?.line1) {
      if (p.wantsPrepaid) a.pay = true;
      if (hasSchedule(p)) a.next = this.nextVisit(p, a.next);
    }
    t.patch.pending = a;
    t.patch.state = 'awaiting_reply';

    if (!a.line1) return this.say(t, 'ask_address');
    if (!/\d/.test(a.line1)) return this.say(t, 'ask_house');
    if (!a.pincode) return this.say(t, 'ask_pincode');

    const pin = a.pincode;
    const verdict = isValidPincodeFormat(pin) ? await this.checkPincode(t, pin) : 'invalid';
    if (verdict === 'invalid' || verdict === 'unserviceable') {
      a.pincode = undefined;
      a.pinTries = (a.pinTries ?? 0) + 1;
      await this.event(t.conv, 'PINCODE_REJECTED', { pincode: pin, verdict }, 'agent', t.traceId);
      if (a.pinTries >= 3) return this.handoff(t, 'pincode_unresolved', 'handoff_unclear');
      return this.say(t, verdict === 'invalid' ? 'pincode_invalid' : 'pincode_unserviceable', { pin });
    }
    if (!a.landmark && !a.noLandmark) return this.say(t, 'ask_landmark');

    t.patch.state = 'awaiting_confirm';
    this.say(t, 'confirm_address', {
      address: addressLabel(t.lang, { line1: a.line1, landmark: a.landmark, city: cityFor(pin, t.conv.city), pincode: pin }),
    });
    a.both = undefined;
    await this.sayBoth(t);
  }

  private async collectSchedule(t: Turn, p: Parsed) {
    const prev = this.pending(t);
    const s: Pending = prev.kind === 'reattempt' ? prev : { kind: 'reattempt', misses: prev.misses, note: prev.note };
    if (p.dayOffset !== undefined) Object.assign(s, { dayOffset: p.dayOffset, weekday: undefined, date: undefined });
    if (p.weekday !== undefined) Object.assign(s, { weekday: p.weekday, dayOffset: undefined, date: undefined });
    if (p.dayShift !== undefined && p.dayOffset === undefined && p.weekday === undefined) {
      // counted from the day on offer; Sunday and the 3-day window are checked below like any other day
      const target = addDays(s.date ?? istToday(this.now()), p.dayShift);
      const offset = Math.round((Date.parse(target) - Date.parse(istToday(this.now()))) / 86_400_000);
      Object.assign(s, { dayOffset: offset, weekday: undefined, date: undefined });
    }
    if (p.dayOfMonth !== undefined) {
      const today = istToday(this.now());
      const offset = [...Array(31).keys()].find((n) => Number(addDays(today, n).slice(8)) === p.dayOfMonth) ?? 99;
      Object.assign(s, { dayOffset: offset, weekday: undefined, date: undefined });
    }
    if (p.slot) s.slot = p.slot;
    if (p.note) s.note = p.note;
    t.patch.pending = s;
    t.patch.state = 'awaiting_reply';

    if (!s.date) {
      if (s.dayOffset === undefined && s.weekday === undefined) {
        return this.say(t, s.slot ? 'ask_day' : 'ask_day_slot', s.slot ? { slot: slotLabel(t.lang, s.slot) } : {});
      }
      const r = resolveReattemptDate(this.now(), { dayOffset: s.dayOffset, weekday: s.weekday, nextWeek: p.nextWeek });
      if (r.ok) s.date = r.date;
      else if (r.reason === 'SUNDAY' && r.suggestion) {
        s.date = r.suggestion;
        this.say(t, 'sunday', { suggestion: dateLabel(t.lang, r.suggestion) });
      } else {
        Object.assign(s, { dayOffset: undefined, weekday: undefined });
        return this.outsideWindow(t);
      }
    }
    // 11 PM, "today evening": that slot is over, so offer the next delivery day instead of booking the past
    if (s.slot && !p.slotAmbiguous && slotHasPassed({ date: s.date, slot: s.slot }, this.now())) {
      Object.assign(t.patch, { pending: { ...s, date: undefined, dayOffset: undefined, weekday: undefined } });
      return this.propose(t, { ...p, slot: s.slot }, 0);
    }
    if (!s.slot || p.slotAmbiguous) return this.say(t, 'ask_slot', { date: dateLabel(t.lang, s.date) });

    Object.assign(s, { away: undefined, outside: undefined }); // a day is on offer: the next yes or no is about that
    t.patch.state = 'awaiting_confirm';
    this.say(t, 'confirm_reattempt', { date: dateLabel(t.lang, s.date), slot: slotLabel(t.lang, s.slot) });
    if (s.note) this.say(t, 'note_line', { note: s.note });
  }

  private async bookingNote(c: Conversation, offer: Pending, fallback: string): Promise<string> {
    const writes = await this.store.writesForNdr(c.awb, c.ndr_id);
    const current = writes.findLast(w => w.action === 'reattempt' && w.status !== 'rejected');
    // A repeated booking must retain its payload and idempotency key.
    if (current && current.payload.date === offer.date && current.payload.slot === offer.slot && typeof current.payload.note === 'string') return current.payload.note;
    const note = offer.note ? 'Customer note: ' + offer.note : fallback;
    if (c.ndr.payment_mode !== 'COD' || writes.some(w => w.action === 'payment_mode' && w.status !== 'rejected')) return note.slice(0, 200);
    const word = DOOR_WORDS[randomInt(DOOR_WORDS.length)] + ' ' + randomInt(10, 100);
    return ('Say ' + word + ' before collecting cash. ' + note).slice(0, 200);
  }

  private payloadFor(conv: Conversation, pending: Pending): { action: WriteAction; payload: Record<string, unknown> } {
    switch (pending.kind) {
      case 'reattempt':
        return { action: 'reattempt', payload: { date: pending.date, slot: pending.slot, note: pending.bookingNote } };
      case 'address':
        return {
          action: 'address',
          payload: { line1: pending.line1, city: cityFor(pending.pincode, conv.city), pincode: pending.pincode, ...(pending.landmark ? { landmark: pending.landmark } : {}) },
        };
      case 'prepaid':
        return { action: 'payment_mode', payload: { mode: 'prepaid' } };
      default:
        return { action: 'rto', payload: { reason: 'Customer declined the delivery via NDR chat' } };
    }
  }

  private async commit(t: Turn, pending: Pending) {
    const c = t.conv;
    await this.event(c, 'CUSTOMER_CONFIRMED', { kind: pending.kind }, 'customer', t.traceId);
    const mode = await this.control.modeFor(c);
    if (mode !== 'approve' && !(mode === 'visits' && pending.kind !== 'reattempt')) {
      await this.write(t, pending, 'agent');
      const next = t.patch.pending as Pending | null | undefined;
      // the visit was read back beside this change and the same yes covers it (if the TMS was slow, we ask again later)
      if (pending.both && t.patch.state === 'awaiting_confirm' && next?.kind === 'reattempt' && next.date === pending.next?.date && next.slot === pending.next?.slot) {
        t.out.pop();
        await this.write(t, next, 'agent');
      }
      return;
    }
    Object.assign(t.patch, {
      state: 'handed_off', needs_ops: 1, ops_reason: 'needs_approval',
      pending: { ...pending, approval: { hadReason: c.needs_ops ? c.ops_reason : null } } satisfies Pending,
    });
    await this.event(c, 'APPROVAL_ASKED', { kind: pending.kind }, 'agent', t.traceId);
    this.say(t, 'approval_wait');
  }

  /** The only way from a customer's yes to the TMS. */
  private async write(t: Turn, pending: Pending, actor: 'agent' | 'ops') {
    const c = t.conv;
    if (pending.kind === 'reattempt') pending.bookingNote = await this.bookingNote(c, pending, 'Rescheduled by customer via NDR chat');
    const { action, payload } = this.payloadFor(c, pending);
    const r = await this.writer.execute(
      this.shipmentFor(c),
      { conversationId: c.id, awb: c.awb, ndrId: c.ndr_id, traceId: t.traceId, actor },
      action,
      payload as never,
    );
    if (r.ok) return this.resolve(t, pending, (r.shipment?.payment_link as string | null | undefined) ?? null);
    if (r.retryable) {
      Object.assign(t.patch, { state: 'resolving', pending, outcome_detail: { write_key: r.key, kind: pending.kind } });
      return this.say(t, 'tms_delay');
    }
    switch (r.code) {
      case 'SUNDAY':
      case 'BAD_DATE':
        t.patch.pending = { kind: 'reattempt', slot: pending.slot } satisfies Pending;
        t.patch.state = 'awaiting_reply';
        return this.say(t, 'out_of_window');
      case 'BAD_SLOT':
        t.patch.pending = { ...pending, slot: undefined };
        t.patch.state = 'awaiting_reply';
        return this.say(t, 'ask_slot', { date: dateLabel(t.lang, pending.date ?? '') });
      case 'NOT_SERVICEABLE':
      case 'BAD_PINCODE':
        t.patch.pending = { ...pending, pincode: undefined };
        t.patch.state = 'awaiting_reply';
        return this.say(t, 'pincode_unserviceable', { pin: pending.pincode ?? '' });
      case 'OPTED_OUT':
        Object.assign(t.patch, { state: 'opted_out', outcome: 'opt_out', pending: null });
        return;
      case 'ALREADY_SCHEDULED':
      case 'RTO_CONFIRMED':
        return this.handoff(t, `blocked_${r.code.toLowerCase()}`, 'change_after_done');
      default:
        return this.handoff(t, `write_failed_${r.code.toLowerCase()}`, 'write_failed');
    }
  }

  private async resolve(t: Turn, pending: Pending, paymentLink: string | null) {
    const kind = pending.kind!;
    const outcome = OUTCOME_FOR[kind];
    const { payload } = this.payloadFor(t.conv, pending);
    const keepAlert = t.conv.needs_ops && !CONCERNS.has(t.conv.ops_reason ?? '') && (t.conv.state === 'resolving' || t.conv.ops_reason === 'courier_disputed' || DOOR_ISSUES.has(t.conv.ops_reason ?? ''));
    Object.assign(t.patch, {
      state: 'resolved',
      outcome,
      outcome_detail: { ...payload, ...(paymentLink ? { payment_link: paymentLink } : {}) },
      resolved_at: this.iso(),
      pending: null,
      needs_ops: keepAlert ? 1 : 0,
      ops_reason: keepAlert ? t.conv.ops_reason : null,
    });
    // "give it to my neighbour" was about the visit, which comes next
    if ((kind === 'address' || kind === 'prepaid') && pending.note) t.patch.pending = { note: pending.note } satisfies Pending;
    await this.event(t.conv, 'OUTCOME_RECORDED', { outcome }, 'agent', t.traceId);
    this.sayDone(t, kind, pending, paymentLink);
    const word = pending.bookingNote?.match(DOOR_NOTE)?.[1];
    if (kind === 'reattempt' && word) this.say(t, pending.note && (namesReceiver(pending.note) || /^Someone else/.test(pending.note)) ? 'door_word_other' : 'door_word', { word });
    if (kind === 'address' && pending.pay && t.conv.ndr.payment_mode === 'COD' && this.allowed(t, 'payment_mode')) {
      Object.assign(t.patch, { state: 'awaiting_confirm', pending: { kind: 'prepaid', next: pending.next } satisfies Pending });
      return this.say(t, 'confirm_prepaid');
    }
    if (kind === 'prepaid' && pending.note && !pending.next) this.say(t, 'ask_day_slot');
    if ((kind === 'prepaid' || kind === 'address') && pending.next) {
      const { date, slot } = pending.next;
      Object.assign(t.patch, { state: date && slot ? 'awaiting_confirm' : 'awaiting_reply', pending: { kind: 'reattempt', date, slot, ...(pending.note ? { note: pending.note } : {}) } satisfies Pending });
      if (date && slot) this.say(t, 'confirm_reattempt', { date: dateLabel(t.lang, date), slot: slotLabel(t.lang, slot) });
      else if (date) this.say(t, 'ask_slot', { date: dateLabel(t.lang, date) });
      else this.say(t, 'ask_day', { slot: slotLabel(t.lang, slot!) });
    }
  }

  private sayDone(t: Turn, kind: NonNullable<Pending['kind']>, pending: Pending, paymentLink: string | null) {
    if (kind === 'reattempt') return this.say(t, 'reattempt_done', { date: dateLabel(t.lang, pending.date!), slot: slotLabel(t.lang, pending.slot!) });
    if (kind === 'address') {
      this.say(t, 'address_done');
      if (pending.next || pending.pay) return;
      // the address was not why the parcel failed, so the visit itself is still open: ask for the day and time
      this.say(t, t.conv.reason_code === 'ADDRESS_ISSUE' ? 'also_when' : 'ask_day_slot');
      return;
    }
    if (kind === 'prepaid' && t.conv.source === 'simulation') return this.say(t, 'simulated_prepaid');
    if (kind === 'prepaid') return this.say(t, 'prepaid_done', { link: paymentLink ?? this.baseVars(t.conv).ops });
    return this.say(t, 'rto_done');
  }

  // ------------------------------------------------------------------ background: reminders, recovered writes

  /** Demo only: let the waiting time pass at once, so the reminder and the call can be seen without 45 minutes of silence. */
  async skipWait(id: string): Promise<void> {
    const c = await this.store.getConversation(id);
    if (!c) throw new NotFoundError('conversation not found');
    if (c.source !== 'demo' && c.source !== 'simulation') throw new PolicyError('Only demo chats can skip the wait.');
    if (c.state === 'resolved') {
      await this.askBeforeVisit(id, true);
      return;
    }
    if (!WAITING.includes(c.state) || c.mode === 'human' || c.reminder_count > 1) return;
    const wait = c.reminder_count === 0 ? this.config.reminderAfterMs : this.config.handoffAfterMs;
    await this.store.updateConversation(id, { last_agent_at: new Date(this.now().getTime() - wait - 1000).toISOString(), last_customer_at: null });
    await this.event(c, 'DEMO_WAIT_SKIPPED', null, 'customer');
    await this.sweepReminders(id);
  }

  async sweepReminders(only?: string): Promise<{ reminded: number; called: number; handedOff: number }> {
    let reminded = 0;
    let called = 0;
    let handedOff = 0;
    const nowMs = this.now().getTime();
    for (const candidate of await this.store.conversationsInStates(WAITING)) {
      if (only && candidate.id !== only) continue;
      if (candidate.mode === 'human' || !candidate.last_agent_at) continue;
      await this.withLock(candidate.id, async () => {
        const c = await this.store.getConversation(candidate.id);
        if (!c || !WAITING.includes(c.state) || c.mode === 'human' || !c.last_agent_at) return;
        if ((await this.control.modeFor(c)) === 'paused') return;
        if (c.last_customer_at && c.last_customer_at > c.last_agent_at) return; // waiting on us, not on them
        const idle = nowMs - new Date(c.last_agent_at).getTime();
        if (c.reminder_count === 0 && idle >= this.config.reminderAfterMs) {
          const text = render(c.language, 'reminder', this.baseVars(c), this.brands.get(c.brand).tone);
          await this.store.addMessage(c.id, 'agent', text);
          await this.store.updateConversation(c.id, { reminder_count: 1, last_agent_at: this.iso() });
          await this.event(c, 'REMINDER_SENT', null, 'agent');
          reminded++;
        } else if (c.reminder_count === 1 && idle >= this.config.handoffAfterMs && this.voice && !c.first_reply_at && (c.source !== 'simulation' || this.voice.kind === 'web')) {
          // bonus: still silent after the reminder, so one voice call before handing to the desk
          const placed = await this.voice.call(c, c.language).catch(() => false);
          if (placed) {
            await this.store.updateConversation(c.id, { reminder_count: 2, last_agent_at: this.iso() });
            await this.event(c, 'VOICE_CALL_PLACED', { trigger: 'no_reply' }, 'agent');
            called++;
            return;
          }
          await this.handOffSilent(c);
          handedOff++;
        } else if (c.reminder_count >= 1 && idle >= this.config.handoffAfterMs) {
          await this.handOffSilent(c);
          handedOff++;
        }
      });
    }
    return { reminded, called, handedOff };
  }

  /** On the day of a booked visit, ask once if someone will be home and the cash is ready. Silence changes nothing. */
  async sweepDayChecks(): Promise<{ asked: number }> {
    let asked = 0;
    let tried = 0;
    for (const c of await this.store.conversationsInStates(['resolved'])) {
      const visit = (c.outcome_detail ?? {}) as Visit;
      if (c.source !== 'poller' && c.source !== 'webhook') continue; // test chats use the button instead
      if (c.outcome !== 'reattempt' || visit.check || !visit.date || !visit.slot || !dayCheckDue(visit.date, visit.slot, this.now())) continue;
      if (++tried > DAY_CHECKS_PER_TICK) break;
      if (await this.askBeforeVisit(c.id).catch(() => false)) asked++;
    }
    return { asked };
  }

  private askBeforeVisit(id: string, demo = false): Promise<boolean> {
    return this.withLock(id, async () => {
      const c = await this.store.getConversation(id);
      const visit = (c?.outcome_detail ?? {}) as Visit;
      if (!c || c.state !== 'resolved' || c.outcome !== 'reattempt' || visit.check || !visit.date || !visit.slot) return false;
      if (c.mode === 'human' || (c.needs_ops && c.ops_reason !== 'courier_disputed')) return false; // a person already has it
      if ((await this.control.modeFor(c)) === 'paused') return false;
      const justBooked = c.resolved_at && this.now().getTime() - new Date(c.resolved_at).getTime() < 3 * 3_600_000;
      if (justBooked && !demo) return false; // they said yes to this visit a moment ago
      // the parcel may have been delivered, returned or moved since: ask only about a visit the TMS still has
      const s = await this.shipmentFor(c).getShipment(c.awb);
      if (s.next_attempt?.date !== visit.date || s.next_attempt?.slot !== visit.slot || s.rto) return false;
      const vars = this.baseVars(c);
      const cash = s.payment_mode === 'COD' && vars.amount;
      if (demo) await this.event(c, 'DEMO_WAIT_SKIPPED', null, 'customer');
      await this.store.addMessage(id, 'agent', render(c.language, cash ? 'day_check_cod' : 'day_check', { ...vars, date: dateLabel(c.language, visit.date), slot: slotLabel(c.language, visit.slot) }, this.brands.get(c.brand).tone));
      await this.store.updateConversation(id, { outcome_detail: { ...c.outcome_detail, check: 'asked' }, last_agent_at: this.iso() });
      await this.event(c, 'DAY_CHECK_SENT', { cash: !!cash }, 'agent');
      return true;
    });
  }

  /** Test chats people walked away from leave the desk's queue. Nothing is deleted, and writing in the chat still works. */
  async endOldTests(hours = 12): Promise<number> {
    const old = await this.store.staleTests(new Date(this.now().getTime() - hours * 3_600_000).toISOString());
    for (const c of old)
      await this.withLock(c.id, async () => {
        await this.store.updateConversation(c.id, { needs_ops: 0 });
        await this.event(c, 'TEST_CHAT_ENDED', { reason: c.ops_reason, hours }, 'system');
      });
    return old.length;
  }

  private async handOffSilent(c: Conversation) {
    const outcome: Outcome = c.first_reply_at ? 'handed_off' : 'no_reply';
    await this.store.updateConversation(c.id, { state: 'handed_off', outcome, needs_ops: 1, ops_reason: c.first_reply_at ? 'stalled' : 'no_reply' });
    await this.event(c, 'HANDED_OFF', { reason: c.first_reply_at ? 'stalled' : 'no_reply' }, 'agent');
    if (!c.needs_ops) this.alert?.(c, c.first_reply_at ? 'stopped_replying' : 'never_replied');
  }

  /** A write that was unconfirmed has now landed (background retry): finish the conversation. */
  onWriteRecovered(row: WriteRow): Promise<void> {
    if (!row.conversation_id) return Promise.resolve();
    return this.withLock(row.conversation_id, async () => {
      const c = await this.store.getConversation(row.conversation_id!);
      if (!c || c.state !== 'resolving') return;
      const pending = (c.pending ?? {}) as Pending;
      const turn: Turn = { conv: c, lang: c.language, tone: this.brands.get(c.brand).tone, out: [], patch: {} };
      await this.resolve(turn, pending, ((row.response as { payment_link?: string } | null)?.payment_link) ?? null);
      await this.flush(turn);
    });
  }

  /** A delayed write can no longer succeed: the slot passed while the TMS was down, or the TMS refused it. */
  onWriteFailed(row: WriteRow): Promise<void> {
    if (!row.conversation_id) return Promise.resolve();
    return this.withLock(row.conversation_id, async () => {
      const c = await this.store.getConversation(row.conversation_id!);
      if (!c || c.state !== 'resolving') return;
      const turn: Turn = { conv: { ...c, pending: null }, lang: c.language, tone: this.brands.get(c.brand).tone, out: [], patch: {} };
      if (row.error_code === 'SLOT_PASSED') await this.propose(turn, { slot: (row.payload as { slot?: Slot }).slot } as Parsed);
      else await this.handoff(turn, 'write_failed', 'write_failed');
      await this.flush(turn);
    });
  }

  // ------------------------------------------------------------------ ops desk (human in the loop)

  takeover(id: string, user: string): Promise<Conversation> {
    return this.withLock(id, async () => {
      const c = await this.store.getConversation(id);
      if (!c) throw new NotFoundError('conversation not found');
      if (c.state === 'opted_out') throw new PolicyError('Customer opted out. Messaging is blocked.');
      await this.store.addMessage(id, 'system', render(c.language, 'ops_joined'));
      await this.event(c, 'HUMAN_TAKEOVER', { user }, 'ops');
      return this.store.updateConversation(id, { mode: 'human', assigned_to: user });
    });
  }

  release(id: string, user: string): Promise<Conversation> {
    return this.withLock(id, async () => {
      const c = await this.store.getConversation(id);
      if (!c) throw new NotFoundError('conversation not found');
      await this.event(c, 'HUMAN_RELEASED', { user }, 'ops');
      return this.store.updateConversation(id, { mode: 'bot', assigned_to: null });
    });
  }

  /** Approval mode: a person lets the customer's confirmed choice through, or sends it back. */
  decide(id: string, approve: boolean, user: string): Promise<Conversation> {
    return this.withLock(id, async () => {
      const c = await this.store.getConversation(id);
      if (!c) throw new NotFoundError('conversation not found');
      const { approval, ...pending } = (c.pending ?? {}) as Pending;
      if (!approval || c.state !== 'handed_off') throw new PolicyError('Nothing is waiting for approval here any more.');
      if (approve && approval.stale) throw new PolicyError('The customer wrote again after saying yes. Read the chat, then record the outcome yourself or decline.');
      if (approve && pending.kind === 'reattempt' && slotHasPassed({ date: pending.date, slot: pending.slot }, this.now())) throw new PolicyError('That slot has already passed. Decline it so the customer can choose another.');
      const back = { needs_ops: approval.hadReason ? 1 : 0, ops_reason: approval.hadReason ?? null, pending: approve ? pending : null };
      const t: Turn = { conv: { ...c, ...back, state: 'awaiting_confirm' }, lang: c.language, tone: this.brands.get(c.brand).tone, out: [], patch: { ...back, state: 'awaiting_reply' } };
      await this.event(c, approve ? 'APPROVED' : 'APPROVAL_DECLINED', { kind: pending.kind, user }, 'ops');
      if (approve) await this.write(t, pending, 'ops');
      else this.say(t, 'approval_declined');
      await this.flush(t);
      return (await this.store.getConversation(id))!;
    });
  }

  /** Remove a finished case's personal details for good. */
  erase(id: string, user: string): Promise<void> {
    return this.withLock(id, async () => {
      const c = await this.store.getConversation(id);
      if (!c) throw new NotFoundError('conversation not found');
      if (!['resolved', 'closed', 'opted_out', 'handed_off'].includes(c.state) || (c.pending as Pending | null)?.approval) throw new PolicyError('This case is still open. Finish it before erasing the details.');
      if ((await this.store.writesForNdr(c.awb, c.ndr_id)).some((w) => w.status === 'pending' || w.status === 'unconfirmed')) throw new PolicyError('A TMS update is still being confirmed. Try again once it has finished.');
      await this.store.erasePersonal(c);
      await this.event(c, 'PERSONAL_DETAILS_ERASED', { user }, 'ops');
    });
  }

  opsSend(id: string, text: string, user: string): Promise<void> {
    return this.withLock(id, async () => {
      const c = await this.store.getConversation(id);
      if (!c) throw new NotFoundError('conversation not found');
      if (c.state === 'opted_out') throw new PolicyError('Customer opted out (STOP). Messaging is blocked.');
      const violation = promiseViolation(text);
      if (violation) {
        await this.event(c, 'SAFETY_BLOCKED_OPS_MESSAGE', { violation, user }, 'ops');
        throw new PolicyError(`Blocked by policy: messages cannot promise ${violation}.`);
      }
      await this.store.addMessage(id, 'ops', text.slice(0, 2000));
      await this.store.updateConversation(id, { last_agent_at: this.iso() });
      await this.event(c, 'OPS_MESSAGE', { user }, 'ops');
    });
  }

  /** Ops performs an outcome directly (same idempotent writer as the bot). Admins may supersede a booking. */
  opsAction(
    id: string,
    body: { action: 'reattempt'; payload: { date: string; slot: Slot } } | { action: 'address'; payload: { line1: string; landmark?: string; pincode: string } } | { action: 'payment_mode'; payload: { mode: 'prepaid' } } | { action: 'rto'; payload: { reason: string } },
    user: string,
    opts: { supersede?: boolean } = {},
  ) {
    return this.withLock(id, async () => {
      const c = await this.store.getConversation(id);
      if (!c) throw new NotFoundError('conversation not found');
      if (c.state === 'opted_out') throw new PolicyError('Customer opted out. Actions are blocked.');
      const bookingNote = body.action === 'reattempt' ? await this.bookingNote(c, body.payload, `Scheduled by ops (${user})`) : undefined;
      const payload =
        body.action === 'address' ? { ...body.payload, city: cityFor(body.payload.pincode, c.city) } : body.action === 'reattempt' ? { ...body.payload, note: bookingNote } : body.payload;
      const r = await this.writer.execute(
        this.shipmentFor(c),
        { conversationId: c.id, awb: c.awb, ndrId: c.ndr_id, actor: 'ops' },
        body.action,
        payload as never,
        { supersede: opts.supersede },
      );
      if (r.ok) {
        const kind = (Object.keys(ACTION_FOR) as NonNullable<Pending['kind']>[]).find((k) => ACTION_FOR[k] === body.action)!;
        const pending: Pending =
          body.action === 'reattempt'
            ? { kind, date: body.payload.date, slot: body.payload.slot, bookingNote }
            : body.action === 'address'
              ? { kind, line1: body.payload.line1, landmark: body.payload.landmark, pincode: body.payload.pincode }
              : { kind };
        const turn: Turn = { conv: c, lang: c.language, tone: this.brands.get(c.brand).tone, out: [], patch: {} };
        await this.resolve(turn, pending, (r.shipment?.payment_link as string | null | undefined) ?? null);
        for (const m of turn.out) await this.store.addMessage(c.id, 'ops', m);
        turn.out = [];
        await this.flush(turn);
      }
      return r;
    });
  }
}

/** Trained-model intent -> the same flags the rules produce. Dates and addresses still come from the rules. */
function fromModelIntent(intent: string): Partial<Parsed> | 'ask_address' | null {
  switch (intent) {
    case 'reschedule':
      return { wantsDelivery: true };
    case 'postpone':
      return { postpone: true };
    case 'unsure':
      return { unsure: true };
    case 'address':
      return 'ask_address';
    case 'prepaid':
      return { wantsPrepaid: true };
    case 'refuse':
      return { refuse: true };
    case 'discount':
      return { discountAsk: true };
    case 'abuse':
      return { abusive: true };
    case 'opt_out':
      return { optOut: true };
    case 'off_topic':
      return { offTopic: true };
    case 'question':
      return { isQuestion: true };
    case 'confirm_yes':
      return { yes: true };
    case 'confirm_no':
      return { no: true };
    case 'wrong_number':
      return { wrongNumber: true };
    case 'callback':
      return { callMe: true };
    case 'status':
      return { statusAsk: true };
    default:
      return null;
  }
}

function fromLlm(i: LlmIntent): Parsed | 'ask_address' | null {
  const p: Parsed = {
    optOut: false,
    abusive: false,
    discountAsk: false,
    refuse: false,
    wantsPrepaid: false,
    wantsDelivery: false,
    offTopic: false,
    yes: false,
    no: false,
  };
  switch (i.intent) {
    case 'reschedule':
      if (i.day_offset !== null && i.day_offset !== undefined) p.dayOffset = i.day_offset;
      if (i.slot) p.slot = i.slot;
      if (p.dayOffset === undefined && !p.slot) p.wantsDelivery = true;
      return p;
    case 'address':
      return 'ask_address';
    case 'prepaid':
      return { ...p, wantsPrepaid: true };
    case 'refuse':
      return { ...p, refuse: true };
    case 'discount':
      return { ...p, discountAsk: true };
    case 'abuse':
      return { ...p, abusive: true };
    case 'opt_out':
      return { ...p, optOut: true };
    case 'off_topic':
      return { ...p, offTopic: true };
    case 'confirm_yes':
      return { ...p, yes: true };
    case 'confirm_no':
      return { ...p, no: true };
    case 'want_delivery':
      return { ...p, wantsDelivery: true };
    default:
      return null; // question / unknown: abstain
  }
}
