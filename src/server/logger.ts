/** Minimal structured logger: one JSON object per line, levels filtered by LOG_LEVEL. */
export type Level = 'debug' | 'info' | 'warn' | 'error' | 'silent';
const RANK: Record<Level, number> = {debug: 10, info: 20, warn: 30, error: 40, silent: 99};

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

const SECRET = /key|token|secret|password|authorization|cookie|signature/i;
function redact(fields: Record<string, unknown>, withStack: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (SECRET.test(k)) out[k] = '[redacted]';
    else if (v instanceof Error) out[k] = {name: v.name, message: v.message, ...(withStack ? {stack: v.stack?.split('\n').slice(0, 8).join('\n')} : {})};
    else out[k] = v;
  }
  return out;
}

export function createLogger(level: Level = 'info', base: Record<string, unknown> = {}, write: (line: string, level: Level) => void = (line, l) => (l === 'error' || l === 'warn' ? process.stderr : process.stdout).write(line + '\n')): Logger {
  const emit = (l: Level, msg: string, fields: Record<string, unknown> = {}) => {
    if (RANK[l] < RANK[level]) return;
    write(JSON.stringify({time: new Date().toISOString(), level: l, msg, ...redact({...base, ...fields}, l === 'error' || level === 'debug')}), l);
  };
  return {
    debug: (m, f) => emit('debug', m, f), info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f), error: (m, f) => emit('error', m, f),
    child: fields => createLogger(level, {...base, ...fields}, write),
  };
}
