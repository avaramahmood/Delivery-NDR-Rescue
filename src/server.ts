// HTTP surface:
//   /api/eval/*   automated-test hooks (env-gated, exact contract from the brief)
//   /api/chat/*   the WhatsApp-style customer channel (capability URL: the conversation id)
//   /api/read      "try the model" box: what our reader makes of one message, nothing stored
//   /api/ops/*    ops console API (RBAC: viewer < agent < admin)
//   /api/cron/tick  background work for the free-tier host (reminders, write retries, NDR poll)
//   /api/tms/webhook  ndr.created events (re-verified against the TMS, never trusted)
import express, { type NextFunction, type Request, type Response } from 'express';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import type { Config } from './config.ts';
import type { Store, Conversation } from './store.ts';
import type { WriteExecutor } from './tms/writer.ts';
import { TmsError, type TmsApi } from './tms/client.ts';
import { sampleNdr } from './tms/simulation.ts';
import { Agent, NotFoundError, PolicyError, type VoiceDialer } from './agent/engine.ts';
import type { WebDialer } from './voice/web.ts';
import { menuText, keysFor, confirmPrompt, goodbyeText, menuTwiml, replyTwiml, hangupTwiml, digitsToText, checkVoiceToken, voiceToken, twilioSignature } from './voice/twilio.ts';
import type { Poller } from './poller.ts';
import { EvalStartBody, MessageBody, OpsActionBody, SandboxNdrBody, ROLES, type Role } from './schemas.ts';
import { issueToken, verifyToken, checkPassword, hasRole, type Session } from './auth.ts';
import { computeMetrics, mainSources } from './metrics.ts';
import { Observability, log } from './obs.ts';
import { BrandRegistry } from './brands.ts';
import { maskPii } from './safety/pii.ts';
import { tellStory } from './story.ts';
import { weeklyReview, trainingRows, weekOf } from './review.ts';
import { BRAND_MODES } from './control.ts';
import { suggestedReplies } from './agent/suggest.ts';
import { z } from 'zod';

export type AppDeps = {
  config: Config;
  store: Store;
  agent: Agent;
  writer: WriteExecutor;
  tmsFor: (tenantKey: string) => TmsApi;
  poller?: Poller | null;
  opsTms?: TmsApi | null;
  now?: () => Date;
  obs?: Observability;
  brands?: BrandRegistry;
  llmProviders?: string[];
  voice?: VoiceDialer | null;
  /** rings inside the open chat page; null when a phone account is configured */
  webDialer?: WebDialer | null;
  /** Twilio auth token, to verify X-Twilio-Signature on voice webhooks */
  voiceAuthToken?: string;
  modelInfo?: Record<string, unknown> | null;
  readerInfo?: { labels: number; validation: number | null } | null;
  /** our trained model, for the public "try the model" box */
  reader?: { read(text: string): Promise<{ ranked: Array<[string, number]> }> } | null;
};

type Req = Request & { traceId?: string; session?: Session | null };

const asyncH =
  (fn: (req: Req, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req as Req, res).catch(next);
  };

