import "server-only";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { DatabaseProvider } from "./adapters/types";

/**
 * Applies the tenant schema (supabase/tenant/migrations/*.sql) to a dedicated
 * database. Each file runs in its own transaction together with its row in
 * cafeos_meta.schema_migrations, so a re-run skips applied files and a failed
 * file leaves nothing half-applied. Checksums detect edited migrations.
 *
 * Shared pool projects are migrated by CI with the Supabase CLI (docs/DEPLOYMENT.md).
 */
export type MigrationFile = { version: string; sql: string; checksum: string };

export const TENANT_MIGRATIONS_DIR = path.join(/*turbopackIgnore: true*/ process.cwd(), "supabase", "tenant", "migrations");

export async function loadTenantMigrations(dir = TENANT_MIGRATIONS_DIR): Promise<MigrationFile[]> {
  // Files are shipped via outputFileTracingIncludes (next.config.ts), so tracing is opted out here.
  const files = (await readdir(/*turbopackIgnore: true*/ dir)).filter((f) => /^\d+_[a-z0-9_]+\.sql$/.test(f)).sort();
  return Promise.all(
    files.map(async (f) => {
      const sql = await readFile(path.join(/*turbopackIgnore: true*/ dir, f), "utf8");
      return { version: f.replace(/\.sql$/, ""), sql, checksum: createHash("sha256").update(sql).digest("hex") };
    }),
  );
}

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;

export async function applyTenantMigrations(db: DatabaseProvider, ref: string, files: MigrationFile[]) {
  await db.runSql(ref, `
    create schema if not exists cafeos_meta;
    create table if not exists cafeos_meta.schema_migrations (
      version text primary key, checksum text not null, applied_at timestamptz not null default now());
    revoke all on schema cafeos_meta from public;`);
  const applied = await db.runSql<{ version: string; checksum: string }[]>(
    ref, "select version, checksum from cafeos_meta.schema_migrations order by version");
  const done = new Map((applied ?? []).map((r) => [r.version, r.checksum]));

  const ran: string[] = [];
  for (const f of files) {
    const existing = done.get(f.version);
    if (existing) {
      if (existing !== f.checksum) throw new Error(`migration ${f.version} was modified after being applied`);
      continue;
    }
    await db.runSql(ref, `begin;\n${f.sql}\n;insert into cafeos_meta.schema_migrations (version, checksum) values (${quote(f.version)}, ${quote(f.checksum)});\ncommit;`);
    ran.push(f.version);
  }
  return { applied: ran, latest: files.at(-1)?.version ?? null };
}
