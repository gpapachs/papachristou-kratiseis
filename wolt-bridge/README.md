# Wolt → FastOrder bridge

Receives Wolt **Order API** webhooks, stores each order in `wolt_orders`, and
forwards it to FastOrder. Deploy to the «Κρατήσεις» Supabase project
(`pnismfmgprdjecwfjuut`).

## Deploy
1. Apply `schema.sql` (creates `wolt_orders`, `wolt_tokens`).
2. Deploy the edge function `wolt-bridge` (`functions/wolt-bridge/index.ts`), `verify_jwt = false`.
3. Give Wolt this webhook URL:
   `https://pnismfmgprdjecwfjuut.supabase.co/functions/v1/wolt-bridge`

## Secrets to set (Edge Functions → Secrets) once Wolt / FastOrder answer
| secret | what |
|---|---|
| `WOLT_WEBHOOK_SECRET` | secret Wolt sends to prove the webhook is genuine |
| `WOLT_WEBHOOK_HEADER` | header carrying it (default `x-wolt-webhook-secret`) |
| `WOLT_TOKEN_URL` | OAuth token endpoint (for refreshing access tokens) |
| `WOLT_CLIENT_ID` / `WOLT_CLIENT_SECRET` | OAuth client credentials |
| `WOLT_API_BASE` | Order API base (default `https://pos-integration-service.wolt.com`) |
| `FASTORDER_URL` | FastOrder ingest endpoint |
| `FASTORDER_TOKEN` | auth token for FastOrder |
| `FASTORDER_AUTH_HEADER` | header for that token (default `Authorization` → `Bearer <token>`) |

Per-venue access/refresh tokens live in `wolt_tokens` (filled after the SSIO
OAuth authorization of the venue).

## Health check
`GET /functions/v1/wolt-bridge` → shows which parts are configured + orders stored.
