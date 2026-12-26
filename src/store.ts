// Persistence on libSQL: Turso in production, a local file in dev, ':memory:' in tests (same code path).
// Tables: conversations, messages, events (the per-shipment timeline), writes (the idempotent TMS write ledger),
// opt_outs, kv.
// Silent failure: pointing production at a local file. Render's disk is wiped on deploy, and with it every
// conversation and the write ledger that prevents double reschedules. config.ts refuses to start that way in production.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createClient, type Client, type InArgs } from '@libsql/client';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Lang } from './agent/lang.ts';
import type { Outcome, WriteAction } from './schemas.ts';

export type ConvState =
  | 'queued'
  | 'awaiting_reply'
  | 'awaiting_confirm'
  | 'resolving'
  | 'resolved'
  | 'closed'
  | 'opted_out'
  | 'handed_off';
export type ConvSource = 'eval' | 'poller' | 'webhook' | 'demo' | 'simulation';
export type Sender = 'agent' | 'customer' | 'ops' | 'system';

export type Conversation = {
  id: string;
  tenant_key: string;
  tenant_id: string;
  source: ConvSource;
  awb: string;
  ndr_id: string;
  brand: string;
  reason_code: string;
  customer_name: string;
  phone_masked: string;
  phone_hash: string;
  city: string;
  ndr: Record<string, unknown>;
  language: Lang;
  state: ConvState;
  mode: 'bot' | 'human';
  pending: Record<string, unknown> | null;
  outcome: Outcome | null;
  outcome_detail: Record<string, unknown> | null;
  reminder_count: number;
  needs_ops: number;
  ops_reason: string | null;
  assigned_to: string | null;
  llm_calls: number;
  llm_cost_inr: number;
  created_at: string;
  contacted_at: string | null;
  first_reply_at: string | null;
  resolved_at: string | null;
  last_agent_at: string | null;
  last_customer_at: string | null;
  updated_at: string;
};

export type Message = { id: number; conversation_id: string; sender: Sender; text: string; created_at: string };
export type EventRow = {
  id: number;
  conversation_id: string | null;
  awb: string;
  type: string;
  actor: string;
  detail: Record<string, unknown> | null;
  trace_id: string | null;
  created_at: string;
};
export type WriteStatus = 'pending' | 'succeeded' | 'rejected' | 'unconfirmed';
export type WriteRow = {
  key: string;
  conversation_id: string | null;
  awb: string;
  ndr_id: string;
  action: WriteAction;
  payload: Record<string, unknown>;
  status: WriteStatus;
  attempts: number;
  error_code: string | null;
  error_message: string | null;
  response: Record<string, unknown> | null;
  verified_by: string | null;
  created_at: string;
  updated_at: string;
};

const JSON_COLUMNS = new Set(['ndr', 'pending', 'outcome_detail', 'detail', 'payload', 'response']);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, tenant_id TEXT NOT NULL, source TEXT NOT NULL,
  awb TEXT NOT NULL, ndr_id TEXT NOT NULL, brand TEXT NOT NULL, reason_code TEXT NOT NULL,
  customer_name TEXT NOT NULL, phone_masked TEXT NOT NULL, phone_hash TEXT NOT NULL, city TEXT NOT NULL,
  ndr TEXT NOT NULL, language TEXT NOT NULL, state TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'bot',
  pending TEXT, outcome TEXT, outcome_detail TEXT, reminder_count INTEGER NOT NULL DEFAULT 0,
  needs_ops INTEGER NOT NULL DEFAULT 0, ops_reason TEXT, assigned_to TEXT,
  llm_calls INTEGER NOT NULL DEFAULT 0, llm_cost_inr REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, contacted_at TEXT, first_reply_at TEXT, resolved_at TEXT,
  last_agent_at TEXT, last_customer_at TEXT, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS conv_tenant_ndr ON conversations(tenant_id, ndr_id);
