import express, { type Express } from "express";
import cors from "cors";
import helmet from "helmet";
import gameRoutes from "./routes/game.routes.js";
import authRoutes from "./routes/auth.routes.js";
import { errorHandler } from "./middleware/error.js";

export const app: Express = express();

// Railway mete un proxy delante: sin esto req.ip es la IP del proxy y el rate
// limit queda compartido entre TODOS los usuarios (10 logins/15 min globales).
app.set("trust proxy", 1);
app.use(helmet());
// La app RN ignora CORS; esto solo restringe a clientes web. Sin
// CORS_ORIGIN queda abierto, igual que antes.
app.use(
  cors(
    process.env.CORS_ORIGIN
      ? { origin: process.env.CORS_ORIGIN.split(",") }
      : undefined
  )
);
app.use(express.json());

app.use("/api", authRoutes);
app.use("/api", gameRoutes);

app.use(errorHandler);
