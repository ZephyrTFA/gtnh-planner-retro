/** The small D1 surface used by the Worker, kept local so tests need no Cloudflare types package. */
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = unknown>(column?: string): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

export interface D1Database {
  prepare(query: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown[]>;
}
