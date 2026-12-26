// Process entry point: wire config -> store -> TMS clients -> agent -> HTTP, and start the background tick.
import { loadConfig } from './config.ts';
import { Store } from './store.ts';
import { RateLimiter } from './tms/rateLimiter.ts';
import { TmsClient } from './tms/client.ts';
import { WriteExecutor } from './tms/writer.ts';
import { Agent } from './agent/engine.ts';
import { BrandRegistry } from './brands.ts';
import { PolicyKb } from './agent/kb.ts';
import { IntentClassifier } from './agent/llm.ts';
import { Poller } from './poller.ts';
import { deskAlert } from './alerts.ts';
import { createApp, createTick } from './server.ts';
import { Observability, log } from './obs.ts';
import { IntentModel } from './agent/intentModel.ts';
import { Reader } from './agent/reader.ts';
import { TwilioDialer } from './voice/twilio.ts';
import { WebDialer } from './voice/web.ts';

const config = loadConfig();
const store = await Store.open(config.db.url, { authToken: config.db.authToken, secret: config.sessionSecret });
const obs = new Observability();

// One client per TMS key (the graders bring their own key), all sharing one per-key rate limiter.
const limiter = new RateLimiter({ limit: config.tms.ratePerMin, reserve: Math.ceil(config.tms.ratePerMin / 4) }); // a quarter is kept for people who are waiting
const clients = new Map<string, TmsClient>();
const tmsFor = (apiKey: string): TmsClient => {
  let c = clients.get(apiKey);
  if (!c) {
    c = new TmsClient({ baseUrl: config.tms.baseUrl, apiKey, limiter, observer: (s) => obs.recordTms(s) });
    clients.set(apiKey, c);
  }
  return c;
};

const writer = new WriteExecutor(store);
const brands = BrandRegistry.load();
const classifier = IntentClassifier.fromConfig(config.llm);
const intentModel = IntentModel.loadDefault();
const reader = process.env.READER === 'off' ? null : await Reader.load(process.env.READER_DIR ?? 'models/reader');
// Voice calls: the real number is read from the TMS at call time (never stored); VOICE_TEST_NUMBER overrides it in the sandbox.
const phone = TwilioDialer.fromEnv(process.env, config.publicUrl, config.sessionSecret, async (conv) => {
  const ndr = await tmsFor(conv.tenant_key).getNdrByAwb(conv.awb);
  const digits = ndr?.customer.phone.replace(/\D/g, '') ?? '';
  return digits.length === 10 ? `+91${digits}` : null;
});
// Without a phone account the call rings inside the customer's open chat page instead.
const webDialer = phone ? null : new WebDialer();
const voice = phone ?? webDialer;
const agent = new Agent({ store, writer, tmsFor, config: config.agent, brands, kb: PolicyKb.load(), classifier, intentModel, reader, voice, alert: deskAlert(process.env.DESK_ALERT_WEBHOOK, `${config.publicUrl || ''}/ops`, log) });
const opsTms = config.tms.apiKey ? tmsFor(config.tms.apiKey) : null;
const poller =
  opsTms && config.poll.enabled
    ? new Poller({ store, agent, tms: opsTms, autoContactPerTick: config.poll.autoContactPerTick, contactWindowHours: 6, pagesPerTick: 2 })
    : null;

const deps = {
  config, store, agent, writer, tmsFor, poller, opsTms, obs, brands,
  llmProviders: classifier?.providerNames ?? [],
  voice,
  webDialer,
  voiceAuthToken: phone?.authToken,
  reader,
  readerInfo: reader ? { labels: reader.labels.length, validation: reader.validation } : null,
  modelInfo: intentModel ? { ...intentModel.meta, labels: intentModel.labels.length } : null,
};
const app = createApp(deps);
const tick = createTick(deps);

app.listen(config.port, () => {
  log('info', 'listening', { port: config.port, production: config.production, db: config.db.url.split(':')[0], llm: deps.llmProviders, poll: !!poller, intentModel: !!intentModel, reader: !!reader, rssMb: Math.round(process.memoryUsage().rss / 1e6), voice: !!voice });
});

// While the instance is awake, run background work every minute; the external cron keeps it awake.
setInterval(() => {
  tick().catch((e) => log('error', 'tick_failed', { error: (e as Error).message }));
}, Math.max(config.poll.intervalSec, 30) * 1000);

// The free host stops an idle instance after 15 minutes; a visit to our own public URL keeps it awake.
// It can't wake a stopped instance: the external cron is still needed for that.
if (config.production && config.publicUrl) {
  setInterval(() => void fetch(`${config.publicUrl}/healthz`).catch(() => undefined), 10 * 60_000);
}

if (config.publicUrl && opsTms) {
  opsTms.registerWebhook(`${config.publicUrl}/api/tms/webhook`).then(
    () => log('info', 'webhook_registered', { url: `${config.publicUrl}/api/tms/webhook` }),
    (e) => log('warn', 'webhook_registration_failed', { error: (e as Error).message }),
  );
}
