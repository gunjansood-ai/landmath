/**
 * Where researched zoning rules are kept.
 *
 * Two backends behind one interface:
 *   • Postgres (Neon, via DATABASE_URL) — the shared cache every user of the
 *     deployed app reads and writes. This is what makes the app faster the
 *     more it's used.
 *   • A local JSON file (.research-cache/) — used when DATABASE_URL isn't
 *     set, i.e. when running on a laptop. Falls back to memory-only when the
 *     filesystem is read-only.
 *
 * The SQL is written against a tiny `Sql` function type so the exact same
 * statements run on Neon in production and on an in-process Postgres in the
 * tests (store.test).
 */

import type { ZoningRecord } from "./types";

/** Minutes a research run "holds" a district so two visitors don't both pay for it. */
export const PENDING_WINDOW_MIN = 6;

export interface RunMeta {
  ok: boolean;
  searches?: number;
  inputTokens?: number;
  outputTokens?: number;
  /** Rough list-price cost of the run, US dollars. */
  costUsd?: number;
  error?: string;
}

export interface ResearchStore {
  readonly backend: "postgres" | "file" | "memory";
  get(key: string): Promise<ZoningRecord | null>;
  put(record: ZoningRecord): Promise<void>;
  /** Claim a research run. Returns a run id, or null when one is already in flight. */
  beginRun(key: string, now?: Date): Promise<number | null>;
  endRun(runId: number, meta: RunMeta, now?: Date): Promise<void>;
  isPending(key: string, now?: Date): Promise<boolean>;
  /** Research runs started since `since` — drives the daily spend cap. */
  runsSince(since: Date): Promise<number>;
  /** Estimated research spend since `since`, US dollars. */
  costSince(since: Date): Promise<number>;
  /** Lightweight listing for the health/admin endpoint. */
  list(limit?: number): Promise<Array<Pick<ZoningRecord, "key" | "tier" | "fetchedAt" | "origin">>>;
}

// ─── Postgres ────────────────────────────────────────────────────────────────

