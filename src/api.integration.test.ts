// Integración contra una BD de PRUEBA real. Solo corre con TEST_DATABASE_URL
// (nunca usa DATABASE_URL, para no tocar producción por accidente):
//   docker run -d --name gamevault-test-db -e POSTGRES_PASSWORD=test \
//     -e POSTGRES_DB=gamevault_test -p 55432:5432 postgres:16-alpine
//   export TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/gamevault_test
//   DATABASE_URL=$TEST_DATABASE_URL pnpm prisma migrate deploy && pnpm test
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { PrismaClient } from "@prisma/client";

const TEST_DB = process.env.TEST_DATABASE_URL;

describe.skipIf(!TEST_DB)("API (integración)", () => {
  let server: Server;
  let base: string;
  let prisma: PrismaClient;

  // Cada request sale de una "IP" distinta salvo que se indique otra, para
  // que el rate limit de login no interfiera entre pruebas.
  let ipCounter = 0;
  async function call(
    path: string,
    opts: { method?: string; token?: string; body?: unknown; ip?: string } = {}
  ) {
    const res = await fetch(`${base}/api${path}`, {
      method: opts.method ?? "GET",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": opts.ip ?? `10.0.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`,
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {})
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* binario (xlsx) */
    }
    return { status: res.status, json, headers: res.headers };
  }

  async function newUser(email = `u${Date.now()}${Math.random()}@test.dev`) {
    const r = await call("/auth/register", {
      method: "POST",
      body: { email, password: "secreto123" }
    });
    expect(r.status).toBe(201);
    return { email, ...(r.json as { token: string; refreshToken: string }) };
  }

  async function newGame(title: string) {
    return prisma.game.create({
      data: {
        externalId: Math.floor(Math.random() * 1e9),
        title,
        description: "",
        coverUrl: "",
        releaseDate: null,
        platforms: ["PC"],
        genres: ["RPG"]
      }
    });
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    const { app } = await import("./app.js");
    ({ prisma } = await import("./services/game.service.js"));
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE "UserGame", "Game", "RefreshToken", "recommendation_cache", "User" CASCADE'
    );
  });

  afterAll(async () => {
    server?.close();
    await prisma?.$disconnect();
  });

  describe("biblioteca", () => {
    it("cambiar el estado conserva horas, notas, rating y prioridad", async () => {
      const { token } = await newUser();
      const game = await newGame("Hades");

      await call(`/games/${game.id}/status`, { method: "PATCH", token, body: { status: "PLAYING" } });
      await call(`/games/${game.id}/hours`, { method: "PATCH", token, body: { hoursPlayed: 40 } });
      await call(`/games/${game.id}/notes`, { method: "PATCH", token, body: { rating: 5, notes: "obra maestra" } });
      await call(`/games/${game.id}/priority`, { method: "PATCH", token, body: { priority: "HIGH" } });

      const before = (await call("/games", { token })).json.games[0];
      expect(before.startedAt).not.toBeNull();

      const r = await call(`/games/${game.id}/status`, { method: "PATCH", token, body: { status: "COMPLETED" } });
      expect(r.status).toBe(200);

      const after = (await call("/games", { token })).json.games[0];
      expect(after).toMatchObject({
        status: "COMPLETED",
        hoursPlayed: 40,
        rating: 5,
        notes: "obra maestra",
        priority: "HIGH",
        startedAt: before.startedAt
      });
      expect(after.completedAt).not.toBeNull();
    });

    it("guardar el mismo estado no cambia la fecha de completado", async () => {
      const { token } = await newUser();
      const game = await newGame("Celeste");
      await call(`/games/${game.id}/status`, { method: "PATCH", token, body: { status: "COMPLETED" } });
      const first = (await call("/games", { token })).json.games[0].completedAt;
      await call(`/games/${game.id}/status`, { method: "PATCH", token, body: { status: "COMPLETED" } });
      expect((await call("/games", { token })).json.games[0].completedAt).toBe(first);
    });

    it("borrar un juego lo quita de la biblioteca", async () => {
      const { token } = await newUser();
      const game = await newGame("Celeste");
      await call(`/games/${game.id}/status`, { method: "PATCH", token, body: { status: "OWNED" } });
      expect((await call(`/games/${game.id}`, { method: "DELETE", token })).status).toBe(200);
      expect((await call("/games", { token })).json.total).toBe(0);
    });

    it("un juego inexistente da 404 sin filtrar detalles internos", async () => {
      const { token } = await newUser();
      const r = await call("/games/no-existe/status", { method: "PATCH", token, body: { status: "OWNED" } });
      expect(r.status).toBe(404);
      expect(JSON.stringify(r.json)).not.toMatch(/prisma|constraint|foreign/i);
    });

    it("filtros inválidos dan 400, no 500", async () => {
      const { token } = await newUser();
      expect((await call("/games?status=FOO", { token })).status).toBe(400);
      expect((await call("/export?status=FOO", { token })).status).toBe(400);
      expect((await call("/games", { method: "POST", token, body: { externalId: "abc" } })).status).toBe(400);
    });

    it("la búsqueda escapa comodines y solo ve juegos del usuario", async () => {
      const a = await newUser();
      const b = await newUser();
      const pct = await newGame("100% Orange Juice");
      const other = await newGame("1000 Days");
      const foreign = await newGame("100% Ajeno");
      for (const g of [pct, other]) {
        await call(`/games/${g.id}/status`, { method: "PATCH", token: a.token, body: { status: "OWNED" } });
      }
      await call(`/games/${foreign.id}/status`, { method: "PATCH", token: b.token, body: { status: "OWNED" } });

      const r = await call(`/games?search=${encodeURIComponent("100%")}`, { token: a.token });
      expect(r.json.games.map((g: any) => g.game.title)).toEqual(["100% Orange Juice"]);
    });

    it("el export devuelve un xlsx", async () => {
      const { token } = await newUser();
      const game = await newGame("Hades");
      await call(`/games/${game.id}/status`, { method: "PATCH", token, body: { status: "OWNED" } });
      const r = await call("/export?status=OWNED", { token });
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toContain("spreadsheetml");
    });
  });

  describe("sesiones", () => {
    it("registrar el mismo email dos veces da 409", async () => {
      const { email } = await newUser();
      const r = await call("/auth/register", { method: "POST", body: { email, password: "secreto123" } });
      expect(r.status).toBe(409);
    });

    it("iniciar sesión en otro dispositivo no cierra la del primero", async () => {
      const phone = await newUser();
      const tablet = await call("/auth/login", {
        method: "POST",
        body: { email: phone.email, password: "secreto123" }
      });
      expect(tablet.status).toBe(200);

      const r = await call("/auth/refresh", { method: "POST", body: { refreshToken: phone.refreshToken } });
      expect(r.status).toBe(200);
      const r2 = await call("/auth/refresh", { method: "POST", body: { refreshToken: tablet.json.refreshToken } });
      expect(r2.status).toBe(200);
    });

    it("un refresh token rotado ya no sirve", async () => {
      const u = await newUser();
      expect((await call("/auth/refresh", { method: "POST", body: { refreshToken: u.refreshToken } })).status).toBe(200);
      expect((await call("/auth/refresh", { method: "POST", body: { refreshToken: u.refreshToken } })).status).toBe(401);
    });

    it("logout cierra solo el dispositivo que lo pide", async () => {
      const phone = await newUser();
      const tablet = (await call("/auth/login", { method: "POST", body: { email: phone.email, password: "secreto123" } })).json;

      // Sin access token a propósito: logout debe funcionar aunque haya vencido.
      await call("/auth/logout", { method: "POST", body: { refreshToken: phone.refreshToken } });

      expect((await call("/auth/refresh", { method: "POST", body: { refreshToken: phone.refreshToken } })).status).toBe(401);
      expect((await call("/auth/refresh", { method: "POST", body: { refreshToken: tablet.refreshToken } })).status).toBe(200);
    });

    it("el rate limit de login es por IP del cliente, no global", async () => {
      const { email } = await newUser();
      const bad = { email, password: "incorrecta" };
      for (let i = 0; i < 10; i++) {
        await call("/auth/login", { method: "POST", body: bad, ip: "203.0.113.1" });
      }
      expect((await call("/auth/login", { method: "POST", body: bad, ip: "203.0.113.1" })).status).toBe(429);
      expect((await call("/auth/login", { method: "POST", body: bad, ip: "203.0.113.2" })).status).toBe(401);
    });
  });

  describe("recomendaciones", () => {
    it("un pending huérfano se vuelve a generar en vez de quedarse atorado", async () => {
      const { token } = await newUser();
      const game = await newGame("Hades");
      await call(`/games/${game.id}/status`, { method: "PATCH", token, body: { status: "COMPLETED" } });
      const user = await prisma.user.findFirstOrThrow();
      await prisma.recommendationCache.create({
        data: {
          userId: user.id,
          data: { status: "pending", recommendations: [] },
          createdAt: new Date(Date.now() - 10 * 60 * 1000)
        }
      });

      const r = await call("/deals", { token });
      expect(r.status).toBe(202);
      const cache = await prisma.recommendationCache.findUniqueOrThrow({ where: { userId: user.id } });
      // Se volvió a marcar (createdAt nuevo): la generación se relanzó.
      expect(Date.now() - cache.createdAt.getTime()).toBeLessThan(60 * 1000);
    });
  });
});