CREATE INDEX IF NOT EXISTS conv_state ON conversations(state);
CREATE INDEX IF NOT EXISTS conv_updated ON conversations(updated_at);
CREATE INDEX IF NOT EXISTS conv_needs ON conversations(needs_ops, updated_at);
CREATE INDEX IF NOT EXISTS conv_tenant_key ON conversations(tenant_key);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL, sender TEXT NOT NULL,
  text TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS msg_conv ON messages(conversation_id, id);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT, awb TEXT NOT NULL, type TEXT NOT NULL,
  actor TEXT NOT NULL, detail TEXT, trace_id TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ev_awb ON events(awb, id);
CREATE INDEX IF NOT EXISTS ev_conv ON events(conversation_id, id);
CREATE INDEX IF NOT EXISTS ev_type ON events(type, conversation_id);
CREATE TABLE IF NOT EXISTS writes (
  key TEXT PRIMARY KEY, conversation_id TEXT, awb TEXT NOT NULL, ndr_id TEXT NOT NULL, action TEXT NOT NULL,
  payload TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  error_code TEXT, error_message TEXT, response TEXT, verified_by TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS writes_ndr ON writes(awb, ndr_id);
CREATE INDEX IF NOT EXISTS writes_status ON writes(status);
CREATE TABLE IF NOT EXISTS opt_outs (scope_key TEXT PRIMARY KEY, awb TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`;

/** Encrypts courier-system keys before they reach the database (AES-256-GCM, key derived from SESSION_SECRET). */
class Vault {
  private readonly key: Buffer | null;
  constructor(secret: string | undefined) {
    this.key = secret ? createHash('sha256').update(`ndr-tenant-key:${secret}`).digest() : null;
  }
  get enabled(): boolean {
    return !!this.key;
  }
  seal(plain: string): string {
    if (!this.key || plain.startsWith('enc1:')) return plain;
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return `enc1:${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url')}`;
  }
  open(stored: string): string {
    if (!stored.startsWith('enc1:')) return stored;
    if (!this.key) throw new Error('tenant key is encrypted but SESSION_SECRET is not set');
    const raw = Buffer.from(stored.slice(5), 'base64url');
    try {
      const d = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12));
      d.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
    } catch {
      return ''; // sealed with an older SESSION_SECRET: the case stays readable, but its TMS writes are refused
    }
  }
}

type Row = Record<string, unknown>;
type Param = string | number | null;

function fromRow<T>(row: Row | undefined): T | undefined {
  if (!row) return undefined;
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) out[k] = JSON_COLUMNS.has(k) && typeof v === 'string' ? JSON.parse(v) : v;
  return out as T;
}

function toParams(obj: Row): Record<string, Param> {
  const out: Record<string, Param> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) out[k] = null;
    else if (JSON_COLUMNS.has(k)) out[k] = JSON.stringify(v);
    else if (typeof v === 'boolean') out[k] = v ? 1 : 0;
    else out[k] = v as string | number;
  }
  return out;
}

export type ConversationFilter = {
  state?: string;
  reason?: string;
  brand?: string;
  language?: string;
  source?: string;
  sources?: string[];
  /** contacted (or created) at or after this time */
  since?: string;
  needsOps?: boolean;
  /** longest-waiting cases that need a person first, then the newest */
  urgentFirst?: boolean;
  q?: string;
  limit?: number;
};

export class Store {
  readonly client: Client;
  private readonly now: () => Date;
  private readonly vault: Vault;

  private constructor(client: Client, now: () => Date, vault: Vault) {
    this.client = client;
    this.now = now;
    this.vault = vault;
  }

  /** url: 'libsql://...' (Turso), 'file:./data/ndr.db', or ':memory:' */
  static async open(url: string, opts: { authToken?: string; now?: () => Date; secret?: string } = {}): Promise<Store> {
    if (url.startsWith('file:')) mkdirSync(dirname(url.slice(5)), { recursive: true });
    const client = createClient({ url, authToken: opts.authToken });
    await client.executeMultiple(SCHEMA);
    const store = new Store(client, opts.now ?? (() => new Date()), new Vault(opts.secret));
    await store.sealOldKeys();
    return store;
  }

