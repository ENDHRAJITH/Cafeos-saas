#!/usr/bin/env node
// Sets up one shop (a single business with any number of branches) in its own
// Supabase project, for a single-shop deployment on Vercel:
//
//   1. applies supabase/tenant/migrations (only the ones not applied yet)
//   2. creates the business with every feature and no plan limits
//   3. invites the owner by email (Supabase sends a set-password link)
//   4. prints the environment variables to add to the shop's Vercel project
//
// Safe to run again: finished steps are skipped, and new migrations from a
// CafeOS update are applied. Run it from your own computer:
//
//   npm run setup-shop                                  (asks for each value)
//   node --env-file=myshop.shop.env scripts/setup-shop.mjs
//
// Values (environment variables, or typed when asked):
//   SHOP_DB_URL            Supabase > Connect > Session pooler connection string (with password)
//   SHOP_SUPABASE_URL      https://<project-ref>.supabase.co
//   SHOP_SERVICE_ROLE_KEY  Supabase > Project Settings > API Keys > service_role
//   SHOP_NAME              e.g. "Mocha Cafe"
//   SHOP_SLUG              optional; made from the name when empty
//   SHOP_APP_URL           the Vercel address, e.g. https://mocha-cafe.vercel.app
//   OWNER_EMAIL, OWNER_NAME
//   SHOP_CURRENCY (INR), SHOP_TIMEZONE (Asia/Kolkata), SHOP_COUNTRY (IN)
//
// SHOP_INVITE=link prints a one-time invite link to send the owner yourself,
// instead of emailing it (Supabase's built-in email only reaches your own team
// until custom SMTP is set up).
//
// SHOP_MIGRATIONS_ONLY=1 applies the migrations and stops: used before
// restoring a backup into a new Supabase project (docs/SINGLE-SHOP.md).
//
// Secrets are never printed back. Keep *.shop.env files out of git (.gitignore does).
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import pg from "pg";
import { createClient } from "@supabase/supabase-js";
import {
  ALL_FEATURES, EMAIL_PATTERN, NO_LIMITS, SINGLE_SHOP_PLAN, SLUG_PATTERN,
  migrationChecksum, newSecret, normalizeSupabaseUrl, slugify, vercelEnv,
} from "./lib/shop.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = path.join(ROOT, "supabase", "tenant", "migrations");

const say = (msg = "") => stdout.write(`${msg}\n`);
const step = (msg) => say(`\n> ${msg}`);

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
async function ask(rl, label, { secret = false, fallback = "" } = {}) {
  const hint = fallback ? ` [${fallback}]` : "";
  if (!secret) return (await rl.question(`${label}${hint}: `)).trim() || fallback;
  // Hide what is typed for secrets.
  const out = rl.output;
  const write = out.write.bind(out);
  let muted = false;
  out.write = (chunk, ...rest) => (muted ? true : write(chunk, ...rest));
  const pending = rl.question(`${label}: `);
  muted = true;
  const value = await pending;
  muted = false;
  write("\n");
  out.write = write;
  return value.trim() || fallback;
}

const MIGRATIONS_ONLY = process.env.SHOP_MIGRATIONS_ONLY === "1";
const INVITE_BY_LINK = process.env.SHOP_INVITE === "link";

