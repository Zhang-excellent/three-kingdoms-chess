import { createOnlineServer } from './create-server.ts';

try {
  process.loadEnvFile();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

const server = createOnlineServer();
const { httpServer } = server;
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';

httpServer.listen(port, host, () => console.log(`三国象棋联机服务已启动：http://${host}:${port}/three-chess/`));

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  server.chineseExhibition.dispose();
  for (const table of server.chineseTables) table.shutdown();
  server.io.close();
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