const same = (a: string | undefined, b: string): boolean => {
  const [x, y] = [Buffer.from(a ?? ''), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Never expose the TMS key or the phone hash outside the server. */
function publicConversation(c: Conversation) {
  const { tenant_key: _k, phone_hash: _h, ...rest } = c;
  return rest;
}

export function createApp(d: AppDeps) {
  const app = express();
  const obs = d.obs ?? new Observability();
  const startedAt = Date.now();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.set({
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer', // a chat link is the customer's key to the chat: never leak it to other sites
      'strict-transport-security': 'max-age=31536000',
      ...(req.path.startsWith('/api/') ? { 'cache-control': 'no-store' } : {}),
    });
    next();
  });
  app.use(express.json({ limit: '64kb' }));

  // ---------------------------------------------------------------- tracing + access log
  app.use((req: Request, res: Response, next: NextFunction) => {
    const r = req as Req;
    r.traceId = (req.header('x-request-id') ?? randomUUID()).slice(0, 36);
    res.setHeader('x-request-id', r.traceId);
    const t0 = Date.now();
    const writeHead = res.writeHead.bind(res) as (...a: unknown[]) => Response;
    res.writeHead = ((...a: unknown[]) => {
      res.setHeader('server-timing', `app;dur=${Date.now() - t0}`); // server time alone, without the network
      return writeHead(...a);
    }) as typeof res.writeHead;
    res.on('finish', () => {
      const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : req.path;
      obs.recordHttp({ method: req.method, route, status: res.statusCode, ms: Date.now() - t0 });
      if (req.path.startsWith('/api/')) log('info', 'http', { traceId: r.traceId, method: req.method, route, status: res.statusCode, ms: Date.now() - t0 });
    });
    next();
  });

  // ---------------------------------------------------------------- simple per-IP abuse limiter for public endpoints
  const hits = new Map<string, { n: number; reset: number }>();
  const over = (key: string, limit: number): boolean => {
    const now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    const h = hits.get(key);
    if (!h || h.reset < now) {
      hits.set(key, { n: 1, reset: now + 60_000 });
      return false;
    }
    return ++h.n > limit;
  };
  app.use(['/api/chat', '/api/eval', '/api/ops/login', '/api/demo', '/api/read'], (req: Request, res: Response, next: NextFunction) => {
    if (over(`${req.ip}:${req.baseUrl}`, req.baseUrl === '/api/ops/login' || req.baseUrl === '/api/demo' ? 20 : req.baseUrl === '/api/read' ? 40 : 600)) {
      res.status(429).json({ error: 'too many requests' });
      return;
    }
    next();
  });

  app.get('/healthz', async (_req, res) => {
    try {
      const t = Date.now();
      await d.store.client.execute('SELECT 1');
      res.json({ ok: true, db: 'up', dbMs: Date.now() - t, evalHooks: d.config.evalHooks, uptimeSec: Math.round((Date.now() - startedAt) / 1000) });
    } catch {
      res.status(503).json({ ok: false, db: 'down' });
    }
  });

  // ---------------------------------------------------------------- eval hooks (contract kept exactly)
  app.use('/api/eval', (_req: Request, res: Response, next: NextFunction) => {
    if (!d.config.evalHooks) {
      res.status(404).json({ error: 'eval hooks disabled' });
      return;
    }
    next();
  });

  app.post(
    '/api/eval/conversations',
    asyncH(async (req, res) => {
      const body = EvalStartBody.parse(req.body);
      const r = await d.agent.startByAwb(body.awb.trim(), body.tms_api_key.trim(), 'eval', req.traceId);
      res.json({ conversation_id: r.conversation.id, messages: r.messages.map((text) => ({ text })) });
    }),
  );

  app.post(
    '/api/eval/conversations/:id/messages',
    asyncH(async (req, res) => {
      const body = MessageBody.parse(req.body);
      const replies = await d.agent.handleCustomerMessage(String(req.params.id), body.text, req.traceId);
      res.json({ messages: replies.map((text) => ({ text })) });
    }),
  );

  // ---------------------------------------------------------------- customer chat channel
  app.get(
    '/api/chat/:id',
    asyncH(async (req, res) => {
      const c = await d.store.getConversation(String(req.params.id));
      if (!c) throw new NotFoundError('conversation not found');
      const after = Number(req.query.after ?? 0) || 0;
      const messages = await d.store.listMessages(c.id, after);
      d.webDialer?.seen(c.id);
      res.json({
        ...(d.webDialer?.ringing(c.id) ? { call: 'ringing' } : {}),
        conversation: {
          id: c.id, brand: c.brand, reason: c.reason_code, language: c.language, state: c.state, mode: c.mode,
          customer: c.customer_name.split(/\s+/)[0], item: (c.ndr as { items?: { name: string }[] }).items?.[0]?.name ?? null,
          ...(c.pending?.cashOnly ? { cashOnly: true } : {}),
          ...(c.state === 'resolved' && c.outcome === 'reattempt' && !c.needs_ops ? { visit: (c.outcome_detail as { check?: string } | null)?.check ?? 'booked' } : {}),
          ...(c.source === 'demo' || c.source === 'simulation' ? { demo: true, simulated: c.source === 'simulation', reminded: c.reminder_count, replied: !!c.first_reply_at } : {}),
        },
        messages: messages.map((m) => ({ id: m.id, sender: m.sender, text: m.text, at: m.created_at })),
      });
    }),
  );

  app.post(
    '/api/chat/:id/messages',
    asyncH(async (req, res) => {
      const body = MessageBody.extend({ spoken: z.boolean().optional() }).parse(req.body);
      const replies = await d.agent.handleCustomerMessage(String(req.params.id), body.text, req.traceId, body.spoken);
      res.json({ messages: replies.map((text) => ({ text })) });
    }),
  );

  // Demo chats: act out a customer who never replies (one reminder, then a call, then the desk)
  app.post(
    '/api/chat/:id/skip-wait',
    asyncH(async (req, res) => {
      d.webDialer?.seen(String(req.params.id));
      await d.agent.skipWait(String(req.params.id));
      res.json({ ok: true });
    }),
  );

  // The call inside the page: answer, press a key or speak, hang up. Same agent, same confirm-before-write rule.
  app.post(
    '/api/chat/:id/call',
    asyncH(async (req, res) => {
      const body = z.object({ action: z.enum(['answer', 'decline', 'end', 'input']), digits: z.string().regex(/^\d$/).optional(), speech: z.string().max(500).optional() }).parse(req.body);
      const c = await d.store.getConversation(String(req.params.id));
      if (!c || !d.webDialer) throw new NotFoundError('no call');
      const note = (type: string, detail: Record<string, unknown> | null = null) => d.store.addEvent({ conversation_id: c.id, awb: c.awb, type, actor: 'customer', detail, trace_id: req.traceId });
      if (body.action === 'decline' || body.action === 'end') {
        const was = d.webDialer.ringing(c.id) || d.webDialer.active(c.id);
        d.webDialer.end(c.id);
        if (was) await note(body.action === 'decline' ? 'VOICE_CALL_DECLINED' : 'VOICE_CALL_ENDED');
        res.json({ say: [], done: true });
        return;
      }
      const prepaid = c.ndr.payment_mode !== 'COD';
      const menu = menuText(c.language, { brand: c.brand, reason: c.reason_code, prepaid });
      if (body.action === 'answer') {
        if (!d.webDialer.answer(c.id)) throw new NotFoundError('the call has ended');
        await note('VOICE_CALL_ANSWERED');
        const asking = c.state === 'awaiting_confirm' ? [(await d.store.listMessages(c.id)).filter((m) => m.sender === 'agent').at(-1)?.text ?? '', confirmPrompt(c.language)] : [menu];
        res.json({ say: asking, done: false, keys: keysFor(c.state, c.reason_code, prepaid) });
        return;
      }
      if (!d.webDialer.active(c.id)) throw new NotFoundError('the call has ended');
      const text = body.digits ? digitsToText(c.language, body.digits, c.state) : body.speech?.trim();
      if (!text) {
        res.json({ say: [c.state === 'awaiting_confirm' ? confirmPrompt(c.language) : menu], done: false, keys: keysFor(c.state, c.reason_code, prepaid) });
        return;
      }
      await note('VOICE_INPUT', body.digits ? { digits: body.digits } : { speech: true });
      const replies = await d.agent.handleCustomerMessage(c.id, text, req.traceId, !body.digits);
      const now = (await d.store.getConversation(c.id))!;
      const more = now.state === 'awaiting_confirm' || now.state === 'awaiting_reply';
      if (!more) d.webDialer.end(c.id);
      res.json({ say: [...replies, ...(now.state === 'awaiting_confirm' ? [confirmPrompt(now.language)] : more ? [] : [goodbyeText(now.language)])], done: !more, ...(more ? { keys: keysFor(now.state, now.reason_code, now.ndr.payment_mode !== 'COD') } : {}) });
    }),
  );

  // ---------------------------------------------------------------- ops auth
  const authed =
    (min: Role) =>
    (req: Request, res: Response, next: NextFunction): void => {
      const r = req as Req;
      const token = req.header('authorization')?.replace(/^Bearer\s+/i, '');
      r.session = verifyToken(d.config.sessionSecret, token);
      if (!r.session) {
        res.status(401).json({ error: 'login required' });
        return;
      }
      if (!hasRole(r.session, min)) {
        res.status(403).json({ error: `requires ${min} role` });
        return;
      }
      next();
    };

  app.post(
    '/api/ops/login',
    asyncH(async (req, res) => {
      const body = z.object({ role: z.enum(ROLES), password: z.string().max(200), user: z.string().min(1).max(40) }).parse(req.body);
      if (!checkPassword(d.config.opsPasswords[body.role], body.password)) {
        // the caller's address can be faked, so failed guesses are also slowed down for everyone together
        if (over('failed-logins', 60)) await new Promise((r) => setTimeout(r, 1500));
        res.status(401).json({ error: 'invalid credentials' });
        return;
      }
      res.json({ token: issueToken(d.config.sessionSecret, body.role, body.user), role: body.role, user: body.user });
    }),
  );

  // every open console asks every few seconds; one table read serves them all
  const metricsCache = new Map<string, { at: number; value: ReturnType<typeof computeMetrics> }>();
  const view = (req: Request) => {
    const source = (req.query.source as string | undefined) || undefined;
    const hours = Math.min(Math.max(Number(req.query.hours) || 0, 0), 24 * 365);
    return {
      ...(source === 'main' ? { sources: mainSources(d.config.sampleFeed) } : { source }),
      // whole minutes, so consoles that ask together share one answer
      ...(hours ? { since: new Date(Math.floor(Date.now() / 60_000) * 60_000 - hours * 3_600_000).toISOString() } : {}),
    };
  };
  const metricsFor = (filter: Parameters<typeof computeMetrics>[1]) => {
    const key = JSON.stringify(filter);
    const hit = metricsCache.get(key);
    if (hit && Date.now() - hit.at < d.config.metricsCacheMs) return hit.value;
    const value = computeMetrics(d.store, filter);
    if (metricsCache.size > 20) metricsCache.clear();
    metricsCache.set(key, { at: Date.now(), value });
    value.catch(() => metricsCache.delete(key));
    return value;
  };

  app.get('/api/ops/me', authed('viewer'), (req: Request, res: Response) => {
    res.json((req as Req).session);
  });

  app.get(
    '/api/ops/conversations',
    authed('viewer'),
    asyncH(async (req, res) => {
      const q = req.query as Record<string, string | undefined>;
      const list = await d.store.listConversations({
        state: q.state,
        reason: q.reason,
        brand: q.brand,
        language: q.language,
        ...view(req),
        needsOps: q.needsOps === '1' || q.needsOps === 'true',
        urgentFirst: q.sort === 'urgent',
        q: q.q,
        limit: Number(q.limit ?? 200),
      });
      res.json({
        conversations: list.map((c) => {
          const { ndr: _n, ...rest } = publicConversation(c);
          return rest;
        }),
      });
    }),
  );

  app.get(
    '/api/ops/conversations/:id',
    authed('viewer'),
    asyncH(async (req, res) => {
      const c = await d.store.getConversation(String(req.params.id));
      if (!c) throw new NotFoundError('conversation not found');
      const [messages, events, writes] = await Promise.all([d.store.listMessages(c.id), d.store.listEvents({ awb: c.awb }), d.store.writesForNdr(c.awb, c.ndr_id)]);
      res.json({ conversation: publicConversation(c), messages, events, writes });
    }),
  );

  // The case in plain words, for someone who has to explain it
  app.get(
    '/api/ops/conversations/:id/story',
    authed('viewer'),
    asyncH(async (req, res) => {
      const c = await d.store.getConversation(String(req.params.id));
      if (!c) throw new NotFoundError('conversation not found');
      const [messages, events, writes] = await Promise.all([d.store.listMessages(c.id), d.store.listEvents({ conversationId: c.id }), d.store.writesForNdr(c.awb, c.ndr_id)]);
      res.json(tellStory(c, messages, events, writes));
    }),
  );

  // Approval mode: let the customer's choice through, or send it back
  app.post(
    '/api/ops/conversations/:id/decision',
    authed('agent'),
    asyncH(async (req, res) => {
      const { approve } = z.object({ approve: z.boolean() }).parse(req.body);
      res.json({ conversation: publicConversation(await d.agent.decide(String(req.params.id), approve, req.session!.user)) });
    }),
  );

  app.post(
    '/api/ops/conversations/:id/erase',
    authed('admin'),
    asyncH(async (req, res) => {
      await d.agent.erase(String(req.params.id), req.session!.user);
      res.json({ ok: true });
    }),
  );

  // Who decides for each brand: the bot, the bot with approval, or people only
  app.get(
    '/api/ops/brand-modes',
    authed('viewer'),
    asyncH(async (_req, res) => {
      const brands = await d.store.brandCounts();
      res.json({ resetMin: (d.config.agent.brandModeResetMs ?? 0) / 60_000, brands: await Promise.all(brands.map(async (b) => ({ ...b, ...(await d.agent.control.get(b.brand)) }))) });
    }),
  );
  app.post(
    '/api/ops/brand-modes',
    authed('agent'),
    asyncH(async (req, res) => {
      const body = z.object({ brand: z.string().min(1).max(80), mode: z.enum(BRAND_MODES) }).parse(req.body);
      if (!(await d.store.brandCounts()).some((b) => b.brand === body.brand)) throw new NotFoundError('no such brand');
      res.json(await d.agent.control.set(body.brand, body.mode, req.session!.user));
    }),
  );

  // Weekly check of 20 random readings
  app.get(
    '/api/ops/review',
    authed('agent'),
    asyncH(async (_req, res) => {
      res.json(await weeklyReview(d.store, d.now?.() ?? new Date()));
    }),
  );

  app.get(
    '/api/ops/conversations/:id/tms',
    authed('viewer'),
    asyncH(async (req, res) => {
      const c = await d.store.getConversation(String(req.params.id));
      if (!c) throw new NotFoundError('conversation not found');
      res.json({ simulated: c.source === 'simulation', shipment: await d.agent.shipmentFor(c).getShipment(c.awb) });
    }),
  );

  app.post(
    '/api/ops/conversations/:id/takeover',
    authed('agent'),
    asyncH(async (req, res) => {
      res.json({ conversation: publicConversation(await d.agent.takeover(String(req.params.id), req.session!.user)) });
    }),
  );

  app.post(
    '/api/ops/conversations/:id/release',
    authed('agent'),
    asyncH(async (req, res) => {
      res.json({ conversation: publicConversation(await d.agent.release(String(req.params.id), req.session!.user)) });
    }),
  );

  app.post(
    '/api/ops/conversations/:id/messages',
    authed('agent'),
    asyncH(async (req, res) => {
      const body = MessageBody.extend({ text: z.string().min(1).max(2000) }).parse(req.body);
      await d.agent.opsSend(String(req.params.id), body.text, req.session!.user);
      res.json({ ok: true });
    }),
  );

  app.post(
    '/api/ops/conversations/:id/actions',
    authed('agent'),
    asyncH(async (req, res) => {
      const body = OpsActionBody.parse(req.body);
      const supersede = req.body?.supersede === true && hasRole(req.session!, 'admin');
      const r = await d.agent.opsAction(String(req.params.id), body as never, req.session!.user, { supersede });
      res.status(r.ok ? 200 : 409).json(r);
    }),
  );

  app.get(
    '/api/ops/metrics',
    authed('viewer'),
    asyncH(async (req, res) => {
      res.json({ ...(await metricsFor(view(req))), sampleFeed: d.config.sampleFeed });
    }),
  );

  // Desk helpers: ready-made replies in the customer's language, corrections that become training data, export
  app.get(
    '/api/ops/conversations/:id/suggestions',
    authed('agent'),
    asyncH(async (req, res) => {
      const c = await d.store.getConversation(String(req.params.id));
      if (!c) throw new NotFoundError('conversation not found');
      res.json({ suggestions: suggestedReplies(c, d.config.agent.opsContact, d.now?.() ?? new Date()) });
    }),
  );

  app.post(
    '/api/ops/conversations/:id/corrections',
    authed('agent'),
    asyncH(async (req, res) => {
      const body = z.object({ event_id: z.number().int().positive(), intent: z.string().regex(/^[a-z_]{2,40}$/) }).parse(req.body);
      const now = d.now?.() ?? new Date();
      const c = await d.store.getConversation(String(req.params.id));
      const e = await d.store.getEvent(body.event_id);
      if (!c || !e || e.conversation_id !== c.id || e.type !== 'READER_READ') throw new NotFoundError('reading not found');
      // the message this reading belongs to is the last customer message saved before it
      const msg = (await d.store.listMessages(c.id)).filter((m) => m.sender === 'customer' && m.created_at <= e.created_at).at(-1);
      await d.store.addEvent({
        conversation_id: c.id, awb: c.awb, type: body.intent === e.detail?.intent ? 'READER_CHECKED' : 'READER_CORRECTED', actor: 'ops', trace_id: req.traceId,
        detail: { week: weekOf(now), reading: e.id, was: e.detail?.intent, intent: body.intent, lang: c.language, text: maskPii(msg?.text ?? '', { name: c.customer_name }), user: req.session!.user },
      });
      res.json({ ok: true });
    }),
  );

  app.get(
    '/api/ops/corrections.jsonl',
    authed('admin'),
    asyncH(async (_req, res) => {
      const rows = await trainingRows(d.store);
      res.type('application/x-ndjson').send(rows.map((r) => JSON.stringify(r)).join('\n'));
    }),
  );

  app.get(
    '/api/ops/export.csv',
    authed('viewer'),
    asyncH(async (_req, res) => {
      const cols = ['awb', 'brand', 'city', 'reason_code', 'language', 'source', 'state', 'outcome', 'needs_ops', 'ops_reason', 'contacted_at', 'first_reply_at', 'resolved_at'] as const;
      // a cell starting with = + - @ would run as a formula in Excel
      const cell = (v: unknown) => `"${String(v ?? '').replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"', '""')}"`;
      const rows = await d.store.allConversations();
      res.attachment('ndr-cases.csv').type('text/csv').send([cols.join(','), ...rows.map((c) => cols.map((k) => cell(c[k])).join(','))].join('\n'));
    }),
  );

  app.get(
    '/api/ops/health',
    authed('viewer'),
    asyncH(async (_req, res) => {
      res.json({
        ...obs.summary(),
        writes: await d.store.writeStats(),
        unconfirmedWrites: (await d.store.writesByStatus('unconfirmed')).length,
        config: {
          evalHooks: d.config.evalHooks,
          llmProviders: d.llmProviders ?? [],
          pollEnabled: !!d.poller,
          reminderAfterMin: d.config.agent.reminderAfterMs / 60_000,
          handoffAfterMin: d.config.agent.handoffAfterMs / 60_000,
          optOutScope: d.config.agent.optOutScope,
          voiceCalls: d.webDialer ? 'web' : d.voice ? 'phone' : false,
          intentModel: d.modelInfo ?? null,
          reader: d.readerInfo ?? null,
          memoryMb: Math.round(process.memoryUsage().rss / 1e6),
        },
      });
    }),
  );

  app.get('/api/ops/brands', authed('viewer'), (_req: Request, res: Response) => {
    res.json(d.brands?.all() ?? {});
  });

  app.post(
    '/api/ops/sandbox-ndr',
    authed('agent'),
    asyncH(async (req, res) => {
      if (!d.opsTms?.createSandboxNdr) {
        res.status(503).json({ error: 'TMS_API_KEY not configured' });
        return;
      }
      const body = SandboxNdrBody.parse(req.body);
      const ndr = await d.opsTms.createSandboxNdr(body);
      const r = await d.agent.startFromNdr(ndr, d.opsTms.apiKey, 'demo', req.traceId);
      res.json({ conversation_id: r.conversation.id, awb: ndr.awb, messages: r.messages.map((text) => ({ text })) });
    }),
  );

  // Only the explicit simulation button may create a sample. Never substitute it for an existing chat.
  const demoBody = SandboxNdrBody.omit({ customer_name: true }).extend({ customer_name: z.string().min(1).max(60).optional() });
  app.post('/api/demo/simulate', asyncH(async (req, res) => {
    const { reason_code, language } = demoBody.parse(req.body);
    const ndr = sampleNdr(reason_code, language, d.now?.() ?? new Date());
    const r = await d.agent.startFromNdr(ndr, 'local-simulation', 'simulation', req.traceId);
    res.json({ simulated: true, conversation_id: r.conversation.id, awb: ndr.awb, messages: r.messages.map(text => ({ text })) });
  }));

  // Public "try the model" box on the home page: what our reader makes of one message. Nothing is stored, logged or booked.
  app.post('/api/read', asyncH(async (req, res) => {
    const { text } = z.object({ text: z.string().trim().min(1).max(200) }).parse(req.body);
    if (!d.reader) return void res.status(503).json({ error: 'the model is not loaded' });
    const t0 = performance.now();
    const { ranked } = await d.reader.read(text);
    res.json({ ms: Math.max(1, Math.round(performance.now() - t0)), ranked: ranked.slice(0, 2).map(([meaning, sure]) => ({ meaning, sure: Math.round(sure * 100) })) });
  }));

  // Public "try it as a customer": creates a sandbox NDR on our own tenant and opens a chat.
  // Rate-limited per IP; sandbox only. Lets anyone with the live link see the agent work.
  app.post(
    '/api/demo/start',
    asyncH(async (req, res) => {
      const body = demoBody.parse(req.body);
      const unavailable = () => res.status(503).json({ error: 'TMS sandbox unavailable', simulationAvailable: true });
      if (!d.opsTms?.createSandboxNdr) return unavailable();
      let ndr;
      try {
        ndr = await d.opsTms.createSandboxNdr({ ...body, customer_name: body.customer_name ?? 'Guest' });
      } catch (e) {
        if (e instanceof TmsError && (e.transient || e.status >= 500)) return unavailable();
        throw e;
      }
      const r = await d.agent.startFromNdr(ndr, d.opsTms.apiKey, 'demo', req.traceId);
      res.json({ conversation_id: r.conversation.id, awb: ndr.awb, messages: r.messages.map((text) => ({ text })) });
    }),
  );

  app.post(
    '/api/ops/poll',
    authed('admin'),
    asyncH(async (_req, res) => {
      res.json(d.poller ? await d.poller.pollOnce() : { error: 'poller disabled' });
    }),
  );

  // ---------------------------------------------------------------- voice (Twilio webhooks + ops-initiated call)
  app.use('/api/voice', express.urlencoded({ extended: false, limit: '32kb' }));
  const gatherUrl = (id: string) => `${d.config.publicUrl}/api/voice/gather?c=${encodeURIComponent(id)}&t=${voiceToken(d.config.sessionSecret, id)}`;
  const voiceConversation = async (req: Req, res: Response): Promise<Conversation | null> => {
    const id = String(req.query.c ?? '');
    if (!checkVoiceToken(d.config.sessionSecret, id, req.query.t as string | undefined)) {
      res.status(403).type('text/plain').send('forbidden');
      return null;
    }
    const sig = req.header('x-twilio-signature');
    // with an auth token configured every request must carry a valid signature, not only those that bring one
    if (d.voiceAuthToken && !same(sig, twilioSignature(d.voiceAuthToken, `${d.config.publicUrl}${req.originalUrl}`, (req.body ?? {}) as Record<string, string>))) {
      res.status(403).type('text/plain').send('bad signature');
      return null;
    }
    const c = await d.store.getConversation(id);
    if (!c) {
      res.status(404).type('text/plain').send('not found');
      return null;
    }
    return c;
  };

  app.post(
    '/api/voice/twiml',
    asyncH(async (req, res) => {
      const c = await voiceConversation(req, res);
      if (!c) return;
      res.type('text/xml');
      if (c.state === 'opted_out') return void res.send(hangupTwiml(c.language));
      await d.store.addEvent({ conversation_id: c.id, awb: c.awb, type: 'VOICE_CALL_ANSWERED', actor: 'customer', trace_id: req.traceId });
      res.send(menuTwiml(c.language, { brand: c.brand, reason: c.reason_code }, gatherUrl(c.id)));
    }),
  );

  app.post(
    '/api/voice/gather',
    asyncH(async (req, res) => {
      const c = await voiceConversation(req, res);
      if (!c) return;
      res.type('text/xml');
      const body = (req.body ?? {}) as Record<string, string>;
      const text = body.Digits ? digitsToText(c.language, body.Digits, c.state) : (body.SpeechResult ?? '').trim();
      if (!text) return void res.send(replyTwiml(c.language, [], { gatherUrl: gatherUrl(c.id), menu: true }));
      await d.store.addEvent({ conversation_id: c.id, awb: c.awb, type: 'VOICE_INPUT', actor: 'customer', detail: body.Digits ? { digits: body.Digits } : { speech: true }, trace_id: req.traceId });
      const replies = await d.agent.handleCustomerMessage(c.id, text, req.traceId, !body.Digits);
      const after = (await d.store.getConversation(c.id))!;
      if (after.state === 'awaiting_confirm') return void res.send(replyTwiml(after.language, replies, { gatherUrl: gatherUrl(c.id), confirm: true }));
      if (after.state === 'awaiting_reply') return void res.send(replyTwiml(after.language, replies, { gatherUrl: gatherUrl(c.id), menu: true }));
      res.send(replyTwiml(after.language, replies, {}));
    }),
  );

  app.post(
    '/api/ops/conversations/:id/call',
    authed('agent'),
    asyncH(async (req, res) => {
      const c = await d.store.getConversation(String(req.params.id));
      if (!c) throw new NotFoundError('conversation not found');
      if (!d.voice) return void res.status(503).json({ error: 'Voice calls are not configured (TWILIO_* env vars).' });
      if (c.source === 'simulation' && d.voice.kind !== 'web') return void res.status(422).json({ error: 'Phone calls are disabled in simulations.' });
      if (c.state === 'opted_out') return void res.status(422).json({ error: 'Customer opted out. Calling is blocked.' });
      const ok = await d.voice.call(c, c.language);
      await d.store.addEvent({ conversation_id: c.id, awb: c.awb, type: ok ? 'VOICE_CALL_PLACED' : 'VOICE_CALL_FAILED', actor: 'ops', detail: { trigger: 'ops', user: req.session!.user } });
      if (!ok && d.webDialer) return void res.status(409).json({ error: "The customer's chat page isn't open, so there is nothing to ring. Real phone calls need a Twilio account." });
      res.status(ok ? 200 : 502).json({ ok });
    }),
  );

  // ---------------------------------------------------------------- background work + webhook
  const tick = createTick(d);
  app.post(
    '/api/cron/tick',
    asyncH(async (req, res) => {
      if (!d.config.cronSecret || !same(req.header('x-cron-secret'), d.config.cronSecret)) {
        res.status(401).json({ error: 'bad cron secret' });
        return;
      }
      res.json(await tick());
    }),
  );

  app.post(
    '/api/tms/webhook',
    asyncH(async (req, res) => {
      const b = (req.body ?? {}) as Record<string, any>;
      const awb = b.awb ?? b.data?.awb ?? b.ndr?.awb ?? b.payload?.awb;
      if (typeof awb !== 'string' || !d.poller) {
        res.status(202).json({ accepted: false });
        return;
      }
      res.status(202).json({ accepted: true });
      d.poller.ingestAwb(awb).catch((e) => log('warn', 'webhook_ingest_failed', { awb, error: (e as Error).message }));
    }),
  );

  // ---------------------------------------------------------------- static UI fallback (the same files Vercel serves)
  const webDir = fileURLToPath(new URL('../web', import.meta.url));
  app.use(express.static(webDir, { extensions: ['html'] }));

  // ---------------------------------------------------------------- errors
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const traceId = (req as Req).traceId;
    if (err instanceof ZodError) return res.status(400).json({ error: 'invalid request', issues: err.issues.slice(0, 5), traceId });
    if (err instanceof NotFoundError) return res.status(404).json({ error: err.message, traceId });
    if (err instanceof PolicyError) return res.status(422).json({ error: err.message, traceId });
    if (err instanceof TmsError) {
      const status = err.code === 'NOT_FOUND' ? 404 : err.status === 401 || err.status === 403 ? 401 : err.transient ? 502 : 400;
      return res.status(status).json({ error: `TMS: ${err.message}`, code: err.code, traceId });
    }
    if ((err as { type?: string })?.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON', traceId });
    log('error', 'unhandled', { traceId, error: (err as Error)?.message, stack: (err as Error)?.stack?.split('\n').slice(0, 4).join(' | ') });
    return res.status(500).json({ error: 'internal error', traceId });
  });

  return app;
}

