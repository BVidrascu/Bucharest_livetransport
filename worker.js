// Cloudflare Worker for the Bucharest live map.
//
//   /      relays the TPBI GTFS-Realtime vehicle feed with a CORS header, so the GitHub Pages map can read it.
//          Responses are cached at the edge for 8 seconds, so TPBI sees at most a few requests a minute however many
//          people have the map open. (Unchanged from the first version.)
//
//   /air/debug  shows what uRADMonitor last answered (no key in it), for checking the setup.
//   /air   serves the latest uRADMonitor readings for the Bucharest area (air-quality page, pollution/).
//          uRADMonitor's free Community access allows 12 calls an hour and 100 a day per account, and its key must stay
//          secret, so visitors never call uRADMonitor: a scheduled run (Cron Trigger, every 20 minutes = 72 calls a day)
//          fetches the whole public network once, keeps the Bucharest units and stores them in KV; /air only reads KV.
//          Data: uRADMonitor (https://www.uradmonitor.com), CC BY 4.0.
//
// Setup in the Cloudflare dashboard (Workers & Pages > this Worker > Settings):
//   - Variables and Secrets: add two secrets, URAD_ID (your uRADMonitor user ID) and URAD_KEY (your user key), both
//     from the API tab of https://www.uradmonitor.com/dashboard/
//   - Bindings: add a KV namespace binding named AIR (create a namespace first, e.g. "bucharest-air")
//   - Triggers: add a Cron Trigger  */20 * * * *
//
// Set ALLOW to your Pages address (e.g. "https://bogdanvidrascu.com") so only your map can use it.
const ALLOW = "*";
const FEED = "https://gtfs.tpbi.ro/api/gtfs-rt/vehiclePositions";
const URAD = "https://data.uradmonitor.com/api/v1/devices";
const BOX = { s: 44.20, n: 44.70, w: 25.75, e: 26.45 };   // Bucharest and Ilfov
const cors = { "Access-Control-Allow-Origin": ALLOW, "Access-Control-Allow-Methods": "GET, OPTIONS", "Vary": "Origin" };

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: cors });
    const path = new URL(request.url).pathname.replace(/\/+$/, "");
    if (path === "/air") return air(env, ctx);
    if (path === "/air/sample") return sample(env);
    if (path === "/air/debug") return debug(env);

    const upstream = await fetch(FEED, {
      headers: { "User-Agent": "bucharest-live-map (GitHub Pages relay)" },
      cf: { cacheTtl: 8, cacheEverything: true },
    });
    if (!upstream.ok) return new Response("Feed unavailable", { status: 502, headers: cors });
    return new Response(upstream.body, {
      headers: { ...cors, "Content-Type": "application/x-protobuf", "Cache-Control": "public, max-age=8" },
    });
  },

  // Cron Trigger: refresh the stored uRADMonitor data.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(refreshAir(env));
  },
};

const json = (obj, status = 200, maxAge = 60) => new Response(JSON.stringify(obj), {
  status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=" + maxAge },
});

async function air(env, ctx) {
  if (!env.AIR) return json({ error: "air data not configured (no KV binding AIR)" }, 503, 0);
  let body = await env.AIR.get("urad");
  // Very first request after setup, before the Cron Trigger has run: fetch once (counts as one of the day's calls).
  // At most once per 20 minutes, so a wrong key can't use up the day's 100 calls.
  if (!body && env.URAD_ID && env.URAD_KEY && !(await env.AIR.get("urad-tried"))) {
    await env.AIR.put("urad-tried", "1", { expirationTtl: 1200 });
    await refreshAir(env); body = await env.AIR.get("urad");
  }
  if (!body) return json({ error: "no air data yet", detail: await env.AIR.get("urad-error") }, 503, 0);
  return new Response(body, {
    headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=120" },
  });
}

