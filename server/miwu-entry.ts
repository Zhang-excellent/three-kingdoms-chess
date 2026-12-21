import { resolve } from 'node:path';
import { createMiwuServer } from './miwu.ts';

const server = createMiwuServer(resolve(__dirname, 'client'));
const port = Number(process.env.PORT ?? 3017);
const host = process.env.HOST ?? '127.0.0.1';
server.http.listen(port, host, () => console.log(`Miwu listening on http://${host}:${port}/miwu/`));
process.once('SIGTERM', () => void server.close());
process.once('SIGINT', () => void server.close());