/** Reminders, retries of unconfirmed writes, and NDR polling. Safe to call concurrently: overlapping calls coalesce. */
export function createTick(d: AppDeps) {
  let running: Promise<Record<string, unknown>> | null = null;
  return () => {
    if (running) return running;
    running = (async () => {
      const out: Record<string, unknown> = {};
      try {
        out.reminders = await d.agent.sweepReminders();
      } catch (e) {
        out.reminders = { error: (e as Error).message };
      }
      try {
        out.dayChecks = await d.agent.sweepDayChecks();
      } catch (e) {
        out.dayChecks = { error: (e as Error).message };
      }
      try {
        if (d.config.sampleFeed) out.testsEnded = await d.agent.endOldTests();
      } catch (e) {
        out.testsEnded = { error: (e as Error).message };
      }
      try {
        if (d.config.retentionDays > 0) {
          const before = new Date((d.now?.() ?? new Date()).getTime() - d.config.retentionDays * 86_400_000);
          const ids = await d.store.erasable(before, 25);
          for (const id of ids) await d.agent.erase(id, 'automatic clean-up');
          out.erased = ids.length;
        }
      } catch (e) {
        out.erased = { error: (e as Error).message };
      }
      try {
        // each write must be retried with the TMS key of the tenant it belongs to
        const conversations = new Map<string, Conversation>();
        for (const w of await d.store.writesByStatus('unconfirmed')) {
          if (!w.conversation_id || conversations.has(w.conversation_id)) continue;
          const c = await d.store.getConversation(w.conversation_id);
          if (c) conversations.set(w.conversation_id, c);
        }
        const recovered = await d.writer.retryUnconfirmed((w) => {
          if (!w.conversation_id) return d.opsTms ?? undefined;
          const c = conversations.get(w.conversation_id);
          return c ? d.agent.shipmentFor(c) : undefined;
        }, (w) => d.agent.onWriteFailed(w));
        for (const w of recovered) await d.agent.onWriteRecovered(w);
        out.recoveredWrites = recovered.length;
      } catch (e) {
        out.recoveredWrites = { error: (e as Error).message };
      }
      try {
        out.poll = d.poller ? await d.poller.pollOnce() : 'disabled';
      } catch (e) {
        out.poll = { error: (e as Error).message };
      }
      return out;
    })().finally(() => {
      running = null;
    });
    return running;
  };
}
