import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { maxBytes } from './catalog.js';
import { CatalogStore, ImportError } from './store.js';

const publicFiles = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/style.css', 'style.css', 'text/css; charset=utf-8'],
] as const;

const assets = new Map<string, { type: string; bytes: Buffer }>();
for (const [route, file, type] of publicFiles) {
  assets.set(route, { type, bytes: readFileSync(new URL(`../../public/${file}`, import.meta.url)) });
}

function json(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function readCsv(request: IncomingMessage) {
  const type = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
  if (type !== 'text/csv') throw new ImportError(415, 'Send UTF-8 CSV with Content-Type: text/csv.');

  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > maxBytes) {
      request.resume();
      throw new ImportError(413, 'CSV files are limited to 256 KiB.');
    }
    chunks.push(buffer);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new ImportError(400, 'The CSV must use UTF-8 encoding.');
  }
}

export function createCatalogServer(store: CatalogStore) {
  return createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    try {
      const host = request.headers.host;
      const port = request.socket.localPort;
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) throw new ImportError(403, 'Use the local workbench URL.');
      if (request.headers.origin && request.headers.origin !== `http://${host}`) throw new ImportError(403, 'Cross-origin requests are disabled.');

      const path = request.url?.split('?')[0];
      const asset = request.method === 'GET' && path ? assets.get(path) : undefined;
      if (asset) {
        response.writeHead(200, { 'Content-Type': asset.type });
        response.end(asset.bytes);
        return;
      }
      if (request.method === 'GET' && path === '/api/catalog') {
        return json(response, 200, { products: store.listProducts() });
      }
      if (request.method === 'POST' && path === '/api/imports') {
        return json(response, 201, store.preview(await readCsv(request)));
      }
      const apply = path?.match(/^\/api\/imports\/([a-f0-9-]{36})\/apply$/);
      if (request.method === 'POST' && apply?.[1]) {
        return json(response, 200, store.apply(apply[1]));
      }
      json(response, 404, { error: 'Route not found.' });
    } catch (error) {
      if (error instanceof ImportError) {
        if (error.status === 413) response.setHeader('Connection', 'close');
        json(response, error.status, { error: error.message });
        return;
      }
      console.error(error);
      json(response, 500, { error: 'Unexpected server error.' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const databasePath = resolve(process.env.CATALOG_DB ?? 'data/catalog.sqlite');
  mkdirSync(dirname(databasePath), { recursive: true });
  const store = new CatalogStore(databasePath);
  const server = createCatalogServer(store);

  server.listen(3000, '127.0.0.1', () => console.log('Catalog Import Workbench is running at http://127.0.0.1:3000'));
  const stop = () => server.close(() => store.close());
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
