import { Request, Response, NextFunction } from "express";
import { Prisma } from "@prisma/client";

export function errorHandler(
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction,
) {
  void _next;
  // P2003: FK a un juego que no existe; P2025: registro no encontrado.
  if (
    err instanceof Prisma.PrismaClientKnownRequestError &&
    (err.code === "P2003" || err.code === "P2025")
  ) {
    res.status(404).json({ error: "No encontrado" });
    return;
  }
  console.error("[Error]", err);
  // El detalle queda en el log; al cliente no se le mandan internals de Prisma.
  res.status(500).json({ error: "Error interno del servidor" });
}