// One raw unit as uRADMonitor sends it, to check field names after setup (no secrets in it).
async function sample(env) {
  if (!env.AIR) return json({ error: "no KV binding AIR" }, 503, 0);
  const s = await env.AIR.get("urad-sample");
  return new Response(s || "{}", { headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}

// What uRADMonitor last answered (status, how many units, field names, the start of the reply), to diagnose setup.
async function debug(env) {
  if (!env.AIR) return json({ error: "no KV binding AIR" }, 503, 0);
  return json({ secrets: { URAD_ID: !!env.URAD_ID, URAD_KEY: !!env.URAD_KEY },
    last: JSON.parse((await env.AIR.get("urad-debug")) || "null"), error: await env.AIR.get("urad-error") }, 200, 0);
}

const num = v => { const n = typeof v === "number" ? v : parseFloat(v); return Number.isFinite(n) ? n : null; };

async function refreshAir(env) {
  if (!env.AIR || !env.URAD_ID || !env.URAD_KEY) return;
  let list;
  try {
    const r = await fetch(URAD, { headers: { "X-User-id": env.URAD_ID, "X-User-hash": env.URAD_KEY, "User-Agent": "bucharest-live-map" } });
    const text = await r.text();
    // What uRADMonitor answered, for /air/debug (its answer holds no key).
    let parsed = null; try { parsed = JSON.parse(text); } catch (e) {}
    const arr = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" ? Object.values(parsed) : [];
    await env.AIR.put("urad-debug", JSON.stringify({ at: new Date().toISOString(), status: r.status,
      kind: Array.isArray(parsed) ? "array" : parsed === null ? "not JSON" : typeof parsed, count: arr.length,
      firstKeys: arr[0] && typeof arr[0] === "object" ? Object.keys(arr[0]) : null, head: text.slice(0, 1200) }));
    if (!r.ok) { await env.AIR.put("urad-error", r.status + " " + text.slice(0, 300)); return; }
    // An error comes back as an object such as {"error": "..."}: report it and keep the last good data.
    if (parsed && !Array.isArray(parsed) && (parsed.error || parsed.message)) { await env.AIR.put("urad-error", text.slice(0, 300)); return; }
    list = arr;
  } catch (e) { await env.AIR.put("urad-error", String(e).slice(0, 300)); return; }
  const now = Date.now() / 1000, units = [];
  let sampleSaved = false;
  for (const d of list) {
    const la = num(d.latitude ?? d.lat), lo = num(d.longitude ?? d.lon ?? d.lng);
    if (la == null || lo == null || la < BOX.s || la > BOX.n || lo < BOX.w || lo > BOX.e) continue;
    if (!sampleSaved) { await env.AIR.put("urad-sample", JSON.stringify(d).slice(0, 8000)); sampleSaved = true; }
    // last report time: uRADMonitor uses Unix seconds (timelast); keep only units heard from in the last 3 hours
    let ts = num(d.timelast ?? d.time ?? d.timelocal ?? d.last_time);
    if (ts != null && ts > 1e12) ts /= 1000;   // milliseconds
    if (ts != null && now - ts > 3 * 3600) continue;
    // every "avg_XX" (recent moving average) and "last_XX" (latest) value, e.g. avg_pm25, avg_o3
    const avg = {}, last = {};
    for (const k in d) {
      const m = /^(avg|last)_(.+)$/.exec(k); if (!m) continue;
      const v = num(d[k]); if (v == null) continue;
      (m[1] === "avg" ? avg : last)[m[2]] = v;
    }
    if (!Object.keys(avg).length && !Object.keys(last).length) continue;
    units.push({ id: String(d.id ?? ""), la, lo, ts, type: d.type ?? d.model ?? null, avg, last,
      corrected: d.corrected ?? d.corrections ?? null });
  }
  await env.AIR.put("urad", JSON.stringify({ t: Math.round(now), source: "uRADMonitor (CC BY 4.0)", units }));
  await env.AIR.delete("urad-error");
}
