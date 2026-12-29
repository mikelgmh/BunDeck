-- T3: preview viva de ficha. preview_data guarda la accion/widget principal
-- derivado del manifest en el ultimo sync/seed (ver src/preview.ts).
ALTER TABLE extensions ADD COLUMN IF NOT EXISTS preview_data jsonb;
