import { createVinxaApp } from './appFactory.ts';

const app = createVinxaApp();

app.server.listen(app.config.port, app.config.host, () => {
  console.log(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'info',
      event: 'server.listening',
      url: `http://${app.config.host}:${app.config.port}`,
      sttProvider: app.config.sttProvider,
      aiProvider: app.config.aiProvider
    })
  );
});

const shutdown = async () => {
  await app.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