async function readInput() {
  const env = process.env;
  const rl = createInterface({ input: stdin, output: stdout, terminal: stdin.isTTY });
  const get = async (key, label, opts = {}) => env[key]?.trim() || (await ask(rl, label, opts));
  try {
    say("CafeOS single-shop setup. Press Enter to accept a value in [brackets].\n");
    const dbUrl = await get("SHOP_DB_URL", "Supabase Session pooler connection string", { secret: true });
    if (!/^postgres(ql)?:\/\//.test(dbUrl)) throw new Error("The connection string must start with postgresql://");
    if (MIGRATIONS_ONLY) return { dbUrl };
    const supabaseUrl = normalizeSupabaseUrl(await get("SHOP_SUPABASE_URL", "Supabase project URL (https://<ref>.supabase.co)"));
    const serviceKey = await get("SHOP_SERVICE_ROLE_KEY", "Supabase service_role key", { secret: true });
    const name = await get("SHOP_NAME", "Shop name");
    const slug = (env.SHOP_SLUG?.trim()) || (await ask(rl, "Short name for links", { fallback: slugify(name) }));
    const appUrl = new URL(await get("SHOP_APP_URL", "Vercel address (https://<project>.vercel.app)")).origin;
    const ownerEmail = (await get("OWNER_EMAIL", "Owner's email")).toLowerCase();
    const ownerName = await get("OWNER_NAME", "Owner's name");
    const currency = (env.SHOP_CURRENCY?.trim() || "INR").toUpperCase();
    const timezone = env.SHOP_TIMEZONE?.trim() || "Asia/Kolkata";
    const country = (env.SHOP_COUNTRY?.trim() || "IN").toUpperCase();

    const problems = [];
    if (!/^postgres(ql)?:\/\//.test(dbUrl)) problems.push("The connection string must start with postgresql://");
    if (!serviceKey) problems.push("The service_role key is required.");
    if (name.length < 2) problems.push("The shop name is too short.");
    if (!SLUG_PATTERN.test(slug)) problems.push("The short name may use a-z, 0-9 and '-', 3 to 48 characters.");
    if (!EMAIL_PATTERN.test(ownerEmail)) problems.push("The owner's email is not valid.");
    if (ownerName.length < 2) problems.push("The owner's name is too short.");
    if (!/^[A-Z]{3}$/.test(currency) || !/^[A-Z]{2}$/.test(country)) problems.push("Currency must be 3 letters and country 2 letters.");
    try { new Intl.DateTimeFormat("en", { timeZone: timezone }); } catch { problems.push(`Unknown time zone ${timezone}.`); }
    if (problems.length) throw new Error(problems.join("\n"));

    return { dbUrl, supabaseUrl, serviceKey, name, slug, appUrl, ownerEmail, ownerName, currency, timezone, country };
  } finally {
    rl.close();
  }
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------
async function applyMigrations(db) {
  await db.query(`
    create schema if not exists cafeos_meta;
    create table if not exists cafeos_meta.schema_migrations (
      version text primary key, checksum text not null, applied_at timestamptz not null default now());
    revoke all on schema cafeos_meta from public;`);
  const { rows } = await db.query("select version, checksum from cafeos_meta.schema_migrations");
  const done = new Map(rows.map((r) => [r.version, r.checksum]));

  const files = (await readdir(MIGRATIONS)).filter((f) => /^\d+_[a-z0-9_]+\.sql$/.test(f)).sort();
  let applied = 0;
  for (const f of files) {
    const version = f.replace(/\.sql$/, "");
    const sql = await readFile(path.join(MIGRATIONS, f), "utf8");
    const checksum = migrationChecksum(sql);
    const existing = done.get(version);
    if (existing) {
      if (existing !== checksum) throw new Error(`Migration ${version} changed after it was applied. Do not edit applied migrations.`);
      continue;
    }
    say(`  applying ${version}`);
    await db.query("begin");
    try {
      await db.query(sql);
      await db.query("insert into cafeos_meta.schema_migrations (version, checksum) values ($1, $2)", [version, checksum]);
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => undefined);
      throw new Error(`Migration ${version} failed: ${err.message}`);
    }
    applied++;
  }
  say(applied ? `  ${applied} migration(s) applied.` : "  Database is up to date.");
}

async function ensureShop(db, input) {
  const { rows } = await db.query("select id, slug, name from public.tenants order by created_at limit 2");
  if (rows.length > 1) throw new Error("This database holds more than one business. Use a separate Supabase project for each shop.");
  const existing = rows[0];
  if (existing && existing.slug !== input.slug) {
    throw new Error(`This database already holds "${existing.name}" (${existing.slug}). Use SHOP_SLUG=${existing.slug} or a new Supabase project.`);
  }
  const tenantId = existing?.id ?? randomUUID();
  // Idempotent: on a re-run it refreshes features and limits and keeps everything else.
  await db.query(
    "select public.bootstrap_tenant($1, $2, $3, $4, $5::text[], $6::jsonb, $7, $8, $9)",
    [tenantId, input.slug, input.name, SINGLE_SHOP_PLAN, ALL_FEATURES, JSON.stringify(NO_LIMITS), input.currency, input.timezone, input.country],
  );
  say(existing ? `  "${existing.name}" already exists; features refreshed.` : `  Created "${input.name}" with every feature and no limits.`);
  return tenantId;
}

async function ensureOwner(db, input, tenantId) {
  const found = await db.query("select public.find_auth_user_id($1) as id", [input.ownerEmail]);
  let userId = found.rows[0]?.id ?? null;
  if (!userId) {
    const supabase = createClient(input.supabaseUrl, input.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const redirectTo = `${input.appUrl}/t/${input.slug}`;
    if (INVITE_BY_LINK) {
      // No email is sent: share the printed one-time link with the owner yourself.
      const { data, error } = await supabase.auth.admin.generateLink({
        type: "invite", email: input.ownerEmail, options: { redirectTo, data: { full_name: input.ownerName } },
      });
      if (error) throw new Error(`Could not create the owner's invite link: ${error.message}`);
      userId = data.user.id;
      const link = `${redirectTo}/auth/confirm?token_hash=${encodeURIComponent(data.properties.hashed_token)}&type=invite`;
      say("  One-time invite link for the owner (send it privately; it expires in 24 hours by default):");
      say(`  ${link}`);
    } else {
      const { data, error } = await supabase.auth.admin.inviteUserByEmail(input.ownerEmail, {
        // The invite email template appends /auth/confirm (see docs/SINGLE-SHOP.md).
        redirectTo,
        data: { full_name: input.ownerName },
      });
      if (error) {
        throw new Error(`Could not email the owner's invite: ${error.message}\n` +
          "Set up custom SMTP in Supabase (Authentication > Emails), or run again with SHOP_INVITE=link to get a link to share.");
      }
      userId = data.user.id;
      say(`  Invitation sent to ${input.ownerEmail}.`);
    }
  } else {
    say(`  ${input.ownerEmail} already has an account.`);
  }
  await db.query("select public.attach_tenant_owner($1, $2, $3)", [tenantId, userId, input.ownerName]);
  say("  Owner attached.");
}

// ---------------------------------------------------------------------------
async function main() {
  const input = await readInput();
  const db = new pg.Client({
    connectionString: input.dbUrl,
    // Supabase requires TLS. Its certificate is not in Node's public CA list,
    // so pass SHOP_DB_CA_FILE (Supabase > Database > SSL certificate) to verify it.
    ssl: process.env.SHOP_DB_CA_FILE
      ? { ca: await readFile(process.env.SHOP_DB_CA_FILE, "utf8") }
      : (/localhost|127\.0\.0\.1/.test(input.dbUrl) ? false : { rejectUnauthorized: false }),
  });
  await db.connect();
  try {
    step("Database tables");
    await applyMigrations(db);
    if (MIGRATIONS_ONLY) return say("\nMigrations applied; nothing else was changed.");
    step("Shop");
    const tenantId = await ensureShop(db, input);
    step("Owner");
    await ensureOwner(db, input, tenantId);

    step("Add these to the shop's Vercel project (Settings > Environment Variables, Production):");
    const rows = vercelEnv({
      tenantId, slug: input.slug, name: input.name, supabaseUrl: input.supabaseUrl, appUrl: input.appUrl,
      cronSecret: newSecret(), encryptionKey: newSecret(),
    });
    for (const [k, v] of rows) say(`  ${k}=${v}`);
    say("\n  CRON_SECRET and SECRETS_ENCRYPTION_KEY above are new random values made for this shop:");
    say("  save them in Vercel now (mark them Sensitive). On a re-run, keep the values Vercel already has.");
    say("\nDone. Redeploy on Vercel after adding the variables, then the owner can open the invite email.");
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  process.stderr.write(`\nSetup stopped: ${err.message}\n`);
  process.exit(1);
});
