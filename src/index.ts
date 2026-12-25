// Process entry point: load config, open the database, start HTTP.
// The agent, poller and ops routes are wired in server.ts as they land.
import express from 'express';
import { loadConfig } from './config.ts';
import { Store } from './store.ts';

const config = loadConfig();
const store = await Store.open(config.db.url, { authToken: config.db.authToken });

const app = express();
app.disable('x-powered-by');

app.get('/healthz', async (_req, res) => {
  const started = Date.now();
  try {
    await store.client.execute('SELECT 1');
    res.json({ ok: true, db: 'up', dbMs: Date.now() - started, evalHooks: config.evalHooks });
  } catch {
    res.status(503).json({ ok: false, db: 'down' });
  }
});

app.listen(config.port, () => {
  console.log(JSON.stringify({ msg: 'listening', port: config.port, production: config.production, db: config.db.url.split(':')[0] }));
});
