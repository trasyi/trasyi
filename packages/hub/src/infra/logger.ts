const levels = { debug: 10, info: 20, warn: 30, error: 40 } as const;
export type LogLevel = keyof typeof levels;

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

// ------------------------------------------------------------
// Structured JSON Lines logger. Never log tokens, coordinates, or passwords.
// ------------------------------------------------------------
export function createLogger(
  level: LogLevel = 'info',
  sink: (line: string) => void = (l) => console.log(l),
): Logger {
  const make =
    (name: LogLevel) =>
    (msg: string, fields: Record<string, unknown> = {}) => {
      if (levels[name] < levels[level]) return;
      sink(JSON.stringify({ ts: new Date().toISOString(), level: name, msg, ...fields }));
    };
  return { debug: make('debug'), info: make('info'), warn: make('warn'), error: make('error') };
}
