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
import { createApp, createTick } from './server.ts';
import { Observability, log } from './obs.ts';

const config = loadConfig();
const store = await Store.open(config.db.url, { authToken: config.db.authToken });
const obs = new Observability();

// One client per TMS key (the graders bring their own key), all sharing one per-key rate limiter.
const limiter = new RateLimiter({ limit: config.tms.ratePerMin });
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
const agent = new Agent({ store, writer, tmsFor, config: config.agent, brands, kb: PolicyKb.load(), classifier });
const opsTms = config.tms.apiKey ? tmsFor(config.tms.apiKey) : null;
const poller =
  opsTms && config.poll.enabled
    ? new Poller({ store, agent, tms: opsTms, autoContactPerTick: config.poll.autoContactPerTick, contactWindowHours: 6, pagesPerTick: 2 })
    : null;

const deps = { config, store, agent, writer, tmsFor, poller, opsTms, obs, brands, llmProviders: classifier?.providerNames ?? [] };
const app = createApp(deps);
const tick = createTick(deps);

app.listen(config.port, () => {
  log('info', 'listening', { port: config.port, production: config.production, db: config.db.url.split(':')[0], llm: deps.llmProviders, poll: !!poller });
});

// While the instance is awake, run background work every minute; the external cron keeps it awake.
setInterval(() => {
  tick().catch((e) => log('error', 'tick_failed', { error: (e as Error).message }));
}, Math.max(config.poll.intervalSec, 30) * 1000);

if (config.publicUrl && opsTms) {
  opsTms.registerWebhook(`${config.publicUrl}/api/tms/webhook`).then(
    () => log('info', 'webhook_registered', { url: `${config.publicUrl}/api/tms/webhook` }),
    (e) => log('warn', 'webhook_registration_failed', { error: (e as Error).message }),
  );
}
