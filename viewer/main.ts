import { createViewerServer } from './server.ts';

const server = await createViewerServer();
process.stdout.write(`TartesoPDF listo en ${server.url}\n`);
process.stdout.write('Pulsa Ctrl+C para cerrar el visor.\n');

function shutdown(): void {
  server.stop();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
