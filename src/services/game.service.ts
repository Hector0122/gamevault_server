import { Prisma, PrismaClient, type GameStatus, type Priority } from "@prisma/client";
import { searchGames, getGameById } from "./igdb.js";

const prisma = new PrismaClient();

export { prisma };

export async function searchExternalGames(query: string, offset = 0) {
  return searchGames(query, offset);
}

export async function addGameToCollection(externalId: number) {
  const existing = await prisma.game.findUnique({ where: { externalId } });
  if (existing) {
    return existing;
  }

  const igdbGame = await getGameById(externalId);
  if (!igdbGame) {
    throw new Error(`Game with ID ${externalId} not found on IGDB`);
  }

  const ttb = igdbGame.time_to_beat;

  return prisma.game.create({
    data: {
      externalId: igdbGame.id,
      title: igdbGame.name,
      description: igdbGame.summary ?? "",
      coverUrl: igdbGame.cover?.url
        ? `https:${igdbGame.cover.url.replace("t_thumb", "t_cover_big")}`
        : "",
      releaseDate: igdbGame.first_release_date
        ? new Date(igdbGame.first_release_date * 1000)
        : null,
      platforms: igdbGame.platforms?.map((p) => p.name) ?? [],
      genres: igdbGame.genres?.map((g) => g.name) ?? [],
      timeToBeatHastly: ttb?.hastily ? Math.round(ttb.hastily / 60) : null,
      timeToBeatNormally: ttb?.normally ? Math.round(ttb.normally / 60) : null,
      timeToBeatCompletely: ttb?.completely
        ? Math.round(ttb.completely / 60)
        : null
    }
  });
}

export type LibraryFilters = {
  search?: string;
  status?: GameStatus;
  platform?: string;
  genre?: string;
  sort?: "recent" | "title" | "hours" | "rating";
};

// `\`, `%` y `_` son comodines de LIKE: sin escaparlos, buscar "100%" o
// "_" trae juegos que no coinciden.
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

