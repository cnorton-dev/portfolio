const byId = (id) => document.getElementById(id);
const csv = byId('csv');
const file = byId('file');
const review = byId('review');
const previewButton = byId('preview');
const applyButton = byId('apply');
const status = byId('status');
const applyStatus = byId('apply-status');
let activePreview;
let busy = false;

async function api(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function row(...values) {
  const tr = document.createElement('tr');
  for (const value of values) {
    const cell = document.createElement('td');
    cell.textContent = String(value);
    tr.append(cell);
  }
  return tr;
}

const price = (cents) => (cents / 100).toFixed(2);
const diff = (previous, next) => previous !== undefined && previous !== next ? `${previous} → ${next}` : next;

function setBusy(value) {
  busy = value;
  csv.readOnly = value;
  file.disabled = value;
  byId('sample').disabled = value;
  previewButton.disabled = value;
  applyButton.disabled = value || !activePreview || activePreview.issues.length > 0 || activePreview.status === 'applied';
}

function invalidatePreview() {
  activePreview = undefined;
  review.hidden = true;
  status.textContent = '';
  applyStatus.textContent = '';
}

async function loadCatalog() {
  const table = byId('catalog-table');
  const message = byId('catalog-status');
  try {
    const { products } = await api('/api/catalog');
    byId('catalog').replaceChildren(...products.map((p) => row(p.sku, p.name, price(p.priceCents), p.stock)));
    message.textContent = products.length ? `${products.length} catalog products.` : 'The catalog is empty.';
    table.hidden = !products.length;
  } catch {
    table.hidden = true;
    message.textContent = 'Unable to load the current catalog.';
  }
}

function showReview(result) {
  const issues = byId('issues');
  const counts = { insert: 0, update: 0, unchanged: 0 };
  const labels = { insert: 'Add', update: 'Update', unchanged: 'Keep' };
  byId('changes').replaceChildren(...result.changes.map(({ action, before, after }) => {
    counts[action]++;
    return row(after.sku, labels[action], diff(before?.name, after.name),
      diff(before ? price(before.priceCents) : undefined, price(after.priceCents)), diff(before?.stock, after.stock));
  }));
  byId('summary').textContent = `${counts.insert} to add, ${counts.update} to update, ${counts.unchanged} unchanged, ${result.issues.length} issues.`;
  issues.replaceChildren(...result.issues.map(({ line, message }) => {
    const item = document.createElement('li');
    item.textContent = `Line ${line}: ${message}`;
    return item;
  }));
  issues.hidden = result.issues.length === 0;
  review.hidden = false;
}

csv.addEventListener('input', () => {
  file.value = '';
  invalidatePreview();
});

file.addEventListener('change', async () => {
  if (busy) return;
  const selected = file.files[0];
  invalidatePreview();
  if (!selected) return;
  csv.value = '';
  setBusy(true);
  try {
    if (selected.size > 256 * 1024) throw new Error('CSV files are limited to 256 KiB.');
    const content = new TextDecoder('utf-8', { fatal: true }).decode(await selected.arrayBuffer());
    csv.value = content;
  } catch (error) {
    file.value = '';
    status.textContent = error instanceof TypeError ? 'The CSV must use UTF-8 encoding.' : error.message;
  } finally {
    setBusy(false);
  }
});

byId('sample').addEventListener('click', () => {
  csv.value = 'sku,name,price,stock\nFILTER-100,"Water filter, 10 inch",18.95,14\nSEAL-200,Door gasket,12.50,5\nLAMP-300,Interior lamp,4.99,0\n';
  file.value = '';
  invalidatePreview();
});

previewButton.addEventListener('click', async () => {
  invalidatePreview();
  setBusy(true);
  try {
    activePreview = await api('/api/imports', { method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: csv.value });
    showReview(activePreview);
    status.textContent = activePreview.issues.length ? 'Fix the highlighted rows, then preview again.' : 'Preview ready for review.';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    setBusy(false);
  }
});

applyButton.addEventListener('click', async () => {
  if (!activePreview) return;
  setBusy(true);
  applyStatus.textContent = '';
  try {
    activePreview = await api(`/api/imports/${activePreview.id}/apply`, { method: 'POST' });
    applyStatus.textContent = 'Import applied.';
    await loadCatalog();
  } catch (error) {
    applyStatus.textContent = error.message;
  } finally {
    setBusy(false);
  }
});

await loadCatalog();
