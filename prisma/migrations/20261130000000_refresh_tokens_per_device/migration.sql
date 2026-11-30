-- CreateTable
CREATE TABLE "RefreshToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RefreshToken_tokenHash_key" ON "RefreshToken"("tokenHash");
CREATE INDEX "RefreshToken_userId_idx" ON "RefreshToken"("userId");

ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Conserva las sesiones vivas: el hash actual de cada usuario pasa a la tabla
-- nueva (vence a los 30 días, igual que el JWT), así nadie tiene que volver a
-- iniciar sesión por este deploy.
INSERT INTO "RefreshToken" ("id", "userId", "tokenHash", "expiresAt")
SELECT 'migrated-' || "id", "id", "refreshTokenHash", NOW() + INTERVAL '30 days'
FROM "User"
WHERE "refreshTokenHash" IS NOT NULL;

ALTER TABLE "User" DROP COLUMN "refreshTokenHash";
