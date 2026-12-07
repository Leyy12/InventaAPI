# Store-level inventory data

Each product can say which brand it is and where it is sold: the store, the branch,
the location, the type of store and how many that store has. API users can filter the
catalog by any of these and list the brands and stores in their catalog.

## On each product

| Field | What it is |
|---|---|
| `brand` | The brand, for example `Nestlé`. It was already stored and edited by admins; the Product API now sends it. |
| `stores` | Where the product is sold: a list of up to 50 stores (empty when none is recorded). |

Each entry in `stores`:

| Field | Required | Rules |
|---|---|---|
| `store` | Yes | The store's name, up to 120 characters, e.g. `SM Supermarket` |
| `branch` | No | Up to 120 characters, e.g. `Makati` |
| `location` | No | Up to 200 characters, e.g. `Makati City, Metro Manila` |
| `storeType` | No | `supermarket`, `convenience`, `pharmacy`, `hardware` or `membership` (membership / warehouse stores) |
| `stock` | No | That store's count, a whole number of 0 or more |

The same store and branch can't be listed twice. Common spellings of the store type are
accepted and saved as the five values above: "grocery store" becomes `supermarket`,
"sari-sari store" and "minimart" become `convenience`, "drugstore" becomes `pharmacy`,
and "warehouse club" and "membership/warehouse" become `membership`.

The rules are in `services/product-contract.js` (`STORE_TYPES`, `normalizeStoreType`,
`projectStores`) and `services/catalog-contract.js` (`validateStores`). Saving is strict:
an unknown field, an unknown store type, a bad stock value or a repeated store is refused
with a message that names the entry ("Store 2: stock must be a whole number of 0 or
more."). Reading is lenient: a stored entry with a bad value keeps its valid parts, so
one bad value never hides a product.

There is no price on stores, as there is no price anywhere in the catalog.

## Product API

### Catalog filters

| Parameter | Matches |
|---|---|
| `brand` | The whole brand name, ignoring case and extra spaces. Accents count: `Nestle` does not match `Nestlé`. |
| `store` | The whole store name, ignoring case and extra spaces. Every branch of that store matches. |
| `store_type` | One of the five store types, in any of the spellings above. |

They combine with each other and with `segment`, `q`, `page` and `perPage`. With `store`
or `store_type`, each product's `stores` list shows only the stores that matched.

```
GET /daas/v1/catalog?brand=Nestlé&store_type=membership
```

Bad values are refused before the request is counted: `400 INVALID_STORE_TYPE`, and
`400 INVALID_BRAND` / `INVALID_STORE` for values over 120 characters.

### Brand and store lists

`GET /daas/v1/brands` and `GET /daas/v1/stores` return the brands, and the stores (each
branch separately), of the products the key would get from `/catalog`, with how many
products each has. They take an optional `segment`; any other parameter is
`400 UNKNOWN_FIELD`. Each call counts as a request but sends no products, so it uses
none of the monthly product allowance.

```json
{
  "success": true,
  "status": "success",
  "meta": { "count": 2, "segment": null },
  "stores": [
    { "store": "S&R", "branch": "BGC", "location": null, "storeType": "membership", "products": 14 },
    { "store": "SM Supermarket", "branch": "Makati", "location": "Makati City", "storeType": "supermarket", "products": 52 }
  ]
}
```

## Admin panel

- **Add / Edit product**: a Stores section (store, branch, location, type, stock) with
  Add Store and remove buttons. The form checks the same rules before saving.
- **Product details**: a "Sold at" table.
- **Merge duplicates**: the stores of every merged product are kept. Where two list the
  same store and branch, the kept product's values win and missing ones are filled in.

## CSV import

One store per row. A product sold in three stores is three rows with the same SKU:

| Column | Also accepted as |
|---|---|
| `store` | `store_name`, `retailer`, `outlet` |
| `branch` | `store_branch` |
| `location` | `store_location`, `address` |
| `store_type` | `outlet_type`, `channel` |
| `store_stock` | `branch_stock`, `stock_on_hand` |

- Rows for the same product that differ only in their store add that store to the
  product. They are not a conflict.
- A row for a store the product already lists updates its location, type or stock. A
  blank cell never clears a value.
- A store's details without a store name, an unknown store type or a bad stock value
  make the row invalid, with the reason shown in the preview.
- A plain `stock` column is ignored as before: it doesn't say which store.
- The template downloaded from the import window includes the store columns.

## Database

No new table: `brand` and `stores` live in `products.data` like every other product
field. Migration `20261207000000_product_brand_store_indexes.sql` adds:

- an index on `brand`, and one on `lower(brand)` for case-insensitive lookups;
- a GIN index on `stores` for "products at this store" queries, e.g.
  `data->'stores' @> '[{"storeType":"membership"}]'`.

The Product API filters one key's products after loading them by ID, so it doesn't need
these. They are for catalog-wide queries (admin and reports).

## Tests

- `tests/supabase/inventory-data.test.mjs` covers:
  - store types and their spellings
  - strict saving and lenient reading
  - the filters and lists
  - CSV preview and commit, in both import modes
  - merging duplicates
  - the filters and lists through the real API on Postgres
- `tests/supabase/api-accuracy.test.mjs` now also compares `brand` and `stores` with
  the database: 438/438 checks.
