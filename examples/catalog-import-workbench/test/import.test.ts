import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { maxBytes } from '../src/catalog.js';
import { createCatalogServer } from '../src/server.js';
import { CatalogStore } from '../src/store.js';

const sample = await readFile(new URL('../../fixtures/supplier-catalog.csv', import.meta.url), 'utf8');

async function start(context: TestContext | undefined, database = ':memory:') {
  const store = new CatalogStore(database);
  const server = createCatalogServer(store);
  const stop = () => new Promise<void>((resolve, reject) => {
    server.close((error) => {
      store.close();
      if (error) reject(error);
      else resolve();
    });
  });
  if (context) context.after(stop);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}`;
  return {
    fetch: (path: string, options?: RequestInit) => fetch(url + path, options),
    preview: (csv: string | Uint8Array<ArrayBuffer>) => fetch(url + '/api/imports', {
      method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: csv,
    }),
    apply: (id: string) => fetch(`${url}/api/imports/${id}/apply`, { method: 'POST' }),
    catalog: async () => (await (await fetch(url + '/api/catalog')).json()).products,
    stop,
  };
}

test('serves the workbench and previews quoted CSV without changing the catalog', async (context) => {
  const app = await start(context);
  const page = await app.fetch('/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Import workbench/);
  const script = await app.fetch('/app.js');
  assert.match(script.headers.get('content-type') ?? '', /javascript/);
  await script.text();

  const result = await app.preview(sample);
  assert.equal(result.status, 201);
  const preview = await result.json();
  assert.equal(preview.changes.length, 3);
  assert.equal(preview.changes[0].action, 'insert');
  assert.equal(preview.changes[0].after.name, 'Water filter, 10 inch');
  assert.equal(preview.changes[0].after.priceCents, 1895);
  assert.deepEqual(await app.catalog(), []);
});

test('applies once and reports updates, unchanged products and inserts on later previews', async (context) => {
  const app = await start(context);
  const first = await (await app.preview(sample)).json();
  const results = await Promise.all([app.apply(first.id), app.apply(first.id)]);
  for (const result of results) {
    assert.equal(result.status, 200);
    assert.equal((await result.json()).status, 'applied');
  }
  assert.equal((await app.catalog()).length, 3);
  const next = await (await app.preview(sample.replace('18.95,14', '19.25,16') + 'NEW-400,New item,0,1\n')).json();
  assert.deepEqual(next.changes.map(({ action }: { action: string }) => action), ['update', 'unchanged', 'unchanged', 'insert']);
  assert.equal(next.changes[0].before.priceCents, 1895);
  assert.equal((await (await app.apply(next.id)).json()).status, 'applied');
  assert.equal((await app.catalog()).find(({ sku }: { sku: string }) => sku === 'FILTER-100').priceCents, 1925);
  assert.equal((await app.catalog()).length, 4);
});

test('blocks the entire import when one row is invalid or repeats a normalized SKU', async (context) => {
  const app = await start(context);
  const preview = await (await app.preview('sku,name,price,stock\nA1,Good,1.23,0\na1,Duplicate,1.234,-1\n')).json();
  assert.equal(preview.changes.length, 1);
  assert.equal(preview.issues[0].line, 3);
  assert.match(preview.issues[0].message, /Duplicate SKU/);
  assert.match(preview.issues[0].message, /two decimal places/);
  assert.equal((await app.apply(preview.id)).status, 422);
  assert.deepEqual(await app.catalog(), []);
});

test('rejects stale previews without overwriting changes from another import', async (context) => {
  const app = await start(context);
  const first = await (await app.preview(sample)).json();
  const second = await (await app.preview(sample.replace('18.95', '25.00'))).json();
  assert.equal((await app.apply(first.id)).status, 200);
  assert.equal((await app.apply(second.id)).status, 409);
  assert.equal((await app.catalog()).find(({ sku }: { sku: string }) => sku === 'FILTER-100').priceCents, 1895);
});

test('rejects malformed input, oversized bodies and cross-origin writes', async (context) => {
  const app = await start(context);
  const malformed = await (await app.preview('sku,name,price,stock\nA1,"unclosed,1,1')).json();
  assert.match(malformed.issues[0].message, /Malformed CSV/);
  assert.equal((await app.preview('x'.repeat(maxBytes + 1))).status, 413);
  assert.equal((await app.preview(new Uint8Array([0xff]))).status, 400);
  assert.equal((await app.fetch('/api/imports', { method: 'POST', body: sample })).status, 415);
  assert.equal((await app.fetch('/api/imports', { method: 'POST', headers: { Origin: 'https://example.com' } })).status, 403);
});

test('persists pending previews and committed changes across server restarts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'catalog-import-'));
  const path = join(directory, 'catalog.sqlite');
  const first = await start(undefined, path);
  let id: string;
  try {
    id = (await (await first.preview(sample)).json()).id;
  } finally {
    await first.stop();
  }
  try {
    const second = await start(undefined, path);
    try {
      assert.equal((await second.apply(id)).status, 200);
    } finally {
      await second.stop();
    }
    const third = await start(undefined, path);
    try {
      assert.equal((await third.catalog()).length, 3);
      assert.equal((await third.apply(id)).status, 200);
    } finally {
      await third.stop();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
