import { parse } from 'csv-parse/sync';

export const maxBytes = 256 * 1024;
const maxRows = 1_000;
const fields = ['sku', 'name', 'price', 'stock'];

type CsvRecord = { record: string[]; info: { lines: number } };

export type Product = { sku: string; name: string; priceCents: number; stock: number };
export type Issue = { line: number; message: string };
export type Change = { line: number; action: 'insert' | 'update' | 'unchanged'; before: Product | null; after: Product };

export function parseCatalog(csv: string) {
  const issues: Issue[] = [];
  const products: { line: number; product: Product }[] = [];
  const seen = new Set<string>();
  let records: CsvRecord[];

  try {
    // csv-parse's sync declarations omit the record wrapper returned by info: true.
    records = parse(csv, { bom: true, skip_empty_lines: true, relax_column_count: true, info: true }) as unknown as CsvRecord[];
  } catch (error) {
    const lines = (error as { lines?: number }).lines;
    return { products, issues: [{ line: lines ?? 1, message: 'Malformed CSV. Check quoting and delimiters.' }] };
  }

  const header = records.shift();
  const columns = header?.record.map((value) => value.trim().toLowerCase()) ?? [];
  if (columns.length !== fields.length || !fields.every((field) => columns.includes(field))) {
    return { products, issues: [{ line: header?.info.lines ?? 1, message: 'Expected four columns: sku, name, price, stock.' }] };
  }
  if (records.length === 0 || records.length > maxRows) {
    return { products, issues: [{ line: header?.info.lines ?? 1, message: 'Include between 1 and 1,000 product rows.' }] };
  }

  const positions = Object.fromEntries(fields.map((field) => [field, columns.indexOf(field)]));
  for (const { record, info } of records) {
    const line = info.lines;
    if (record.length !== fields.length) {
      issues.push({ line, message: 'Expected four values.' });
      continue;
    }
    const get = (field: string) => (record[positions[field]!] ?? '').trim();
    const sku = get('sku').toUpperCase();
    const name = get('name');
    const price = get('price');
    const stock = get('stock');
    const errors: string[] = [];

    if (!/^[A-Z0-9][A-Z0-9._-]{0,39}$/.test(sku)) errors.push('SKU must use 1 to 40 letters, numbers, dots, underscores, or hyphens.');
    if (seen.has(sku)) errors.push('Duplicate SKU in this file.');
    seen.add(sku);
    if (!name || name.length > 120 || /[\x00-\x1f\x7f]/u.test(name)) errors.push('Name must contain 1 to 120 printable characters.');
    if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(price)) errors.push('Price must be nonnegative with up to two decimal places.');
    if (!/^\d{1,7}$/.test(stock)) errors.push('Stock must be a nonnegative whole number.');
    if (errors.length) {
      issues.push({ line, message: errors.join(' ') });
      continue;
    }

    const [dollars = '0', cents = ''] = price.split('.');
    products.push({ line, product: { sku, name, priceCents: Number(dollars) * 100 + Number(cents.padEnd(2, '0')), stock: Number(stock) } });
  }
  return { products, issues };
}
