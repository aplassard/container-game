// A small structured logger (JSON lines) that cannot print secrets (specs/README.md obligation 16,
// R-RULE-13, R-AUC-7):
//
// - fields are flat primitives only, so no state, view, event or choice object can be logged;
// - any field whose name looks secret (token, seed, prng, choice, bid, amount, cash, reason, key,
//   secret, password, authorization) is replaced by "[redacted]";
// - strings registered with `addSecret` (the seat tokens) are masked wherever they appear, in the
//   message and in every string field.
//
// The server logs ids, kinds and counts, never who timed out on a sealed bid (the human may read
// the server's output) and never a rejection reason (it can quote the submitter's cash).

export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";
export type LogValue = string | number | boolean | null;
export type LogFields = Readonly<Record<string, LogValue>>;

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

/** Field names whose values are never printed. */
const SECRET_KEY =
  /token|seed|prng|choice|bid|amount|cash|reason|key|secret|password|authori[sz]ation|cookie/i;

export const REDACTED = "[redacted]";

export interface LoggerOptions {
  level?: LogLevel;
  /** Where each finished line goes (without the newline). Default: stderr. */
  write?: (line: string) => void;
  /** Extra static fields on every line. */
  base?: LogFields;
}

export interface SecretAwareLogger extends Logger {
  /** Masks `secret` wherever it would appear in later lines. Ignores strings shorter than 8. */
  addSecret(secret: string): void;
}

export function createLogger(options: LoggerOptions = {}): SecretAwareLogger {
  const threshold = RANK[options.level ?? "info"];
  const write = options.write ?? ((line: string) => process.stderr.write(`${line}\n`));
  const secrets: string[] = [];
  const mask = (text: string): string => {
    let out = text;
    for (const s of secrets) out = out.split(s).join(REDACTED);
    return out;
  };
  const emit = (level: LogLevel, message: string, fields: LogFields | undefined): void => {
    if (RANK[level] < threshold) return;
    const line: Record<string, LogValue> = {
      time: new Date().toISOString(),
      level,
      msg: mask(message),
    };
    for (const [k, v] of Object.entries({ ...options.base, ...fields })) {
      if (k === "time" || k === "level" || k === "msg") continue;
      line[k] = sanitize(k, v, mask);
    }
    write(JSON.stringify(line));
  };
  return {
    debug: (m, f) => emit("debug", m, f),
    info: (m, f) => emit("info", m, f),
    warn: (m, f) => emit("warn", m, f),
    error: (m, f) => emit("error", m, f),
    addSecret: (secret) => {
      if (secret.length >= 8 && !secrets.includes(secret)) secrets.push(secret);
    },
  };
}

function sanitize(key: string, value: unknown, mask: (s: string) => string): LogValue {
  if (SECRET_KEY.test(key)) return REDACTED;
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "string") return mask(value);
  // Not reachable through the types; a stray object is never serialized.
  return REDACTED;
}

/** Logs nothing. The library default, and what tests use unless they capture lines. */
export const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};
