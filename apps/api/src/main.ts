import { loadConfig } from './config.js';
import { createServer } from './server.js';

const config = loadConfig();
const { app, stop } = await createServer(config);

let isStopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (isStopping) return;
    isStopping = true;
    app.log.info({ signal }, 'shutting down');
    const timeout = setTimeout(() => {
      app.log.error('requests did not finish in time');
      process.exit(1);
    }, config.SHUTDOWN_TIMEOUT_MS);
    timeout.unref();
    stop().then(
      () => process.exit(0),
      (error: unknown) => {
        app.log.error({ err: error }, 'shutdown failed');
        process.exit(1);
      },
    );
  });
}
await app.listen({ host: config.HOST, port: config.PORT });
