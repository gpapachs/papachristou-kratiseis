-- Wolt → FastOrder bridge — database schema (project «Κρατήσεις» / pnismfmgprdjecwfjuut)
-- Receives Wolt order webhooks, stores them, forwards them to FastOrder.

-- Every order Wolt notifies us about (one row per order, status updated in place).
create table if not exists wolt_orders (
  id            text primary key,        -- Wolt order id
  venue_id      text,
  status        text,                    -- CREATED / PRODUCTION / READY / DELIVERED / CANCELED
  order_number  text,
  resource_url  text,                    -- Order API URL for full details
  details       jsonb,                   -- full order details (fetched from the Order API)
  raw           jsonb,                   -- raw webhook payload (audit)
  forwarded     boolean not null default false,
  forward_status int,                    -- HTTP status FastOrder returned
  forward_error text,
  received_at   timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
alter table wolt_orders enable row level security;
-- logged-in staff of the dashboard may read; writes happen only via service role (the function)
create policy wolt_orders_sel on wolt_orders for select to authenticated using (true);

-- Per-venue OAuth tokens for calling the Wolt Order API (service-role only — no SELECT policy).
create table if not exists wolt_tokens (
  venue_id      text primary key,
  access_token  text,
  refresh_token text,
  expires_at    timestamptz,
  updated_at    timestamptz not null default now()
);
alter table wolt_tokens enable row level security;