  /** Rows written before keys were encrypted: seal them once at startup. */
  private async sealOldKeys(): Promise<void> {
    if (!this.vault.enabled) return;
    for (const r of await this.rows(`SELECT DISTINCT tenant_key FROM conversations WHERE tenant_key < 'enc1:' OR tenant_key >= 'enc1;'`)) {
      await this.client.execute({ sql: 'UPDATE conversations SET tenant_key = ? WHERE tenant_key = ?', args: [this.vault.seal(String(r.tenant_key)), String(r.tenant_key)] });
    }
  }

  private opened<T>(row: T): T {
    const r = row as { tenant_key?: string };
    if (r?.tenant_key) r.tenant_key = this.vault.open(r.tenant_key);
    return row;
  }

  private ts(): string {
    return this.now().toISOString();
  }

  private async rows(sql: string, args: InArgs = []): Promise<Row[]> {
    const r = await this.client.execute({ sql, args });
    return r.rows.map((row) => Object.fromEntries(r.columns.map((c) => [c, row[c]])));
  }

  private async one<T>(sql: string, args: InArgs = []): Promise<T | undefined> {
    return fromRow<T>((await this.rows(sql, args))[0]);
  }

  private async many<T>(sql: string, args: InArgs = []): Promise<T[]> {
    return (await this.rows(sql, args)).map((r) => fromRow<T>(r)!);
  }

  // ------------------------------------------------------------ conversations

  async createConversation(c: Omit<Conversation, 'created_at' | 'updated_at'>): Promise<Conversation> {
    const row = { ...c, tenant_key: this.vault.seal(c.tenant_key), created_at: this.ts(), updated_at: this.ts() };
    const cols = Object.keys(row);
    // RETURNING saves a second trip to the database on every write
    return this.opened((await this.one<Conversation>(`INSERT INTO conversations (${cols.join(',')}) VALUES (${cols.map((k) => `:${k}`).join(',')}) RETURNING *`, toParams(row)))!);
  }

  getConversation(id: string): Promise<Conversation | undefined> {
    return this.one<Conversation>('SELECT * FROM conversations WHERE id = ?', [id]).then((c) => this.opened(c));
  }

  async updateConversation(id: string, patch: Partial<Conversation>): Promise<Conversation> {
    const row = { ...patch, ...(patch.tenant_key ? { tenant_key: this.vault.seal(patch.tenant_key) } : {}), updated_at: this.ts() };
    const sets = Object.keys(row).map((k) => `${k} = :${k}`);
    return this.opened((await this.one<Conversation>(`UPDATE conversations SET ${sets.join(', ')} WHERE id = :id RETURNING *`, toParams({ ...row, id })))!);
  }

  listConversations(f: ConversationFilter = {}): Promise<Conversation[]> {
    const where: string[] = [];
    const args: Record<string, Param> = {};
    const eq = (col: string, key: string, v: string | undefined) => {
      if (v) {
        where.push(`${col} = :${key}`);
        args[key] = v;
      }
    };
    eq('state', 'state', f.state);
    eq('reason_code', 'reason', f.reason);
    eq('brand', 'brand', f.brand);
    eq('language', 'language', f.language);
    eq('source', 'source', f.source);
    if (f.sources?.length) where.push(`source IN (${f.sources.map((s, i) => ((args[`s${i}`] = s), `:s${i}`)).join(',')})`);
    if (f.since) {
      where.push('COALESCE(contacted_at, created_at) >= :since');
      args.since = f.since;
    }
    if (f.needsOps) where.push('needs_ops = 1');
    if (f.q) {
      where.push('(awb LIKE :q OR customer_name LIKE :q)');
      args.q = `%${f.q}%`;
    }
    const limit = Math.min(Math.max(f.limit ?? 200, 1), 1000);
    return this.many<Conversation>(
      `SELECT * FROM conversations ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${f.urgentFirst ? "needs_ops DESC, needs_ops = 1 AND COALESCE(ops_reason, '') IN ('no_reply', 'stalled'), CASE WHEN needs_ops = 1 THEN updated_at END ASC, " : ''}updated_at DESC LIMIT ${limit}`,
      args,
    );
  }

  findConversationByNdr(tenantId: string, ndrId: string): Promise<Conversation | undefined> {
    return this.one<Conversation>('SELECT * FROM conversations WHERE tenant_id = ? AND ndr_id = ? ORDER BY created_at DESC LIMIT 1', [tenantId, ndrId]).then((c) => this.opened(c));
  }

