import { type Request, type Response, type NextFunction } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../services/game.service.js";
import { JWT_SECRET, JWT_REFRESH_SECRET } from "../config/env.js";

const registerSchema = z.object({
  email: z.email("Email inválido").max(254, "Email inválido"),
  password: z
    .string("Email y contraseña requeridos")
    .min(6, "La contraseña debe tener al menos 6 caracteres")
    // bcrypt trunca a 72 bytes; más allá de eso los caracteres extra no cuentan
    .max(72, "La contraseña no puede exceder 72 caracteres"),
});

// El login no re-valida formato/longitud: solo presencia, para no bloquear
// credenciales existentes que no cumplan reglas nuevas.
const loginSchema = z.object({
  email: z.string().min(1),
  password: z.string().min(1),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(1),
});

// En la BD solo se guarda el SHA-256 del refresh token, nunca el token.
function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

async function issueTokens(userId: string) {
  const token = jwt.sign({ userId }, JWT_SECRET, { expiresIn: "1h" });
  // jti hace único cada refresh token aunque se emitan dos en el mismo segundo.
  const refreshToken = jwt.sign({ userId }, JWT_REFRESH_SECRET, {
    expiresIn: "30d",
    jwtid: randomUUID()
  });
  await prisma.$transaction([
    // Limpieza de sesiones vencidas para que la tabla no crezca sin fin.
    prisma.refreshToken.deleteMany({
      where: { userId, expiresAt: { lt: new Date() } }
    }),
    prisma.refreshToken.create({
      data: {
        userId,
        tokenHash: hashRefreshToken(refreshToken),
        expiresAt: new Date(Date.now() + REFRESH_TTL_MS)
      }
    })
  ]);
  return { token, refreshToken };
}

export async function register(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0].message });
      return;
    }
    const { email, password } = parsed.data;

    const hashed = await bcrypt.hash(password, 10);
    let user;
    try {
      user = await prisma.user.create({ data: { email, password: hashed } });
    } catch (err) {
      // La restricción única cubre también dos registros simultáneos.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        res.status(409).json({ error: "El email ya está registrado" });
        return;
      }
      throw err;
    }

    const tokens = await issueTokens(user.id);
    res
      .status(201)
      .json({ ...tokens, user: { id: user.id, email: user.email } });
  } catch (err) {
    next(err);
  }
}

export async function login(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Email y contraseña requeridos" });
      return;
    }
    const { email, password } = parsed.data;

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      res.status(401).json({ error: "Credenciales inválidas" });
      return;
    }

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) {
      res.status(401).json({ error: "Credenciales inválidas" });
      return;
    }

    const tokens = await issueTokens(user.id);
    res.json({ ...tokens, user: { id: user.id, email: user.email } });
  } catch (err) {
    next(err);
  }
}

export async function refresh(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const parsed = refreshSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "refreshToken requerido" });
      return;
    }
    const { refreshToken: presented } = parsed.data;

    let userId: string;
    try {
      const decoded = jwt.verify(presented, JWT_REFRESH_SECRET) as {
        userId: string;
      };
      userId = decoded.userId;
    } catch {
      res.status(401).json({ error: "Refresh token inválido" });
      return;
    }

    // Rotación: el token presentado se borra (solo una vez: si dos requests
    // lo presentan a la vez, la segunda no borra nada y recibe 401).
    const { count } = await prisma.refreshToken.deleteMany({
      where: {
        userId,
        tokenHash: hashRefreshToken(presented),
        expiresAt: { gt: new Date() }
      }
    });
    const user =
      count === 1 ? await prisma.user.findUnique({ where: { id: userId } }) : null;
    if (!user) {
      res.status(401).json({ error: "Sesión inválida" });
      return;
    }

    const tokens = await issueTokens(userId);
    res.json({ ...tokens, user: { id: user.id, email: user.email } });
  } catch (err) {
    next(err);
  }
}

// Cierra solo la sesión de este dispositivo. Se identifica por el refresh
// token (que ya es secreto), así funciona aunque el access token haya vencido.
export async function logout(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const parsed = refreshSchema.safeParse(req.body);
    if (parsed.success) {
      await prisma.refreshToken.deleteMany({
        where: { tokenHash: hashRefreshToken(parsed.data.refreshToken) }
      });
    }
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
}