// Misma consulta para la lista paginada y para el Excel, así el export
// siempre coincide con lo que se ve en pantalla.
async function buildLibraryQuery(userId: string, options: LibraryFilters = {}) {
  const gameFilter: Prisma.GameWhereInput = {};

  if (options.search) {
    const searchPattern = `%${escapeLike(options.search)}%`;
    const matchingGames = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT g.id FROM "Game" g
      JOIN "UserGame" ug ON ug."gameId" = g.id
      WHERE ug."userId" = ${userId}
        AND unaccent(g.title) ILIKE unaccent(${searchPattern})
    `;
    gameFilter.id = { in: matchingGames.map((g) => g.id) };
  }
  if (options.platform) gameFilter.platforms = { has: options.platform };
  if (options.genre) gameFilter.genres = { has: options.genre };

  const where: Prisma.UserGameWhereInput = { userId };
  if (options.status) where.status = options.status;
  if (Object.keys(gameFilter).length > 0) where.game = gameFilter;

  const orderBy: Prisma.UserGameOrderByWithRelationInput =
    options.sort === "title"
      ? { game: { title: "asc" } }
      : options.sort === "hours"
        ? { hoursPlayed: { sort: "desc", nulls: "last" } }
        : options.sort === "rating"
          ? { rating: { sort: "desc", nulls: "last" } }
          : { updatedAt: "desc" };

  return { where, orderBy };
}

export async function getUserGames(
  userId: string,
  options: LibraryFilters & { page?: number; limit?: number } = {}
) {
  const page = options.page ?? 1;
  const limit = options.limit ?? 50;
  const { where, orderBy } = await buildLibraryQuery(userId, options);

  const [games, total] = await Promise.all([
    prisma.userGame.findMany({
      where,
      include: { game: true },
      orderBy,
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.userGame.count({ where }),
  ]);

  return { games, total, page, limit };
}

// Solo cambia el estado: horas, notas, rating y prioridad se conservan.
// (Antes se borraba la fila y se creaba otra vacía.)
export async function updateGameStatus(
  userId: string,
  gameId: string,
  status: GameStatus
) {
  const now = new Date();
  const existing = await prisma.userGame.findUnique({
    where: { userId_gameId: { userId, gameId } }
  });

  if (!existing) {
    await prisma.userGame.create({
      data: {
        userId,
        gameId,
        status,
        startedAt: status === "PLAYING" ? now : undefined,
        completedAt: status === "COMPLETED" ? now : undefined
      }
    });
    return;
  }
  if (existing.status === status) return;

  await prisma.userGame.update({
    where: { id: existing.id },
    data: {
      status,
      startedAt: existing.startedAt ?? (status === "PLAYING" ? now : undefined),
      completedAt: status === "COMPLETED" ? now : undefined
    }
  });
}

export async function updateGameHours(
  userId: string,
  gameId: string,
  hoursPlayed: number
) {
  return prisma.userGame.updateMany({
    where: { userId, gameId },
    data: { hoursPlayed }
  });
}

export async function updateGameNotes(
  userId: string,
  gameId: string,
  data: { rating?: number | null; notes?: string | null }
) {
  return prisma.userGame.updateMany({
    where: { userId, gameId },
    data
  });
}

export async function removeGame(userId: string, gameId: string) {
  return prisma.userGame.deleteMany({ where: { userId, gameId } });
}

export async function updateGamePriority(
  userId: string,
  gameId: string,
  priority: Priority | null
) {
  return prisma.userGame.updateMany({
    where: { userId, gameId },
    data: { priority }
  });
}

export async function getDashboard(userId: string) {
  const [total, byStatus, backlog] = await Promise.all([
    prisma.userGame.count({ where: { userId } }),
    prisma.userGame.groupBy({
      by: ["status"],
      where: { userId },
      _count: true
    }),
    prisma.userGame.findMany({
      where: {
        userId,
        status: { in: ["WISHLIST", "OWNED", "PLAYING"] },
        game: { timeToBeatNormally: { not: null } }
      },
      select: { game: { select: { timeToBeatNormally: true } } }
    })
  ]);

  const stats: Record<string, number> = {
    WISHLIST: 0,
    OWNED: 0,
    PLAYING: 0,
    COMPLETED: 0,
    DROPPED: 0
  };

  for (const entry of byStatus) {
    stats[entry.status] = entry._count;
  }

  const estimatedHoursRemaining = backlog.reduce(
    (sum, ug) => sum + (ug.game.timeToBeatNormally ?? 0),
    0
  );

  return {
    total,
    ...stats,
    estimatedHoursRemaining:
      Math.round((estimatedHoursRemaining / 60) * 10) / 10
  };
}

export async function exportUserGames(userId: string, options?: LibraryFilters) {
  const { where, orderBy } = await buildLibraryQuery(userId, options);
  return prisma.userGame.findMany({ where, include: { game: true }, orderBy });
}

export async function getAllUserGameTitles(userId: string): Promise<string[]> {
  const rows = await prisma.userGame.findMany({
    where: { userId },
    select: { game: { select: { title: true } } }
  });
  return rows.map((r) => r.game.title);
}

export async function getCompletedGames(userId: string) {
  return prisma.userGame.findMany({
    where: { userId, status: "COMPLETED" },
    include: { game: { select: { title: true, genres: true } } },
    orderBy: { updatedAt: "desc" }
  });
}

export async function getWishlistGames(userId: string) {
  return prisma.userGame.findMany({
    where: { userId, status: "WISHLIST" },
    include: {
      game: { select: { title: true, coverUrl: true, genres: true } }
    },
    orderBy: { updatedAt: "desc" }
  });
}

export async function getUserGameFacets(userId: string) {
  // Distinct sobre toda la biblioteca del usuario, no solo la página cargada
  // en el cliente — las opciones de filtro deben reflejar todos los juegos,
  // no solo los que ya llegaron por paginación.
  const [platformRows, genreRows] = await Promise.all([
    prisma.$queryRaw<Array<{ value: string }>>`
      SELECT DISTINCT unnest(g.platforms) AS value
      FROM "Game" g
      JOIN "UserGame" ug ON ug."gameId" = g.id
      WHERE ug."userId" = ${userId}
      ORDER BY value
    `,
    prisma.$queryRaw<Array<{ value: string }>>`
      SELECT DISTINCT unnest(g.genres) AS value
      FROM "Game" g
      JOIN "UserGame" ug ON ug."gameId" = g.id
      WHERE ug."userId" = ${userId}
      ORDER BY value
    `,
  ]);

  return {
    platforms: platformRows.map((r) => r.value),
    genres: genreRows.map((r) => r.value),
  };
}

export async function getUserGameExternalIds(userId: string) {
  const rows = await prisma.userGame.findMany({
    where: { userId },
    select: { game: { select: { externalId: true } } }
  });
  return rows.map((r) => r.game.externalId);
}
