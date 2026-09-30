import crypto from "crypto";
import { env } from "../config.js";

const ADMIN_API_KEY = env.ADMIN_API_KEY;

export function validateAdminKey(key: string | undefined): boolean {
  if (!key || !ADMIN_API_KEY) return false;

  const received = Buffer.from(key);
  const expected = Buffer.from(ADMIN_API_KEY);
  if (received.length !== expected.length) return false;

  return crypto.timingSafeEqual(received, expected);
}
