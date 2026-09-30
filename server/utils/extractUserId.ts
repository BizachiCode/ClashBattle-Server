import { AuthService } from "../modules/Services/AuthService.js";
import { Request } from "express";

export function extractUserId(req: Request, authService: AuthService): number {
  const header = req.headers["authorization"];
  if (!header) throw new Error("NO_TOKEN");

  const [type, token] = header.split(" ");
  if (type !== "Bearer" || !token) throw new Error("NO_TOKEN");

  const payload = authService.verifyToken(token);
  if (!payload) throw new Error("INVALID_TOKEN");

  return payload.id;
}