import { createApp } from './app.ts';
import { loadConfig } from './infra/config.ts';
import { createLogger } from './infra/logger.ts';

const config = loadConfig();
const logger = createLogger(config.logLevel);
const app = createApp(config, { logger });
app.start();

const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  fetch: app.fetch,
});

logger.info('trasyi hub listening', {
  host: config.host,
  port: server.port,
  sharingEnabled: config.sharingEnabled,
  linkageEnabled: config.linkageEnabled,
  odptEnabled: config.odptEnabled,
  setupRequired: app.auth.setupRequired,
});
if (app.auth.setupRequired) {
  logger.warn(
    'owner password is not configured; set TRASYI_OWNER_PASSWORD once to bootstrap, then remove it',
  );
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    logger.info('shutting down', { signal });
    app.stop();
    server.stop(true);
    process.exit(0);
  });
}
