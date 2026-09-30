import { Request } from "express";

export function extractToken(req: Request): string | null {
  const authHeader = req.headers["authorization"] || "";

  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    return authHeader.substring(7);
  }

  if (req.headers["x-auth-token"]) {
    return String(req.headers["x-auth-token"]);
  }

  // Query parameter token extraction removed for security:
  // tokens in URLs get logged in server logs, browser history, and proxies.

  return null;
}