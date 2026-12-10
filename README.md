# CafeOS

Multi-tenant cafe and restaurant management SaaS: QR ordering, POS, kitchen display,
payments, WhatsApp, CRM, loyalty, inventory and reports. Built with Next.js 16,
Supabase and Vercel.

**Status:** Phase 1 (foundation) is complete. Ordering, POS and payments come in later
phases; see [docs/ROADMAP.md](docs/ROADMAP.md) for exactly what is done and what is not.

## Infrastructure tiers

| Plan | App | Database |
|---|---|---|
| Starter | Shared deployment | Shared pool, isolated by `tenant_id` + RLS |
| Professional | Shared deployment | Dedicated Supabase project |
| Enterprise | Dedicated Vercel project | Dedicated Supabase project |

## Quick start

```bash
npm install
```

```bash
cp .env.example .env.local
```

```bash
npm run dev
```

Set up the control plane and a shared data plane first: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Checks

| Command | What it runs |
|---|---|
| `npm test` | Unit tests (domain logic, provisioning engine, crypto) |
| `PG_TEST_URL=… npm run test:sql` | Postgres suites for RLS, triggers, ledgers and isolation |
| `npm run typecheck`, `npm run lint`, `npm run build` | Type-check, lint and production build |

## Docs

- [Architecture](docs/ARCHITECTURE.md)
- [Database](docs/DATABASE.md)
- [Security](docs/SECURITY.md)
- [Environment](docs/ENVIRONMENT.md)
- [Deployment & operations](docs/DEPLOYMENT.md)
- [API](docs/API.md)
- [Roadmap](docs/ROADMAP.md)
