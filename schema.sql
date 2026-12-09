
-- Hamza Gaming Community schema
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer', -- customer, seller_gear, seller_skins, seller_maps, seller_trucks, admin
  storage_used_bytes BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS categories (
  id SERIAL PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL
);
INSERT INTO categories (slug, name) VALUES
  ('pc-accessories','PC Accessories'),
  ('skins','Truck Skins'),
  ('maps','Maps & Roads'),
  ('trucks','Trucks')
ON CONFLICT (slug) DO NOTHING;

CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  seller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  price_kes NUMERIC(12,2) NOT NULL,
  discount_pct INTEGER NOT NULL DEFAULT 0,
  image_url TEXT,
  file_path TEXT,        -- the downloadable mod/skin/map file
  file_size_bytes BIGINT NOT NULL DEFAULT 0,
  file_original_name TEXT,
  tags TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS reviews (
  id SERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recommend BOOLEAN NOT NULL,
  body TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(product_id, user_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  total_kes NUMERIC(12,2) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_items (
  id SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  price_kes NUMERIC(12,2) NOT NULL,
  file_path TEXT
);

-- M-Pesa payment tracking (safe to run again)
ALTER TABLE orders ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'paid';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS checkout_request_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS merchant_request_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS mpesa_receipt TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS status_note TEXT;
CREATE INDEX IF NOT EXISTS orders_checkout_idx ON orders (checkout_request_id);
