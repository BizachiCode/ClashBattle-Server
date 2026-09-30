type LogLevel = "info" | "warn" | "error";

interface LogEntry {
  level: LogLevel;
  tag: string;
  msg: string;
  data?: unknown;
}

function formatEntry(entry: LogEntry): string {
  const ts = new Date().toISOString();
  const base = `${ts} [${entry.level.toUpperCase()}] [${entry.tag}] ${entry.msg}`;
  return entry.data !== undefined ? `${base} ${JSON.stringify(entry.data)}` : base;
}

export function createLogger(tag: string) {
  return {
    info(msg: string, data?: unknown) {
      console.log(formatEntry({ level: "info", tag, msg, data }));
    },
    warn(msg: string, data?: unknown) {
      console.warn(formatEntry({ level: "warn", tag, msg, data }));
    },
    error(msg: string, data?: unknown) {
      console.error(formatEntry({ level: "error", tag, msg, data }));
    },
  };
}
