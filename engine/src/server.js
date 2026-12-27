import { buildApp } from './app.js';
import { loadConfig } from './config.js';

async function main() {
  const config = loadConfig();
  const app = await buildApp(config);
  const { scheduler, relay, importer, aiDj } = app.stationeer;

  try {
    await app.listen({ port: config.port, host: config.host });
  } catch (err) {
    app.log.error({ err }, 'failed to start Stationeer');
    await app.close();
    process.exitCode = 1;
    return;
  }

  relay.start();
  scheduler.start(app.log);
  importer.start(app.log);
  aiDj.start(app.log);
  app.log.info({ port: config.port, host: config.host }, 'Stationeer is listening');

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down Stationeer');
    try {
      await app.close();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, 'shutdown failed');
      process.exit(1);
    }
  };
  process.on('SIGINT', () => { shutdown('SIGINT'); });
  process.on('SIGTERM', () => { shutdown('SIGTERM'); });
}

main().catch((err) => {
  console.error(err?.stack || err);
  process.exit(1);
});
