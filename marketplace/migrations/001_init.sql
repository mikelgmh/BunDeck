-- BunDeck Marketplace — esquema inicial (T2a).
-- Aplicacion idempotente al arrancar (ver src/repo-pg.ts): cada fichero se
-- aplica una sola vez y queda registrado en schema_migrations.
-- Sin emails ni contrasenas de usuario en esta fase: users/sessions solo
-- existen como esquema preparado para cuentas futuras (T3).

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY,
  provider      text NOT NULL,
  provider_id   text NOT NULL,
  username      text NOT NULL UNIQUE,
  display_name  text,
  avatar_url    text,
  role          text NOT NULL DEFAULT 'user',
  banned        bool NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  text NOT NULL,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS extensions (
  id             uuid PRIMARY KEY,
  slug           text NOT NULL UNIQUE,
  title          text NOT NULL,
  summary        text NOT NULL DEFAULT '',
  description    text NOT NULL DEFAULT '',
  category       text NOT NULL DEFAULT 'other',
  tags           jsonb NOT NULL DEFAULT '[]'::jsonb,
  images         jsonb NOT NULL DEFAULT '[]'::jsonb,
  logo           text,
  youtube_id     text,
  homepage       text,
  license        text,
  engine         text,
  os             jsonb NOT NULL DEFAULT '[]'::jsonb,
  permissions    jsonb NOT NULL DEFAULT '[]'::jsonb,
  dependencies   jsonb NOT NULL DEFAULT '[]'::jsonb,
  repo_url       text NOT NULL DEFAULT '',
  repo_host      text,
  repo_id        text,
  builtin        bool NOT NULL DEFAULT false,
  author_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  author_name    text,
  status         text NOT NULL DEFAULT 'pending',
  blocked_reason text,
  notice         text,
  notice_level   text NOT NULL DEFAULT 'info',
  downloads      int NOT NULL DEFAULT 0,
  likes          int NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS releases (
  id            uuid PRIMARY KEY,
  extension_id  uuid NOT NULL REFERENCES extensions(id) ON DELETE CASCADE,
  tag           text NOT NULL,
  version       text NOT NULL,
  sha           text,
  notes         text NOT NULL DEFAULT '',
  source_type   text NOT NULL DEFAULT 'git',
  source_url    text,
  sha256        text,
  published_at  timestamptz NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (extension_id, tag)
);

CREATE TABLE IF NOT EXISTS downloads_daily (
  extension_id uuid NOT NULL REFERENCES extensions(id) ON DELETE CASCADE,
  day          date NOT NULL,
  ip_hash      text NOT NULL,
  count        int NOT NULL DEFAULT 0,
  UNIQUE (extension_id, day, ip_hash)
);

CREATE TABLE IF NOT EXISTS settings (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);

CREATE INDEX IF NOT EXISTS extensions_status_category_idx ON extensions (status, category);
CREATE INDEX IF NOT EXISTS releases_extension_published_idx ON releases (extension_id, published_at DESC);
