# WhatsApp order updates

CafeOS can tell customers on WhatsApp when their order is **confirmed**, **ready** or **cancelled**.
Both options are free. Pick one per business in **Settings → WhatsApp** (needs `integrations.manage`;
owners and admins have it).

| | Click-to-send | Automatic (self-hosted gateway) |
|---|---|---|
| How | A WhatsApp button on each order (Orders board). WhatsApp opens with the message filled in; staff press send | Your own [OpenWA](https://github.com/rmyndharis/OpenWA) server (recommended) or [Evolution API](https://github.com/EvolutionAPI/evolution-api) server sends it by itself |
| Setup | None | A small server (Docker) + scan a QR code with the cafe's phone |
| Cost | Free | Free software; you pay for the server (any ₹300–500/month VPS works) |
| Risk to your number | None | **Unofficial: WhatsApp can restrict or ban the number** |

Messages only go to customers who agreed:

- QR orders: the customer ticks "Send me updates about this order on WhatsApp" at checkout.
- POS bills: the cashier asks, then ticks "Customer agreed to get WhatsApp updates".

There are no marketing or bulk messages. Sending promotions from an unofficial gateway is the
quickest way to get a number banned, and marketing needs separate consent.

## Automatic sending: important

OpenWA and Evolution API connect to WhatsApp the same way WhatsApp Web does. It is **not** Meta's official
WhatsApp Business Platform, and WhatsApp's terms don't allow unofficial automated clients. To keep the
risk low:

- Use a **separate number** for the cafe (WhatsApp Business app is fine), not anyone's personal number.
- Keep it to order updates for customers who asked for them (CafeOS enforces this).
- If the number gets restricted, switch the mode back to **Click-to-send**; orders are never affected.

When you outgrow this, move to the official WhatsApp Cloud API (paid per conversation, needs a Meta
Business account). That adapter is not built yet; see [ROADMAP.md](ROADMAP.md).

## Run OpenWA (Docker), recommended

1. On a small server with Docker (any VPS, with a domain and https in front, for example Caddy):
   ```
   git clone https://github.com/rmyndharis/OpenWA.git
   cd OpenWA
   docker compose up -d
   ```
2. Get its API key: `docker exec openwa-api cat /app/data/.api-key` (keep it secret; never paste it in chat).
3. In CafeOS: **Settings → WhatsApp** → Mode **Automatic**, Gateway **OpenWA**, Server URL
   `https://your-openwa-domain`, API key from step 2, Session name such as `mocha-cafe`
   (letters, digits and `-`, 3–50) → Save.
4. Press **Connect** and scan the QR code with the cafe phone (WhatsApp → Linked devices → Link a device).
5. Send a test message from the same page.

CafeOS calls `POST /api/sessions/{id}/messages/send-text` with the `X-API-Key` header. The key is stored
encrypted in `private.integration_secrets`, never in a table the browser can read.

## Run Evolution API (Docker)

Tested with `evoapicloud/evolution-api` **v2.3.8**. Create a folder with these two files.

`.env`:

```bash
# Generate with: openssl rand -hex 24. This is the key you paste into CafeOS.
AUTHENTICATION_API_KEY=change-me-to-a-long-random-value
SERVER_URL=https://wa.yourcafe.com
POSTGRES_PASSWORD=change-me-too
```

`docker-compose.yml`:

```yaml
services:
  evolution:
    image: evoapicloud/evolution-api:v2.3.8
    restart: unless-stopped
    ports: ["127.0.0.1:8080:8080"]          # only the reverse proxy below can reach it
    environment:
      SERVER_PORT: "8080"
      SERVER_URL: ${SERVER_URL}
      AUTHENTICATION_API_KEY: ${AUTHENTICATION_API_KEY}
      DATABASE_PROVIDER: postgresql
      DATABASE_CONNECTION_URI: postgresql://evolution:${POSTGRES_PASSWORD}@postgres:5432/evolution?schema=evolution_api
      CACHE_REDIS_ENABLED: "false"
      CACHE_LOCAL_ENABLED: "true"
      DEL_INSTANCE: "false"
      QRCODE_LIMIT: "10"
      TELEMETRY_ENABLED: "false"
    depends_on: [postgres]
  postgres:
    image: postgres:16
    restart: unless-stopped
    environment:
      POSTGRES_USER: evolution
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: evolution
    volumes: ["evolution-db:/var/lib/postgresql/data"]
volumes:
  evolution-db:
```

```bash
docker compose up -d
```

Put it behind HTTPS on its own domain, for example with Caddy (`/etc/caddy/Caddyfile`):

```
wa.yourcafe.com {
  reverse_proxy 127.0.0.1:8080
}
```

CafeOS only calls `https://` gateways on a public domain name (no IP addresses or `localhost`), so
the HTTPS step is required.

## Connect it in CafeOS

1. **Settings → WhatsApp**, choose **Automatic (self-hosted gateway)**.
2. Gateway URL: `https://wa.yourcafe.com`. Instance name: anything, e.g. your cafe's name.
   API key: the `AUTHENTICATION_API_KEY` from `.env`. **Save.** The key is encrypted and never shown again
   (the page shows only its last 4 characters).
3. Press **Connect (show QR)**. On the cafe phone: WhatsApp → Settings → Linked devices → Link a device,
   and scan the code. The status turns **Connected**. QR codes expire quickly: press Connect again for a new one.
4. **Send a test message** to your own number.
5. Choose which updates to send and edit the texts if you like. You can use `{name}`, `{order}`,
   `{business}` and `{link}` (the order tracking link, for QR orders).

The **Recent automatic messages** list shows what was sent, skipped (and why) or failed.

## How sending works

```
order status changes ──(same transaction)──▶ outbox_events
        │
        ▼  worker: right after the staff action (after()) and every minute (/api/cron/notifications)
queue_order_notification  → checks mode, the update switch, phone, consent; one row per order + update
        │
        ▼
claim_due_notifications → OpenWA / Evolution sendText → finish_notification (sent / retry with backoff, max 5 tries)
```

- Order changes older than 2 hours are dropped, never sent late (e.g. after switching WhatsApp on).
- "Number not on WhatsApp", a wrong API key or a deleted instance are not retried; a wrong key also
  sets the status to **Error** on the settings page.
- On Vercel, `vercel.json` runs the cron once a day so it deploys on Hobby; schedule it every minute with an external scheduler (docs/DEPLOYMENT.md) or Vercel Pro. Without one, only the after-action kick
  runs; call `/api/cron/notifications` with `Authorization: Bearer $CRON_SECRET` from any external
  scheduler to retry failed messages.

## Requirements on the CafeOS side

- `SECRETS_ENCRYPTION_KEY` must be set (it already is on shared deployments). A dedicated deployment
  without it can use Click-to-send but cannot save a gateway key.
- `APP_URL` is used for the order tracking link in messages.