export type Sql = (text: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>>;

export const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS research_cache (
     key        text PRIMARY KEY,
     kind       text NOT NULL DEFAULT 'zoning',
     state      text,
     city       text,
     zone       text,
     tier       text,
     origin     text,
     data       jsonb NOT NULL,
     fetched_at timestamptz,
     updated_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS research_runs (
     id            bigserial PRIMARY KEY,
     key           text NOT NULL,
     started_at    timestamptz NOT NULL,
     finished_at   timestamptz,
     ok            boolean,
     searches      integer,
     input_tokens  integer,
     output_tokens integer,
     est_cost_usd  numeric(8,2),
     error         text
   )`,
  `CREATE INDEX IF NOT EXISTS research_runs_key_started ON research_runs (key, started_at DESC)`,
];

function parseData(v: unknown): ZoningRecord {
  return (typeof v === "string" ? JSON.parse(v) : v) as ZoningRecord;
}

export class PostgresStore implements ResearchStore {
  readonly backend = "postgres" as const;
  private ready: Promise<void> | null = null;

  constructor(private readonly sql: Sql) {}

  private ensure(): Promise<void> {
    if (!this.ready) {
      this.ready = (async () => {
        for (const stmt of SCHEMA_SQL) await this.sql(stmt);
      })().catch((e) => {
        this.ready = null; // let the next call retry
        throw e;
      });
    }
    return this.ready;
  }

  async get(key: string): Promise<ZoningRecord | null> {
    await this.ensure();
    const rows = await this.sql(`SELECT data FROM research_cache WHERE key = $1`, [key]);
    return rows[0] ? parseData(rows[0].data) : null;
  }

  async put(record: ZoningRecord): Promise<void> {
    await this.ensure();
    await this.sql(
      `INSERT INTO research_cache (key, kind, state, city, zone, tier, origin, data, fetched_at, updated_at)
       VALUES ($1, 'zoning', $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz, now())
       ON CONFLICT (key) DO UPDATE SET
         state = EXCLUDED.state, city = EXCLUDED.city, zone = EXCLUDED.zone,
         tier = EXCLUDED.tier, origin = EXCLUDED.origin, data = EXCLUDED.data,
         fetched_at = EXCLUDED.fetched_at, updated_at = now()`,
      [
        record.key,
        record.state,
        record.city,
        record.zone,
        record.tier,
        record.origin,
        JSON.stringify(record),
        record.fetchedAt,
      ],
    );
  }

  async beginRun(key: string, now: Date = new Date()): Promise<number | null> {
    await this.ensure();
    const rows = await this.sql(
      `INSERT INTO research_runs (key, started_at)
       SELECT $1, $2::timestamptz
       WHERE NOT EXISTS (
         SELECT 1 FROM research_runs
         WHERE key = $1 AND finished_at IS NULL
           AND started_at > $2::timestamptz - ($3 || ' minutes')::interval
       )
       RETURNING id`,
      [key, now.toISOString(), String(PENDING_WINDOW_MIN)],
    );
    return rows[0] ? Number(rows[0].id) : null;
  }

  async endRun(runId: number, meta: RunMeta, now: Date = new Date()): Promise<void> {
    await this.ensure();
    await this.sql(
      `UPDATE research_runs
       SET finished_at = $2::timestamptz, ok = $3, searches = $4,
           input_tokens = $5, output_tokens = $6, error = $7, est_cost_usd = $8
       WHERE id = $1`,
      [
        runId,
        now.toISOString(),
        meta.ok,
        meta.searches ?? null,
        meta.inputTokens ?? null,
        meta.outputTokens ?? null,
        meta.error ? meta.error.slice(0, 500) : null,
        meta.costUsd ?? null,
      ],
    );
  }

  async isPending(key: string, now: Date = new Date()): Promise<boolean> {
    await this.ensure();
    const rows = await this.sql(
      `SELECT 1 AS x FROM research_runs
       WHERE key = $1 AND finished_at IS NULL
         AND started_at > $2::timestamptz - ($3 || ' minutes')::interval
       LIMIT 1`,
      [key, now.toISOString(), String(PENDING_WINDOW_MIN)],
    );
    return rows.length > 0;
  }

  async runsSince(since: Date): Promise<number> {
    await this.ensure();
    const rows = await this.sql(
      `SELECT count(*)::int AS n FROM research_runs WHERE started_at > $1::timestamptz`,
      [since.toISOString()],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async costSince(since: Date): Promise<number> {
    await this.ensure();
    const rows = await this.sql(
      `SELECT coalesce(sum(est_cost_usd), 0)::float8 AS usd FROM research_runs WHERE started_at > $1::timestamptz`,
      [since.toISOString()],
    );
    return Number(rows[0]?.usd ?? 0);
  }

  async list(limit = 200) {
    await this.ensure();
    const rows = await this.sql(
      `SELECT key, tier, origin, fetched_at FROM research_cache ORDER BY updated_at DESC LIMIT $1`,
      [limit],
    );
    return rows.map((r) => ({
      key: String(r.key),
      tier: r.tier as ZoningRecord["tier"],
      origin: r.origin as ZoningRecord["origin"],
      fetchedAt: r.fetched_at instanceof Date ? r.fetched_at.toISOString() : String(r.fetched_at),
    }));
  }
}

// ─── Memory / file ───────────────────────────────────────────────────────────

interface RunRow {
  id: number;
  key: string;
  startedAt: string;
  finishedAt?: string;
  ok?: boolean;
  costUsd?: number;
}

interface Snapshot {
  records: Record<string, ZoningRecord>;
  runs: RunRow[];
}

export class MemoryStore implements ResearchStore {
  backend: "file" | "memory" = "memory";
  protected state: Snapshot = { records: {}, runs: [] };

  // Hooks the file store overrides.
  protected load(): void {}
  protected save(): void {}

  async get(key: string) {
    this.load();
    return this.state.records[key] ?? null;
  }

  async put(record: ZoningRecord) {
    this.load();
    this.state.records[record.key] = record;
    this.save();
  }

  private pendingRun(key: string, now: Date): RunRow | undefined {
    const cutoff = now.getTime() - PENDING_WINDOW_MIN * 60_000;
    return this.state.runs.find(
      (r) => r.key === key && !r.finishedAt && Date.parse(r.startedAt) > cutoff,
    );
  }

  async beginRun(key: string, now: Date = new Date()) {
    this.load();
    if (this.pendingRun(key, now)) return null;
    const id = (this.state.runs.at(-1)?.id ?? 0) + 1;
    this.state.runs.push({ id, key, startedAt: now.toISOString() });
    // Keep the log from growing without bound on a dev machine.
    if (this.state.runs.length > 500) this.state.runs = this.state.runs.slice(-500);
    this.save();
    return id;
  }

  async endRun(runId: number, meta: RunMeta, now: Date = new Date()) {
    this.load();
    const row = this.state.runs.find((r) => r.id === runId);
    if (row) {
      row.finishedAt = now.toISOString();
      row.ok = meta.ok;
      row.costUsd = meta.costUsd;
      this.save();
    }
  }

  async isPending(key: string, now: Date = new Date()) {
    this.load();
    return Boolean(this.pendingRun(key, now));
  }

  async runsSince(since: Date) {
    this.load();
    return this.state.runs.filter((r) => Date.parse(r.startedAt) > since.getTime()).length;
  }

  async costSince(since: Date) {
    this.load();
    const usd = this.state.runs
      .filter((r) => Date.parse(r.startedAt) > since.getTime())
      .reduce((a, r) => a + (r.costUsd ?? 0), 0);
    return Math.round(usd * 100) / 100;
  }

  async list(limit = 200) {
    this.load();
    return Object.values(this.state.records)
      .slice(0, limit)
      .map((r) => ({ key: r.key, tier: r.tier, origin: r.origin, fetchedAt: r.fetchedAt }));
  }
}

/** JSON file on disk. Degrades to memory-only if the disk can't be written. */
export class FileStore extends MemoryStore {
  private loaded = false;
  private writable = true;

  constructor(
    private readonly filePath: string,
    private readonly fs: typeof import("node:fs"),
    private readonly path: typeof import("node:path"),
  ) {
    super();
    this.backend = "file";
  }

  protected load(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (this.fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(this.fs.readFileSync(this.filePath, "utf8")) as Partial<Snapshot>;
        this.state = { records: parsed.records ?? {}, runs: parsed.runs ?? [] };
      }
    } catch (e) {
      console.warn("[research] could not read cache file, starting empty:", (e as Error).message);
    }
  }

  protected save(): void {
    if (!this.writable) return;
    try {
      this.fs.mkdirSync(this.path.dirname(this.filePath), { recursive: true });
      this.fs.writeFileSync(this.filePath, JSON.stringify(this.state, null, 1));
    } catch (e) {
      this.writable = false;
      this.backend = "memory";
      console.warn("[research] cache file not writable, using memory only:", (e as Error).message);
    }
  }
}

// ─── Selection ───────────────────────────────────────────────────────────────

let singleton: ResearchStore | null = null;

export function databaseUrl(): string | undefined {
  return process.env.DATABASE_URL || process.env.POSTGRES_URL || undefined;
}

let sqlSingleton: Sql | null | undefined;

/** A query function for the app's Postgres database, or null when none is configured. */
export async function getSql(): Promise<Sql | null> {
  if (sqlSingleton !== undefined) return sqlSingleton;
  const url = databaseUrl();
  if (!url) return (sqlSingleton = null);
  const { neon } = await import("@neondatabase/serverless");
  const client = neon(url);
  sqlSingleton = async (text, params = []) =>
    (await client.query(text, params)) as Array<Record<string, unknown>>;
  return sqlSingleton;
}

/** The store for this process: Postgres when configured, otherwise a local file. */
export async function getStore(): Promise<ResearchStore> {
  if (singleton) return singleton;
  const sql = await getSql();
  if (sql) {
    singleton = new PostgresStore(sql);
  } else {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const file = path.join(process.cwd(), ".research-cache", "zoning.json");
    singleton = new FileStore(file, fs, path);
  }
  return singleton;
}

/** Tests only. */
export function __setStoreForTests(store: ResearchStore | null): void {
  singleton = store;
}
