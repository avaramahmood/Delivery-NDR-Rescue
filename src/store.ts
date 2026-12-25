// Persistence on libSQL: Turso in production, a local file in dev, ':memory:' in tests (same code path).
// Tables: conversations, messages, events (the per-shipment timeline), writes (the idempotent TMS write ledger),
// opt_outs, kv.
// Silent failure: pointing production at a local file. Render's disk is wiped on deploy, and with it every
// conversation and the write ledger that prevents double reschedules. config.ts refuses to start that way in production.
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
export type ConvSource = 'eval' | 'poller' | 'webhook' | 'demo';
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
  needsOps?: boolean;
  q?: string;
  limit?: number;
};

export class Store {
  readonly client: Client;
  private readonly now: () => Date;

  private constructor(client: Client, now: () => Date) {
    this.client = client;
    this.now = now;
  }

  /** url: 'libsql://...' (Turso), 'file:./data/ndr.db', or ':memory:' */
  static async open(url: string, opts: { authToken?: string; now?: () => Date } = {}): Promise<Store> {
    if (url.startsWith('file:')) mkdirSync(dirname(url.slice(5)), { recursive: true });
    const client = createClient({ url, authToken: opts.authToken });
    await client.executeMultiple(SCHEMA);
    return new Store(client, opts.now ?? (() => new Date()));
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
    const row = { ...c, created_at: this.ts(), updated_at: this.ts() };
    const cols = Object.keys(row);
    await this.client.execute({
      sql: `INSERT INTO conversations (${cols.join(',')}) VALUES (${cols.map((k) => `:${k}`).join(',')})`,
      args: toParams(row),
    });
    return (await this.getConversation(c.id))!;
  }

  getConversation(id: string): Promise<Conversation | undefined> {
    return this.one<Conversation>('SELECT * FROM conversations WHERE id = ?', [id]);
  }

  async updateConversation(id: string, patch: Partial<Conversation>): Promise<Conversation> {
    const row = { ...patch, updated_at: this.ts() };
    const sets = Object.keys(row).map((k) => `${k} = :${k}`);
    await this.client.execute({ sql: `UPDATE conversations SET ${sets.join(', ')} WHERE id = :id`, args: toParams({ ...row, id }) });
    return (await this.getConversation(id))!;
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
    if (f.needsOps) where.push('needs_ops = 1');
    if (f.q) {
      where.push('(awb LIKE :q OR customer_name LIKE :q)');
      args.q = `%${f.q}%`;
    }
    const limit = Math.min(Math.max(f.limit ?? 200, 1), 1000);
    return this.many<Conversation>(
      `SELECT * FROM conversations ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC LIMIT ${limit}`,
      args,
    );
  }

  findConversationByNdr(tenantId: string, ndrId: string): Promise<Conversation | undefined> {
    return this.one<Conversation>('SELECT * FROM conversations WHERE tenant_id = ? AND ndr_id = ? ORDER BY created_at DESC LIMIT 1', [tenantId, ndrId]);
  }

  conversationsInStates(states: ConvState[]): Promise<Conversation[]> {
    return this.many<Conversation>(`SELECT * FROM conversations WHERE state IN (${states.map(() => '?').join(',')})`, states);
  }

  allConversations(): Promise<Conversation[]> {
    return this.many<Conversation>('SELECT * FROM conversations');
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

  // ------------------------------------------------------------ writes (idempotency ledger)

  getWrite(key: string): Promise<WriteRow | undefined> {
    return this.one<WriteRow>('SELECT * FROM writes WHERE key = ?', [key]);
  }

  async saveWrite(w: Omit<WriteRow, 'created_at' | 'updated_at'>): Promise<WriteRow> {
    const row = { ...w, created_at: this.ts(), updated_at: this.ts() };
    const cols = Object.keys(row);
    const updatable = cols.filter((c) => c !== 'key' && c !== 'created_at');
    await this.client.execute({
      sql: `INSERT INTO writes (${cols.join(',')}) VALUES (${cols.map((k) => `:${k}`).join(',')})
            ON CONFLICT(key) DO UPDATE SET ${updatable.map((c) => `${c} = excluded.${c}`).join(', ')}`,
      args: toParams(row),
    });
    return (await this.getWrite(w.key))!;
  }

  writesForNdr(awb: string, ndrId: string): Promise<WriteRow[]> {
    return this.many<WriteRow>('SELECT * FROM writes WHERE awb = ? AND ndr_id = ? ORDER BY created_at, rowid', [awb, ndrId]);
  }

  writesByStatus(status: WriteStatus): Promise<WriteRow[]> {
    return this.many<WriteRow>('SELECT * FROM writes WHERE status = ? ORDER BY created_at', [status]);
  }

  async writeStats(): Promise<Record<string, number>> {
    const rows = await this.rows('SELECT status, COUNT(*) AS n FROM writes GROUP BY status');
    return Object.fromEntries(rows.map((r) => [String(r.status), Number(r.n)]));
  }

  async eventCounts(types: string[]): Promise<Record<string, number>> {
    const rows = await this.rows(`SELECT type, COUNT(*) AS n FROM events WHERE type IN (${types.map(() => '?').join(',')}) GROUP BY type`, types);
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

  async setKv(k: string, v: string): Promise<void> {
    await this.client.execute({ sql: 'INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', args: [k, v] });
  }
}
