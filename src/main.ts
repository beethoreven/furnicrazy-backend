import { config } from './config.ts';
import { startServer } from './server.ts';

const server = startServer(config);
server.http.on('listening', () => console.log(`listening on port ${config.port}`));
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    setTimeout(() => process.exit(0), 3000).unref();
    void server.stop().then(() => process.exit(0));
  });
}
