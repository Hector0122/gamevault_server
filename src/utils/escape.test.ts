import { describe, expect, it } from "vitest";
import { escapeLike } from "../services/game.service.js";
import { escapeApicalypse } from "../services/igdb.js";
import { isRecommendationCacheFresh } from "../controllers/game.controller.js";

describe("escapeApicalypse", () => {
  it("escapa comillas y backslash para que no se pueda cerrar el string", () => {
    expect(escapeApicalypse('Zelda "TOTK"')).toBe('Zelda \\"TOTK\\"');
    expect(escapeApicalypse("a\\b")).toBe("a\\\\b");
    expect(escapeApicalypse('"; fields *;')).toBe('\\"; fields *;');
  });
});

describe("escapeLike", () => {
  it("escapa los comodines de LIKE", () => {
    expect(escapeLike("100%")).toBe("100\\%");
    expect(escapeLike("a_b")).toBe("a\\_b");
    expect(escapeLike("Hades")).toBe("Hades");
  });
});

describe("isRecommendationCacheFresh", () => {
  const now = Date.UTC(2026, 10, 30, 12);
  const ago = (ms: number) => new Date(now - ms);
  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;

  it("ready vale 24 h", () => {
    expect(isRecommendationCacheFresh("ready", ago(23 * HOUR), now)).toBe(true);
    expect(isRecommendationCacheFresh("ready", ago(25 * HOUR), now)).toBe(false);
  });

  it("pending huérfano caduca a los 2 min", () => {
    expect(isRecommendationCacheFresh("pending", ago(30 * 1000), now)).toBe(true);
    expect(isRecommendationCacheFresh("pending", ago(3 * MIN), now)).toBe(false);
  });

  it("error nunca se sirve desde caché", () => {
    expect(isRecommendationCacheFresh("error", ago(1000), now)).toBe(false);
  });
});
