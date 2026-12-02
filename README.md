# Bucharest transit, live in 3D

A live 3D map of every STB and Ilfov bus, tram and trolleybus that reports its position, plus Metrorex trains placed from the timetable, over OpenStreetMap buildings.

- **Vehicles:** TPBI GTFS-Realtime (https://gtfs.tpbi.ro/regional/), refreshed every 15 s.
- **Metro:** Metrorex publishes no live train data, so trains are placed where the timetable says they are.
- **City:** OpenStreetMap via OpenFreeMap, drawn with MapLibre GL JS.

## How it fits together

```
GitHub Pages  ── index.html, config.js, data/static.json, data/metro.json
                 (the data files are rebuilt every night by .github/workflows/pages.yml)
      │
      └─ every 15 s ──► Cloudflare Worker (worker.js) ──► gtfs.tpbi.ro vehicle feed
```

The Worker is needed because the TPBI feed doesn't send the CORS header that lets a page on another domain read it in the browser. The Worker fetches the feed server-side and adds that header. It caches the feed for 8 seconds, so TPBI gets at most a few requests a minute however many people have the map open.

## Setup (about 15 minutes)

### 1. Put the files on GitHub
1. Create a new public repository, for example `bucharest-live`.
2. Upload everything in this folder, keeping the `.github/workflows/pages.yml` path. On the web: **Add file → Upload files**, then drag the folder contents in. The `.github` folder is hidden on macOS; press Cmd+Shift+. in Finder to see it.
3. Go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.

### 2. Create the Cloudflare Worker (free)
1. Sign up at https://dash.cloudflare.com and open **Workers & Pages → Create → Create Worker**.
2. Name it, for example `bucharest-feed`, and click **Deploy**.
3. Click **Edit code**, replace everything with the contents of `worker.js`, and click **Deploy** again.
4. Copy the Worker's address, for example `https://bucharest-feed.yourname.workers.dev`.
5. Optional: in `worker.js`, change `ALLOW = "*"` to your Pages address, for example `"https://yourname.github.io"`, so only your map can use the relay.

### 3. Connect the two
1. In your repository, edit `config.js` and replace the `feed:` address with your Worker's address. Commit.
2. Open the **Actions** tab and wait for "Build and publish the map" to finish, about a minute.
3. Your map is live at `https://yourname.github.io/bucharest-live/`.

The workflow runs again every night at 02:17 UTC to pick up timetable changes. You can also run it by hand from the Actions tab.

## Limits
- **Cloudflare free plan:** 100,000 Worker requests a day. One open map makes one request every 15 s, which is about 5,800 a day. That's room for roughly 17 people watching around the clock, or many more casual visitors. Raise `every` in `config.js` to stretch it further.
- **OpenFreeMap:** a free service provided as-is, without guarantees.
- **TPBI data:** I couldn't find a published licence for the feeds. Credit TPBI on the page (it already does), and if you plan to promote the site widely, it's worth emailing TPBI (office@tpbi.ro) to let them know.

## Running it locally instead
`bucharest_live.py` (a separate file) runs the same map from your own computer with no Worker needed: `python3 bucharest_live.py`.
