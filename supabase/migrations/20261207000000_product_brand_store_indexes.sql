-- Store-level inventory data (docs/inventory-data.md): products carry `brand` and a
-- `stores` list ({ store, branch, location, storeType, stock }). No new table: both live
-- in products.data like every other product field. These indexes serve lookups by brand
-- and by store across the whole catalog (admin and reports). The Product API filters
-- one key's products after loading them by ID, so it does not depend on them.

-- Equality on data.brand, the same form as the other product lookups (data #> path).
create index if not exists products_brand_idx on public.products ((data #> '{brand}'::text[]));
-- Case-insensitive brand lookups (brand=nestlé finds "Nestlé").
create index if not exists products_brand_lower_idx on public.products (lower(data->>'brand'));
-- Products sold at a store or store type: data->'stores' @> '[{"store":"SM Supermarket"}]'.
create index if not exists products_stores_idx on public.products using gin ((data->'stores') jsonb_path_ops);
