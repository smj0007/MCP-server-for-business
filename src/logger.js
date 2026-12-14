import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_DIR = path.resolve(__dirname, "..", "logs");
const LOG_FILE = path.join(LOG_DIR, "server.log");

function ensureLogDir() {
  if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
  }
}

function formatLine(entry) {
  return JSON.stringify(entry) + "\n";
}

export function createLogger(options = {}) {
  const service = options.service ?? "product-catalog-mcp";
  const minLevel = options.level ?? "info";
  const levels = { debug: 10, info: 20, warn: 30, error: 40 };
  const min = levels[minLevel] ?? 20;
  const canWriteFile = options.file !== false;

  function emit(level, message, meta = {}) {
    if ((levels[level] ?? 20) < min) return;
    const entry = {
      ts: new Date().toISOString(),
      level,
      service,
      msg: message,
      ...meta,
    };

    // MCP stdio servers must not write non-protocol data to stdout.
    // Use stderr for console visibility.
    const line = formatLine(entry);
    try {
      process.stderr.write(line);
    } catch {
      // ignore stderr write failures
    }

    if (canWriteFile) {
      try {
        ensureLogDir();
        fs.appendFileSync(LOG_FILE, line, "utf8");
      } catch {
        // Logging must never crash the server.
      }
    }
  }

  return {
    debug: (msg, meta) => emit("debug", msg, meta),
    info: (msg, meta) => emit("info", msg, meta),
    warn: (msg, meta) => emit("warn", msg, meta),
    error: (msg, meta) => emit("error", msg, meta),
    child(extra = {}) {
      return {
        debug: (msg, meta) => emit("debug", msg, { ...extra, ...meta }),
        info: (msg, meta) => emit("info", msg, { ...extra, ...meta }),
        warn: (msg, meta) => emit("warn", msg, { ...extra, ...meta }),
        error: (msg, meta) => emit("error", msg, { ...extra, ...meta }),
      };
    },
  };
}