  /** Which of these NDRs do we already have? One query for a whole feed page. */
  async knownNdrs(tenantId: string, ndrIds: string[]): Promise<Set<string>> {
    if (!ndrIds.length) return new Set();
    const rows = await this.rows(`SELECT ndr_id FROM conversations WHERE tenant_id = ? AND ndr_id IN (${ndrIds.map(() => '?').join(',')})`, [tenantId, ...ndrIds]);
    return new Set(rows.map((r) => String(r.ndr_id)));
  }

  /** Ids of cases not contacted yet whose failed attempt is recent, newest first. The database filters, not this process. */
  async freshQueued(tenantId: string, since: Date, limit: number, skipBrands: string[] = []): Promise<string[]> {
    const rows = await this.rows(
      `SELECT id FROM conversations WHERE state = 'queued' AND tenant_id = ? AND julianday(json_extract(ndr, '$.attempted_at')) >= julianday(?)
       ${skipBrands.length ? `AND brand NOT IN (${skipBrands.map(() => '?').join(',')})` : ''} ORDER BY julianday(json_extract(ndr, '$.attempted_at')) DESC LIMIT ?`,
      [tenantId, since.toISOString(), ...skipBrands, limit],
    );
    return rows.map((r) => String(r.id));
  }

  conversationsInStates(states: ConvState[]): Promise<Conversation[]> {
    return this.many<Conversation>(`SELECT * FROM conversations WHERE state IN (${states.map(() => '?').join(',')})`, states).then((cs) => cs.map((c) => this.opened(c)));
  }

  /** Test chats still asking for a person long after the tester left. */
  staleTests(before: string): Promise<Conversation[]> {
    return this.many<Conversation>("SELECT * FROM conversations WHERE needs_ops = 1 AND mode = 'bot' AND source IN ('demo','eval','simulation') AND updated_at < ?", [before]).then((cs) => cs.map((c) => this.opened(c)));
  }

  /** Feed cases for this NDR where the customer has not written anything. */
  silentFeedCases(tenantId: string, ndrId: string): Promise<Conversation[]> {
    return this.many<Conversation>("SELECT * FROM conversations WHERE tenant_id = ? AND ndr_id = ? AND source IN ('poller','webhook') AND first_reply_at IS NULL AND mode = 'bot' AND state <> 'closed'", [tenantId, ndrId]).then((cs) => cs.map((c) => this.opened(c)));
  }

  allConversations(): Promise<Conversation[]> {
    // metrics only: no NDR payload, no keys
    return this.many<Conversation>(
      'SELECT id, source, awb, brand, reason_code, city, language, state, mode, outcome, needs_ops, ops_reason, llm_calls, llm_cost_inr, created_at, contacted_at, first_reply_at, resolved_at, updated_at FROM conversations',
    );
  }

  // ------------------------------------------------------------ messages

  async addMessage(conversationId: string, sender: Sender, text: string): Promise<Message> {
    const created_at = this.ts();
    const r = await this.client.execute({
      sql: 'INSERT INTO messages (conversation_id, sender, text, created_at) VALUES (?, ?, ?, ?)',
      args: [conversationId, sender, text, created_at],
    });
    return { id: Number(r.lastInsertRowid ?? 0), conversation_id: conversationId, sender, text, created_at };
  }

  listMessages(conversationId: string, afterId = 0): Promise<Message[]> {
    return this.many<Message>('SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id', [conversationId, afterId]);
  }

  // ------------------------------------------------------------ events (timeline)

  async addEvent(e: {
    conversation_id: string | null;
    awb: string;
    type: string;
    actor?: string;
    detail?: Record<string, unknown> | null;
    trace_id?: string | null;
  }): Promise<void> {
    await this.client.execute({
      sql: 'INSERT INTO events (conversation_id, awb, type, actor, detail, trace_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      args: [e.conversation_id, e.awb, e.type, e.actor ?? 'system', e.detail ? JSON.stringify(e.detail) : null, e.trace_id ?? null, this.ts()],
    });
  }

