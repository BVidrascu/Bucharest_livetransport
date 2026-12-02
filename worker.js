// Cloudflare Worker: relays the TPBI GTFS-Realtime vehicle feed with a CORS header,
// so the GitHub Pages map can read it. Responses are cached at the edge for 8 seconds,
// so TPBI sees at most a few requests a minute however many people have the map open.
//
// Set ALLOW to your Pages address (e.g. "https://yourname.github.io") so only your map can use it.
const ALLOW = "*";
const FEED = "https://gtfs.tpbi.ro/api/gtfs-rt/vehiclePositions";

export default {
  async fetch(request) {
    const cors = {
      "Access-Control-Allow-Origin": ALLOW,
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Vary": "Origin",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: cors });

    const upstream = await fetch(FEED, {
      headers: { "User-Agent": "bucharest-live-map (GitHub Pages relay)" },
      cf: { cacheTtl: 8, cacheEverything: true },
    });
    if (!upstream.ok) return new Response("Feed unavailable", { status: 502, headers: cors });
    return new Response(upstream.body, {
      headers: { ...cors, "Content-Type": "application/x-protobuf", "Cache-Control": "public, max-age=8" },
    });
  },
};
