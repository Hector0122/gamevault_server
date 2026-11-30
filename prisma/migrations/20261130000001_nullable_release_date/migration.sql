-- Juegos sin fecha en IGDB se guardaban como 1970-01-01 y la app mostraba
-- "Lanzamiento: 1970". Ahora la fecha es opcional.
ALTER TABLE "Game" ALTER COLUMN "releaseDate" DROP NOT NULL;
UPDATE "Game" SET "releaseDate" = NULL WHERE "releaseDate" = to_timestamp(0) AT TIME ZONE 'UTC';