  listEvents(by: { awb?: string; conversationId?: string }): Promise<EventRow[]> {
    return by.awb
      ? this.many<EventRow>('SELECT * FROM events WHERE awb = ? ORDER BY id', [by.awb])
      : this.many<EventRow>('SELECT * FROM events WHERE conversation_id = ? ORDER BY id', [by.conversationId ?? '']);
  }

  getEvent(id: number): Promise<EventRow | undefined> {
    return this.one<EventRow>('SELECT * FROM events WHERE id = ?', [id]);
  }

  eventsOfType(type: string, limit = 5000): Promise<EventRow[]> {
    return this.many<EventRow>('SELECT * FROM events WHERE type = ? ORDER BY id DESC LIMIT ?', [type, limit]);
  }

  // ------------------------------------------------------------ writes (idempotency ledger)

  getWrite(key: string): Promise<WriteRow | undefined> {
    return this.one<WriteRow>('SELECT * FROM writes WHERE key = ?', [key]);
  }

  async saveWrite(w: Omit<WriteRow, 'created_at' | 'updated_at'>): Promise<WriteRow> {
    const row = { ...w, created_at: this.ts(), updated_at: this.ts() };
    const cols = Object.keys(row);
    const updatable = cols.filter((c) => c !== 'key' && c !== 'created_at');
    return (await this.one<WriteRow>(
      `INSERT INTO writes (${cols.join(',')}) VALUES (${cols.map((k) => `:${k}`).join(',')})
       ON CONFLICT(key) DO UPDATE SET ${updatable.map((c) => `${c} = excluded.${c}`).join(', ')} RETURNING *`,
      toParams(row),
    ))!;
  }

  writesForNdr(awb: string, ndrId: string): Promise<WriteRow[]> {
    return this.many<WriteRow>('SELECT * FROM writes WHERE awb = ? AND ndr_id = ? ORDER BY created_at, rowid', [awb, ndrId]);
  }

  writesByStatus(status: WriteStatus): Promise<WriteRow[]> {
    return this.many<WriteRow>('SELECT * FROM writes WHERE status = ? ORDER BY created_at', [status]);
  }

  async writeStats(source?: string): Promise<Record<string, number>> {
    const rows = await this.rows(
      `SELECT w.status, COUNT(*) AS n FROM writes w LEFT JOIN conversations c ON c.id = w.conversation_id
       WHERE ${source ? 'c.source = ?' : "COALESCE(c.source, '') <> 'simulation'"} GROUP BY w.status`,
      source ? [source] : [],
    );
    return Object.fromEntries(rows.map((r) => [String(r.status), Number(r.n)]));
  }

  /** Failed deliveries that ended up with more than one visit booked by us. The pilot promises this stays at zero. */
  async doubleBookings(source?: string): Promise<number> {
    const [r] = await this.rows(
      `SELECT COUNT(*) AS n FROM (SELECT w.awb FROM writes w LEFT JOIN conversations c ON c.id = w.conversation_id
       WHERE w.status = 'succeeded' AND w.action = 'reattempt' AND ${source ? 'c.source = ?' : "COALESCE(c.source, '') <> 'simulation'"} GROUP BY COALESCE(c.tenant_id, ''), w.awb, w.ndr_id HAVING COUNT(*) > 1)`,
      source ? [source] : [],
    );
    return Number(r?.n ?? 0);
  }

  async eventCounts(types: string[], source?: string): Promise<Record<string, number>> {
    const rows = await this.rows(
      `SELECT e.type, COUNT(*) AS n FROM events e LEFT JOIN conversations c ON c.id = e.conversation_id
       WHERE e.type IN (${types.map(() => '?').join(',')}) AND ${source ? 'c.source = ?' : "COALESCE(c.source, '') <> 'simulation'"} GROUP BY e.type`,
      source ? [...types, source] : types,
    );
    return Object.fromEntries(types.map((t) => [t, Number(rows.find((r) => r.type === t)?.n ?? 0)]));
  }

  // ------------------------------------------------------------ opt-outs, kv

