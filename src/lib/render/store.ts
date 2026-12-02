/**
 * Where generated renderings are kept.
 *
 * Same two-backend pattern as the zoning cache: Postgres on the deployed app
 * (so a shared link shows the same pictures), a local folder when running on
 * a laptop. Images are stored as base64 JPEG — a few hundred KB each — which
 * is fine at this scale; move them to object storage if the gallery grows
 * into the thousands.
 */

import { getSql, type Sql } from "@/lib/research/store";
import type { RenderMeta, RenderRecord } from "./types";

export interface RenderStore {
  readonly backend: "postgres" | "file" | "memory";
  put(record: RenderRecord): Promise<void>;
  get(id: string): Promise<RenderRecord | null>;
  /** Newest first, without the image bytes. */
  listByProperty(propertyKey: string, limit?: number): Promise<RenderMeta[]>;
  /** Images generated since `since` — drives the daily cap. */
  countSince(since: Date): Promise<number>;
}

export const RENDER_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS renders (
     id           text PRIMARY KEY,
     property_key text NOT NULL,
     view         text NOT NULL,
     model        text,
     quality      text,
     size         text,
     design_hash  text,
     cost_usd     numeric(8,3),
     mime         text NOT NULL,
     brief        text,
     image_b64    text NOT NULL,
     created_at   timestamptz NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS renders_property_created ON renders (property_key, created_at DESC)`,
];

const META_COLS = "id, property_key, view, model, quality, size, design_hash, cost_usd, mime, created_at";

function iso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();
}

function rowToMeta(r: Record<string, unknown>): RenderMeta {
  return {
    id: String(r.id),
    propertyKey: String(r.property_key),
    view: String(r.view) as RenderMeta["view"],
    model: String(r.model ?? ""),
    quality: String(r.quality ?? ""),
    size: String(r.size ?? ""),
    designHash: String(r.design_hash ?? ""),
    costUsd: r.cost_usd === null || r.cost_usd === undefined ? null : Number(r.cost_usd),
    mime: String(r.mime),
    createdAt: iso(r.created_at),
  };
}

export class PostgresRenderStore implements RenderStore {
  readonly backend = "postgres" as const;
  private ready: Promise<void> | null = null;

  constructor(private readonly sql: Sql) {}

  private ensure(): Promise<void> {
    if (!this.ready) {
      this.ready = (async () => {
        for (const stmt of RENDER_SCHEMA_SQL) await this.sql(stmt);
      })().catch((e) => {
        this.ready = null;
        throw e;
      });
    }
    return this.ready;
  }

  async put(r: RenderRecord): Promise<void> {
    await this.ensure();
    await this.sql(
      `INSERT INTO renders (id, property_key, view, model, quality, size, design_hash, cost_usd, mime, brief, image_b64, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::timestamptz)`,
      [r.id, r.propertyKey, r.view, r.model, r.quality, r.size, r.designHash, r.costUsd, r.mime, r.brief, r.imageB64, r.createdAt],
    );
  }

  async get(id: string): Promise<RenderRecord | null> {
    await this.ensure();
    const rows = await this.sql(`SELECT ${META_COLS}, brief, image_b64 FROM renders WHERE id = $1`, [id]);
    if (!rows[0]) return null;
    return { ...rowToMeta(rows[0]), brief: String(rows[0].brief ?? ""), imageB64: String(rows[0].image_b64) };
  }

  async listByProperty(propertyKey: string, limit = 40): Promise<RenderMeta[]> {
    await this.ensure();
    const rows = await this.sql(
      `SELECT ${META_COLS} FROM renders WHERE property_key = $1 ORDER BY created_at DESC LIMIT $2`,
      [propertyKey, limit],
    );
    return rows.map(rowToMeta);
  }

  async countSince(since: Date): Promise<number> {
    await this.ensure();
    const rows = await this.sql(`SELECT count(*)::int AS n FROM renders WHERE created_at > $1::timestamptz`, [since.toISOString()]);
    return Number(rows[0]?.n ?? 0);
  }
}

export class MemoryRenderStore implements RenderStore {
  backend: "file" | "memory" = "memory";
  protected records = new Map<string, RenderRecord>();
  protected load(): void {}
  protected persist(r: RenderRecord): void {
    void r; // memory store keeps nothing on disk
  }

  async put(r: RenderRecord) {
    this.load();
    this.records.set(r.id, r);
    this.persist(r);
  }

  async get(id: string) {
    this.load();
    return this.records.get(id) ?? null;
  }

  async listByProperty(propertyKey: string, limit = 40) {
    this.load();
    return [...this.records.values()]
      .filter((r) => r.propertyKey === propertyKey)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((r): RenderMeta => ({
        id: r.id,
        propertyKey: r.propertyKey,
        view: r.view,
        model: r.model,
        quality: r.quality,
        size: r.size,
        createdAt: r.createdAt,
        designHash: r.designHash,
        costUsd: r.costUsd,
        mime: r.mime,
      }));
  }

  async countSince(since: Date) {
    this.load();
    return [...this.records.values()].filter((r) => Date.parse(r.createdAt) > since.getTime()).length;
  }
}

/** One JSON file per render in a local folder. */
export class FileRenderStore extends MemoryRenderStore {
  private loaded = false;

  constructor(
    private readonly dir: string,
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
      if (!this.fs.existsSync(this.dir)) return;
      for (const f of this.fs.readdirSync(this.dir)) {
        if (!f.endsWith(".json")) continue;
        const r = JSON.parse(this.fs.readFileSync(this.path.join(this.dir, f), "utf8")) as RenderRecord;
        if (r?.id) this.records.set(r.id, r);
      }
    } catch (e) {
      console.warn("[render] could not read local renders:", (e as Error).message);
    }
  }

  protected persist(r: RenderRecord): void {
    try {
      this.fs.mkdirSync(this.dir, { recursive: true });
      this.fs.writeFileSync(this.path.join(this.dir, `${r.id}.json`), JSON.stringify(r));
    } catch (e) {
      this.backend = "memory";
      console.warn("[render] renders folder not writable, keeping in memory only:", (e as Error).message);
    }
  }
}

let singleton: RenderStore | null = null;

export async function getRenderStore(): Promise<RenderStore> {
  if (singleton) return singleton;
  const sql = await getSql();
  if (sql) {
    singleton = new PostgresRenderStore(sql);
  } else {
    const fs = await import("node:fs");
    const path = await import("node:path");
    singleton = new FileRenderStore(path.join(process.cwd(), ".research-cache", "renders"), fs, path);
  }
  return singleton;
}

/** Tests only. */
export function __setRenderStoreForTests(store: RenderStore | null): void {
  singleton = store;
}
