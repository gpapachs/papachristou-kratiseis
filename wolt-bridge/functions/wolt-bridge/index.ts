// wolt-bridge — receives Wolt order webhooks, stores them, and forwards them to FastOrder.
//
// Flow:
//   Wolt → POST (order.notification) → this function
//     1. verify the webhook secret
//     2. upsert the order (status) into wolt_orders
//     3. fetch full order details from the Wolt Order API (if a token is available)
//     4. forward the order to FastOrder (if configured)
//     5. return 200 fast (Wolt expects a quick ack)
//
// Everything that is still unknown until Wolt answers is read from env (secrets),
// so nothing here needs changing later — you just set the secrets:
//   WOLT_WEBHOOK_SECRET   secret Wolt sends to prove the webhook is genuine
//   WOLT_WEBHOOK_HEADER   header that carries it         (default: x-wolt-webhook-secret)
//   WOLT_API_BASE         Order API base   (default: https://pos-integration-service.wolt.com)
//   WOLT_TOKEN_URL        OAuth token endpoint (for refreshing access tokens)
//   WOLT_CLIENT_ID        OAuth client id
//   WOLT_CLIENT_SECRET    OAuth client secret
//   FASTORDER_URL         FastOrder ingest endpoint (where orders are pushed)
//   FASTORDER_TOKEN       auth token for FastOrder
//   FASTORDER_AUTH_HEADER header name for that token     (default: Authorization → "Bearer <token>")
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const env = (k: string, d = "") => Deno.env.get(k) ?? d;
const WEBHOOK_SECRET = env("WOLT_WEBHOOK_SECRET");
const WEBHOOK_HEADER = env("WOLT_WEBHOOK_HEADER", "x-wolt-webhook-secret").toLowerCase();
const API_BASE       = env("WOLT_API_BASE", "https://pos-integration-service.wolt.com").replace(/\/+$/, "");
const TOKEN_URL      = env("WOLT_TOKEN_URL");
const CLIENT_ID      = env("WOLT_CLIENT_ID");
const CLIENT_SECRET  = env("WOLT_CLIENT_SECRET");
const FASTORDER_URL  = env("FASTORDER_URL");
const FASTORDER_TOKEN = env("FASTORDER_TOKEN");
const FASTORDER_AUTH_HEADER = env("FASTORDER_AUTH_HEADER", "Authorization");

const supabase = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));

function pick(o: any, ...keys: string[]): any {
  for (const k of keys) if (o && o[k] != null) return o[k];
  return undefined;
}

// Get a valid access token for a venue (refreshing if needed). Returns "" if not configured yet.
async function getAccessToken(venueId: string): Promise<string> {
  if (!venueId) return "";
  const { data } = await supabase.from("wolt_tokens").select("*").eq("venue_id", venueId).maybeSingle();
  if (data?.access_token && data.expires_at && new Date(data.expires_at).getTime() > Date.now() + 60000) {
    return data.access_token as string;
  }
  if (!data?.refresh_token || !TOKEN_URL || !CLIENT_ID || !CLIENT_SECRET) return "";
  try {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: data.refresh_token,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    });
    const r = await fetch(TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
    if (!r.ok) return "";
    const t = await r.json();
    const access = t.access_token as string;
    const refresh = (t.refresh_token as string) || data.refresh_token;
    const expires = new Date(Date.now() + ((t.expires_in ?? 3600) * 1000)).toISOString();
    await supabase.from("wolt_tokens").update({ access_token: access, refresh_token: refresh, expires_at: expires, updated_at: new Date().toISOString() }).eq("venue_id", venueId);
    return access;
  } catch { return ""; }
}

async function fetchOrderDetails(resourceUrl: string, venueId: string): Promise<any> {
  const url = resourceUrl || "";
  if (!url) return null;
  const token = await getAccessToken(venueId);
  if (!token) return null; // not configured yet — store the notification, fetch later
  try {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

async function forwardToFastOrder(order: any): Promise<{ status: number | null; error: string | null }> {
  if (!FASTORDER_URL) return { status: null, error: "FASTORDER_URL not configured" };
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (FASTORDER_TOKEN) {
      headers[FASTORDER_AUTH_HEADER] = FASTORDER_AUTH_HEADER.toLowerCase() === "authorization" ? `Bearer ${FASTORDER_TOKEN}` : FASTORDER_TOKEN;
    }
    const r = await fetch(FASTORDER_URL, { method: "POST", headers, body: JSON.stringify(order) });
    const txt = await r.text().catch(() => "");
    return { status: r.status, error: r.ok ? null : txt.slice(0, 300) };
  } catch (e) { return { status: null, error: String((e as any)?.message ?? e) }; }
}

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, " + WEBHOOK_HEADER,
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b, null, 2), { status: s, headers: { ...cors, "content-type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  // health / status
  if (req.method === "GET") {
    const { count } = await supabase.from("wolt_orders").select("*", { count: "exact", head: true });
    return json({
      ok: true,
      configured: { webhook_secret: !!WEBHOOK_SECRET, oauth: !!(TOKEN_URL && CLIENT_ID && CLIENT_SECRET), fastorder: !!FASTORDER_URL },
      orders_stored: count ?? 0,
    });
  }

  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  const rawText = await req.text();

  // 1) verify the webhook is genuinely from Wolt (once the secret is set)
  if (WEBHOOK_SECRET) {
    const got = req.headers.get(WEBHOOK_HEADER) || new URL(req.url).searchParams.get("secret") || "";
    if (got !== WEBHOOK_SECRET) return json({ error: "invalid webhook secret" }, 401);
  }

  let body: any;
  try { body = JSON.parse(rawText); } catch { return json({ error: "invalid json" }, 400); }

  // 2) extract the order fields (Wolt: { type:"order.notification", order:{ id, venue_id, status, resource_url } })
  const o = body.order ?? body;
  const id = pick(o, "id", "order_id");
  if (!id) return json({ error: "no order id" }, 400);
  const venue_id = pick(o, "venue_id", "venueId") ?? "";
  const status = pick(o, "status") ?? "";
  const resource_url = pick(o, "resource_url", "resourceUrl") ?? "";

  // upsert the notification immediately (so nothing is lost even if later steps fail)
  await supabase.from("wolt_orders").upsert({
    id, venue_id, status, resource_url, raw: body, updated_at: new Date().toISOString(),
  }, { onConflict: "id" });

  // 3) fetch full details from the Order API (if we have a token for this venue)
  const details = await fetchOrderDetails(resource_url, venue_id);
  if (details) {
    await supabase.from("wolt_orders").update({
      details,
      order_number: pick(details, "order_number", "orderNumber", "pickup_id") ?? null,
      updated_at: new Date().toISOString(),
    }).eq("id", id);
  }

  // 4) forward to FastOrder (prefer full details; fall back to the notification)
  const fwd = await forwardToFastOrder(details ?? body);
  await supabase.from("wolt_orders").update({
    forwarded: fwd.status != null && fwd.status >= 200 && fwd.status < 300,
    forward_status: fwd.status, forward_error: fwd.error, updated_at: new Date().toISOString(),
  }).eq("id", id);

  // 5) fast ack
  return json({ ok: true, id, status, fetched_details: !!details, forwarded: fwd.status });
});