  async addOptOut(scopeKey: string, awb: string): Promise<void> {
    await this.client.execute({ sql: 'INSERT OR IGNORE INTO opt_outs (scope_key, awb, created_at) VALUES (?, ?, ?)', args: [scopeKey, awb, this.ts()] });
  }

  async isOptedOut(scopeKey: string): Promise<boolean> {
    return (await this.rows('SELECT 1 AS x FROM opt_outs WHERE scope_key = ?', [scopeKey])).length > 0;
  }

  async getKv(k: string): Promise<string | undefined> {
    return (await this.one<{ v: string }>('SELECT v FROM kv WHERE k = ?', [k]))?.v;
  }

  kvStartingWith(prefix: string): Promise<{ k: string; v: string }[]> {
    return this.many<{ k: string; v: string }>('SELECT k, v FROM kv WHERE substr(k, 1, ?) = ?', [prefix.length, prefix]);
  }

  async brandCounts(): Promise<{ brand: string; cases: number; open: number }[]> {
    const rows = await this.rows(`SELECT brand, COUNT(*) AS n, SUM(state IN ('queued','awaiting_reply','awaiting_confirm','resolving')) AS open FROM conversations WHERE source <> 'eval' GROUP BY brand ORDER BY brand`);
    return rows.map((r) => ({ brand: String(r.brand), cases: Number(r.n), open: Number(r.open) }));
  }

  // ------------------------------------------------------------ erasing personal details

  /** Finished cases nobody has touched since the given time and that still hold personal details. */
  async erasable(before: Date, limit: number): Promise<string[]> {
    const rows = await this.rows(
      `SELECT c.id FROM conversations c WHERE c.state IN ('resolved','closed','opted_out','handed_off') AND c.needs_ops = 0 AND c.updated_at < ? AND c.customer_name <> 'Erased'
       AND NOT EXISTS (SELECT 1 FROM writes w WHERE w.conversation_id = c.id AND w.status IN ('pending','unconfirmed')) ORDER BY c.updated_at LIMIT ?`,
      [before.toISOString(), limit],
    );
    return rows.map((r) => String(r.id));
  }

  /**
   * Removes the name, address, chat text and phone fingerprint of one case, in one step.
   * Kept: the AWB, dates, reason, outcome and booking keys (disputes, results, no double booking) and any STOP request.
   */
  async erasePersonal(c: Conversation): Promise<void> {
    const ndr = c.ndr as Record<string, any>;
    const kept = { ...ndr, customer: { name: 'Erased', phone: '', preferred_language: ndr.customer?.preferred_language ?? null }, address: { line1: 'Erased', city: c.city, pincode: '' }, courier_remark: '' };
    const { line1: _l, landmark: _m, pincode: _p, note: _n, payment_link: _pay, ...detail } = (c.outcome_detail ?? {}) as Record<string, unknown>;
    // events and writes carry addresses, notes and copies of the shipment: only named, harmless fields stay
    const SAFE = "'action','code','via','outcome','reason','key','kind','intent','confidence','used','was','lang','user','reading','attempt_no','source','language','channel','slot','date','mode'";
    const safeJson = (col: string) => `(SELECT json_group_object(key, value) FROM json_each(${col}) WHERE key IN (${SAFE}) AND type NOT IN ('object','array'))`;
    await this.client.batch(
      [
        { sql: `UPDATE messages SET text = '[erased]' WHERE conversation_id = ?`, args: [c.id] },
        { sql: `UPDATE events SET detail = ${safeJson('detail')} WHERE conversation_id = ? AND detail IS NOT NULL`, args: [c.id] },
        { sql: `UPDATE writes SET payload = ${safeJson('payload')}, response = NULL, error_message = NULL WHERE conversation_id = ?`, args: [c.id] },
        {
          sql: `UPDATE conversations SET customer_name = 'Erased', phone_masked = '', phone_hash = '', pending = NULL, ndr = ?, outcome_detail = ? WHERE id = ?`,
          args: [JSON.stringify(kept), c.outcome_detail ? JSON.stringify(detail) : null, c.id],
        },
      ],
      'write',
    );
  }

  async setKv(k: string, v: string): Promise<void> {
    await this.client.execute({ sql: 'INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', args: [k, v] });
  }
}
