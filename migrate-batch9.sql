-- Batch 9: align the live database with the server.js application schema.
-- Every statement is idempotent (IF NOT EXISTS / ADD COLUMN IF NOT EXISTS) so it is
-- safe to run again on an already-migrated database.

-- ---------- users ----------
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active   BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone        TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS address      TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS city         TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS country      TEXT DEFAULT 'Kenya';

-- ---------- categories ----------
ALTER TABLE categories ADD COLUMN IF NOT EXISTS kind         TEXT;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS tagline      TEXT;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS image_url    TEXT;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS sort_order   INTEGER NOT NULL DEFAULT 0;
UPDATE categories SET kind='physical', tagline='Gaming PCs, monitors, headsets and accessories', sort_order=4 WHERE slug='pc-accessories';
UPDATE categories SET kind='digital',  tagline='Official truck skins for every rig',              sort_order=1 WHERE slug='skins';
UPDATE categories SET kind='digital',  tagline='New roads, cities and scenery',                    sort_order=2 WHERE slug='maps';
UPDATE categories SET kind='physical', tagline='Truck mods, cabins and trailers',                  sort_order=3 WHERE slug='trucks';

-- ---------- products ----------
ALTER TABLE products ADD COLUMN IF NOT EXISTS slug        TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS status      TEXT NOT NULL DEFAULT 'published';
ALTER TABLE products ADD COLUMN IF NOT EXISTS badge       TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS stock       INTEGER;
ALTER TABLE products ADD COLUMN IF NOT EXISTS price       NUMERIC(12,2);
ALTER TABLE products ADD COLUMN IF NOT EXISTS file_url    TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS address    TEXT;
-- Backfill the canonical columns from the legacy ones.
UPDATE products SET price = price_kes WHERE price IS NULL;
UPDATE products SET status = 'published' WHERE status IS NULL;
UPDATE products SET stock = 0 WHERE stock IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS products_slug_idx ON products (slug) WHERE slug IS NOT NULL;
CREATE INDEX IF NOT EXISTS products_status_idx ON products (status);

-- ---------- reviews ----------
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS rating  INTEGER;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS comment TEXT;

-- ---------- orders ----------
ALTER TABLE orders ADD COLUMN IF NOT EXISTS total    NUMERIC(12,2);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS address  TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS notes    TEXT;
UPDATE orders SET total = total_kes WHERE total IS NULL;

-- ---------- order_items ----------
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS quantity    INTEGER;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS unit_price  NUMERIC(12,2);
UPDATE order_items SET unit_price = price_kes WHERE unit_price IS NULL;
UPDATE order_items SET quantity = 1 WHERE quantity IS NULL;

-- ---------- community tables ----------
CREATE TABLE IF NOT EXISTS convoys (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  route_from TEXT NOT NULL,
  route_to TEXT NOT NULL,
  distance_km INTEGER,
  duration_text TEXT,
  starts_on DATE NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS convoys_starts_idx ON convoys (starts_on);

CREATE TABLE IF NOT EXISTS convoy_members (
  convoy_id INTEGER NOT NULL REFERENCES convoys(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (convoy_id, user_id)
);

CREATE TABLE IF NOT EXISTS posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  caption TEXT NOT NULL,
  image_url TEXT,
  status TEXT NOT NULL DEFAULT 'published',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS posts_status_idx ON posts (status, created_at DESC);

CREATE TABLE IF NOT EXISTS post_likes (
  post_id UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS product_images (
  id SERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS contact_messages (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS wishlist (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);