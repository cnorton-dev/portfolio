import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Change, Issue, Product } from './catalog.js';
import { parseCatalog } from './catalog.js';

export class ImportError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

type Preview = {
  id: string;
  status: 'pending' | 'applied';
  changes: Change[];
  issues: Issue[];
};
type SavedPreview = { revision: number; payload: string; applied: number };

export class CatalogStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path, { timeout: 3_000 });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS products (
        sku TEXT PRIMARY KEY, name TEXT NOT NULL, priceCents INTEGER NOT NULL, stock INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS catalog_state (
        id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL
      ) STRICT;
      INSERT OR IGNORE INTO catalog_state VALUES (1, 0);
      CREATE TABLE IF NOT EXISTS previews (
        id TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL,
        applied INTEGER NOT NULL DEFAULT 0 CHECK (applied IN (0, 1))
      ) STRICT;
    `);
  }

  listProducts(): Product[] {
    return this.db.prepare('SELECT sku, name, priceCents, stock FROM products ORDER BY sku').all() as Product[];
  }

  preview(csv: string): Preview {
    const { products, issues } = parseCatalog(csv);
    return this.transaction(() => {
      const lookup = this.db.prepare('SELECT sku, name, priceCents, stock FROM products WHERE sku = ?');
      const changes = products.map(({ line, product }): Change => {
        const before = (lookup.get(product.sku) as Product | undefined) ?? null;
        const matches = before?.name === product.name && before.priceCents === product.priceCents && before.stock === product.stock;
        return { line, action: before ? (matches ? 'unchanged' : 'update') : 'insert', before, after: product };
      });
      const preview: Preview = { id: randomUUID(), status: 'pending', changes, issues };
      this.db.prepare('INSERT INTO previews (id, revision, payload) VALUES (?, ?, ?)')
        .run(preview.id, this.revision(), JSON.stringify(preview));
      return preview;
    });
  }

  apply(id: string): Preview {
    return this.transaction(() => {
      const saved = this.db.prepare('SELECT revision, payload, applied FROM previews WHERE id = ?')
        .get(id) as SavedPreview | undefined;
      if (!saved) throw new ImportError(404, 'Import preview not found.');
      const preview = JSON.parse(saved.payload) as Preview;
      preview.status = 'applied';

      if (saved.applied) return preview;
      if (preview.issues.length) throw new ImportError(422, 'Fix all validation issues and create a new preview.');
      if (saved.revision !== this.revision()) throw new ImportError(409, 'The catalog changed. Create a new preview before applying.');

      const upsert = this.db.prepare(`
        INSERT INTO products (sku, name, priceCents, stock) VALUES (?, ?, ?, ?)
        ON CONFLICT (sku) DO UPDATE SET name = excluded.name, priceCents = excluded.priceCents, stock = excluded.stock
      `);
      const writes = preview.changes.filter(({ action }) => action !== 'unchanged');
      for (const { after } of writes) upsert.run(after.sku, after.name, after.priceCents, after.stock);
      if (writes.length) this.db.exec('UPDATE catalog_state SET revision = revision + 1 WHERE id = 1');
      this.db.prepare('UPDATE previews SET applied = 1 WHERE id = ?').run(id);
      return preview;
    });
  }

  private revision(): number {
    return (this.db.prepare('SELECT revision FROM catalog_state WHERE id = 1').get() as { revision: number }).revision;
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close() {
    this.db.close();
  }
}
