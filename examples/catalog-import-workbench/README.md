# Catalog Import Workbench

A TypeScript and Node.js app for reviewing supplier catalog CSVs before they change inventory. It validates the file, shows proposed inserts and updates, and applies the reviewed changes to SQLite in one transaction.

## Run locally

Requires Node.js 24.14 or newer and npm. Run these commands from this directory.

```sh
npm ci
npm run build
npm start
```

Open <http://127.0.0.1:3000>, choose **Load sample**, then **Preview changes** and **Apply import**. Edit a price and preview again to see the old and new values side by side. The sample file is in [fixtures/supplier-catalog.csv](fixtures/supplier-catalog.csv).

The app creates `data/catalog.sqlite` on first run. Set `CATALOG_DB` to use another path. Use a fresh path to start with an empty catalog.

## API

| Method | Route | Result |
| --- | --- | --- |
| GET | `/api/catalog` | Current products, sorted by SKU |
| POST | `/api/imports` | Saved preview with an ID, row issues and proposed changes. Send UTF-8 `text/csv`. |
| POST | `/api/imports/{id}/apply` | Commit the reviewed changes or return the earlier result if the same preview was already applied |

```sh
curl --fail-with-body -H 'Content-Type: text/csv' \
  --data-binary @fixtures/supplier-catalog.csv http://127.0.0.1:3000/api/imports
```

Pass the returned ID to the apply route. An import with validation issues returns HTTP 422 on apply. If another import changed the catalog since the preview, apply returns HTTP 409 and requires a fresh preview.

## Design

- The CSV reader supports quoted fields, UTF-8 and reordered headers. Input is limited to 256 KiB and 1,000 product rows. SKUs are normalized to uppercase and prices are stored in integer cents.
- A preview saves a row-by-row diff and the current catalog revision. It makes no changes to the product table. Rows absent from the CSV are preserved.
- An apply begins a SQLite write transaction before reading the preview state or revision. Product writes, the revision change and the applied marker commit together. This prevents competing requests from applying the same preview twice or silently overwriting a newer catalog.
- Inserts and updates are the supported operations. Any validation issue blocks the entire apply.

This is a single-operator reference application with a loopback-only server. A shared deployment would need authentication, per-user authorization, and retention for stored previews. The global revision deliberately invalidates old previews even if two files affect unrelated SKUs.

## Verification

```sh
npm test
```

Integration tests run the real HTTP server and SQLite store. They cover parse and validation errors, preview isolation, concurrent duplicate apply requests, stale previews, request limits, and persistence across restarts.
