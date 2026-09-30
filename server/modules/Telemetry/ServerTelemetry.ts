import { Request } from "express";
import { getTelemetryIngestionService } from "../Factories/TelemetryFactory.js";
import { RecordTelemetryEventInput } from "../Services/TelemetryService.js";

function readHeaderString(req: Request | undefined, key: string): string | null {
  if (!req) return null;
  const value = req.header(key);
  if (!value) return null;
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

function resolveClientVersion(req: Request | undefined): string | null {
  const fromHeader = readHeaderString(req, "x-client-version");
  if (fromHeader) return fromHeader;
  return readHeaderString(req, "x-app-version");
}

function resolvePlatform(req: Request | undefined): string | null {
  const fromHeader = readHeaderString(req, "x-client-platform");
  if (fromHeader) return fromHeader;

  const userAgent = readHeaderString(req, "user-agent");
  if (!userAgent) return null;

  if (/android/i.test(userAgent)) return "android";
  if (/iphone|ipad|ios/i.test(userAgent)) return "ios";
  if (/windows/i.test(userAgent)) return "windows";
  if (/macintosh|mac os/i.test(userAgent)) return "macos";
  return "unknown";
}

export function trackServerTelemetryEvent(
  input: RecordTelemetryEventInput,
  req?: Request,
): void {
  try {
    const telemetry = getTelemetryIngestionService();
    telemetry.enqueueEvent({
      ...input,
      anonymousId: input.anonymousId ?? readHeaderString(req, "x-anonymous-id"),
      sessionId: input.sessionId ?? readHeaderString(req, "x-session-id"),
      clientVersion: input.clientVersion ?? resolveClientVersion(req),
      platform: input.platform ?? resolvePlatform(req),
      payload: {
        ...(input.payload && typeof input.payload === "object"
          ? (input.payload as Record<string, unknown>)
          : {}),
        serverTs: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.warn("[ServerTelemetry] Failed to queue telemetry event:", error);
  }
}
