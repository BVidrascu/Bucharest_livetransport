#!/usr/bin/env python3
"""
Builds the timetable data for the GitHub Pages version of the Bucharest live map.
Run by .github/workflows/pages.yml every day:  python build_site.py _site

Writes _site/index.html, _site/pollution/ (air-quality trial), _site/config.js, _site/data/static.json, _site/data/metro.json.
Data: TPBI GTFS (https://gtfs.tpbi.ro/regional/). Needs Python 3.8+ only.
"""
import csv, io, json, os, ssl, struct, sys, threading, time, urllib.request, webbrowser, zipfile

PORT = int(os.environ.get("PORT", "8765"))
GTFS_URL = "https://gtfs.tpbi.ro/regional/BUCHAREST-REGION.zip"
RT_URL = "https://gtfs.tpbi.ro/api/gtfs-rt/vehiclePositions"
HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, "bucharest_gtfs_cache.zip")
UA = {"User-Agent": "bucharest-live-map/1.0"}


def _ctx():
    try:
        import certifi  # optional; helps on some macOS Python installs
        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        return ssl.create_default_context()


def fetch(url, timeout=30):
    req = urllib.request.Request(url, headers=UA)
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_ctx()) as r:
            return r.read()
    except ssl.SSLCertVerificationError:
        sys.exit("\nSSL certificate check failed. On macOS run 'Install Certificates.command' "
                 "from your Python folder (or: pip install certifi), then try again.\n")


# ---------------- static GTFS ----------------
def polyline(pts, f=1e5):
    out, pla, plo = [], 0, 0
    def enc(v):
        v = ~(v << 1) if v < 0 else v << 1
        s = ""
        while v >= 32:
            s += chr((32 | (v & 31)) + 63); v >>= 5
        return s + chr(v + 63)
    for la, lo in pts:
        a, b = round(la * f), round(lo * f)
        out.append(enc(a - pla) + enc(b - plo)); pla, plo = a, b
    return "".join(out).replace("\\", "!")


def simplify(pts, tol=0.0001):
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts); keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        (ax, ay), (bx, by) = pts[a], pts[b]
        dx, dy = bx - ax, by - ay; L = dx * dx + dy * dy
        md, mi = 0.0, -1
        for i in range(a + 1, b):
            px, py = pts[i]
            t = ((px - ax) * dx + (py - ay) * dy) / L if L else 0
            t = max(0.0, min(1.0, t))
            d = ((px - ax - t * dx) ** 2 + ((py - ay - t * dy) * 0.71) ** 2) ** 0.5
            if d > md:
                md, mi = d, i
        if md > tol:
            keep[mi] = True; stack += [(a, mi), (mi, b)]
    return [p for p, k in zip(pts, keep) if k]


def load_static():
    if not (os.path.exists(CACHE) and time.time() - os.path.getmtime(CACHE) < 86400):
        print("Downloading timetable from gtfs.tpbi.ro …", flush=True)
        data = fetch(GTFS_URL, timeout=120)
        with open(CACHE, "wb") as fh:
            fh.write(data)
    z = zipfile.ZipFile(CACHE)
    rows = lambda n: csv.DictReader(io.TextIOWrapper(z.open(n), encoding="utf-8-sig"))
    routes = list(rows("routes.txt"))
    metro_routes = {r["route_id"] for r in routes if (r.get("route_type") or "") == "1"}
    shape_n, heads, trip_dir, mtrips = {}, {}, {}, {}
    for t in rows("trips.txt"):
        if t["route_id"] in metro_routes:
            mtrips[t["trip_id"]] = {"r": t["route_id"], "d": int(t.get("direction_id") or 0), "svc": t["service_id"], "shape": t.get("shape_id", ""), "st": []}
        k = (t["route_id"], t.get("direction_id") or "0")
        shape_n.setdefault(k, {}); heads.setdefault(k, {})
        shape_n[k][t.get("shape_id", "")] = shape_n[k].get(t.get("shape_id", ""), 0) + 1
        heads[k][t.get("trip_headsign", "")] = heads[k].get(t.get("trip_headsign", ""), 0) + 1
        trip_dir[t["trip_id"]] = int(t.get("direction_id") or 0)
    best = lambda d: max(d.items(), key=lambda x: x[1])[0] if d else ""
    want = {best(shape_n.get((r["route_id"], "0")) or shape_n.get((r["route_id"], "1")) or {}) for r in routes}
    want |= {best(v) for v in shape_n.values()}   # the usual shape for each direction, so vehicles can move along their line
    mshapes_ids = {m["shape"] for m in mtrips.values()}
    shapes = {}
    for s in rows("shapes.txt"):
        if s["shape_id"] in want or s["shape_id"] in mshapes_ids:
            shapes.setdefault(s["shape_id"], []).append((int(s["shape_pt_sequence"]), float(s["shape_pt_lat"]), float(s["shape_pt_lon"])))
    out = []
    for r in routes:
        rid = r["route_id"]
        sid = best(shape_n.get((rid, "0")) or shape_n.get((rid, "1")) or {})
        pts = [(a, b) for _, a, b in sorted(shapes.get(sid, []))]
        out.append([rid, r.get("route_short_name", ""), int(r.get("route_type") or 3), (r.get("route_color") or "1D71B8").upper(),
                    best(heads.get((rid, "0"), {})), best(heads.get((rid, "1"), {})), polyline(simplify(pts)) if pts else ""])
    # detailed route shape for each direction (about 2 m accuracy): vehicles are moved along these between reports
    rs = {}
    for r in routes:
        rid = r["route_id"]
        if (r.get("route_type") or "") == "1":
            continue
        enc = []
        for d in ("0", "1"):
            pts = [(a, b) for _, a, b in sorted(shapes.get(best(shape_n.get((rid, d)) or {}), []))]
            enc.append(polyline(simplify(pts, 0.00002)) if len(pts) > 1 else "")
        if any(enc):
            rs[rid] = enc
    stops, scoords = {}, {}
    for s in rows("stops.txt"):
        stops[s["stop_id"]] = s["stop_name"]
        try:
            scoords[s["stop_id"]] = (float(s["stop_lat"]), float(s["stop_lon"]))
        except (TypeError, ValueError):
            pass
    metro = build_metro(z, mtrips, {k: [(a, b) for _, a, b in sorted(v)] for k, v in shapes.items() if k in mshapes_ids}, scoords, stops)
    services = list(rows("calendar.txt")) if "calendar.txt" in z.namelist() else []
    ms = {m["shape"]: [m["r"], polyline(m["sh"])] for m in metro}
    sc = {k: [round(a, 5), round(b, 5)] for k, (a, b) in scoords.items()}   # stop positions, so smooth playback can halt vehicles at stops
    print(f"Timetable ready: {len(out)} lines, {len(stops)} stops, {len(metro)} metro trips.", flush=True)
    return {"p": 1e5, "routes": out, "ms": ms, "sc": sc, "rs": rs}, stops, trip_dir, metro, services


# ---------------- metro: scheduled positions (Metrorex publishes no live feed) ----------------
def _secs(t):
    try:
        h, m, s = t.split(":"); return int(h) * 3600 + int(m) * 60 + int(s)
    except Exception:
        return None


def _dist(a, b):
    return (((a[0] - b[0]) * 111320) ** 2 + ((a[1] - b[1]) * 79300) ** 2) ** 0.5


def build_metro(z, mtrips, shapes, scoords, names):
    if not mtrips:
        return []
    with z.open("stop_times.txt") as fh:
        f = io.TextIOWrapper(fh, encoding="utf-8-sig")
        hdr = next(csv.reader([f.readline()]))
        ix = {k: i for i, k in enumerate(hdr)}
        for line in f:
            tid = line[:line.find(",")]
            if tid in mtrips:
                c = next(csv.reader([line]))
                mtrips[tid]["st"].append((int(c[ix["stop_sequence"]]), _secs(c[ix["arrival_time"]]), _secs(c[ix["departure_time"]]), c[ix["stop_id"]]))
    cum_cache, proj_cache, out = {}, {}, []
    for tid, m in mtrips.items():
        sh = shapes.get(m["shape"])
        st = sorted(m["st"])
        if not sh or len(sh) < 2 or len(st) < 2:
            continue
        if m["shape"] not in cum_cache:
            cum = [0.0]
            for i in range(1, len(sh)):
                cum.append(cum[-1] + _dist(sh[i - 1], sh[i]))
            cum_cache[m["shape"]] = cum
        cum = cum_cache[m["shape"]]
        key = (m["shape"], tuple(x[3] for x in st))
        if key not in proj_cache:
            ds, j0 = [], 0
            for _, _, _, sid in st:
                p = scoords.get(sid)
                if not p:
                    ds.append(None); continue
                best, bj, bt = 1e18, j0, 0.0
                for j in range(j0, len(sh) - 1):
                    a, b = sh[j], sh[j + 1]
                    vx, vy = (b[0] - a[0]) * 111320, (b[1] - a[1]) * 79300
                    wx, wy = (p[0] - a[0]) * 111320, (p[1] - a[1]) * 79300
                    L = vx * vx + vy * vy
                    t = max(0.0, min(1.0, (wx * vx + wy * vy) / L)) if L else 0.0
                    d = (wx - t * vx) ** 2 + (wy - t * vy) ** 2
                    if d < best:
                        best, bj, bt = d, j, t
                ds.append(cum[bj] + bt * (cum[bj + 1] - cum[bj])); j0 = bj
            proj_cache[key] = ds
        ds = proj_cache[key]
        # (time, distance) knots; stations without times are interpolated by distance
        knots = []
        for (seq, arr, dep, sid), d in zip(st, ds):
            if d is None:
                continue
            knots.append([arr if arr is not None else dep, dep if dep is not None else arr, d, names.get(sid, "")])
        timed = [i for i, k in enumerate(knots) if k[0] is not None]
        if len(timed) < 2:
            continue
        for a, b in zip(timed, timed[1:]):
            ta, tb, da, db = knots[a][1], knots[b][0], knots[a][2], knots[b][2]
            for i in range(a + 1, b):
                f = (knots[i][2] - da) / (db - da) if db != da else 0
                knots[i][0] = knots[i][1] = round(ta + f * (tb - ta))
        knots = [k for k in knots[timed[0]:timed[-1] + 1]]
        out.append({"id": tid, "r": m["r"], "d": m["d"], "svc": m["svc"], "shape": m["shape"], "k": knots, "t0": knots[0][0], "t1": knots[-1][1]})
    # TPBI's timetable contains some metro trips with impossible running times (an M4 run listed as taking hours).
    # Keep only trips that average at least 15 km/h and take at most 1.6x the typical time for the same stretch of track.
    import statistics
    groups = {}
    for m in out:
        m["_dur"] = max(1, m["t1"] - m["t0"]); m["_dist"] = m["k"][-1][2] - m["k"][0][2]
        groups.setdefault((m["shape"], round(m["_dist"] / 250)), []).append(m["_dur"])
    med = {g: statistics.median(v) for g, v in groups.items()}
    keep = [m for m in out if m["_dist"] / m["_dur"] >= 4.2 and m["_dur"] <= 1.6 * med[(m["shape"], round(m["_dist"] / 250))]]
    if len(keep) < len(out):
        print(f"Skipped {len(out) - len(keep)} metro trips with impossible running times in the TPBI timetable.", flush=True)
    out = keep
    for m in out:
        m["sh"], m["cum"] = shapes[m["shape"]], cum_cache[m["shape"]]
    return out


def _active(services, day):
    wd = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"][day.weekday()]
    ds = day.strftime("%Y%m%d")
    return {s["service_id"] for s in services if s.get(wd) == "1" and s.get("start_date", "0") <= ds <= s.get("end_date", "99999999")}


def _now():
    import datetime
    try:
        from zoneinfo import ZoneInfo
        return datetime.datetime.now(ZoneInfo("Europe/Bucharest"))
    except Exception:
        return datetime.datetime.now()


def metro_active(metro, services):
    """Trips running now, with their (arrival, departure, distance-along-shape, station) knots.
    The page moves each train along the full-detail track shape from these, every frame."""
    import datetime
    now = _now()
    secs = now.hour * 3600 + now.minute * 60 + now.second
    today, yday = _active(services, now), _active(services, now - datetime.timedelta(days=1))
    res = []
    for m in metro:
        for off, act in ((0, today), (86400, yday)):
            t = secs + off
            if m["svc"] in act and m["t0"] - 60 <= t <= m["t1"] + 60:
                res.append([m["r"], m["d"], m["shape"], m["id"], off, [[k[0], k[1], round(k[2], 1), k[3]] for k in m["k"]]])
                break
    return secs, res


def metro_positions(metro, services):
    import bisect, datetime, math
    now = _now()
    secs = now.hour * 3600 + now.minute * 60 + now.second
    today, yday = _active(services, now), _active(services, now - datetime.timedelta(days=1))
    res = []
    for m in metro:
        for t, act in ((secs, today), (secs + 86400, yday)):
            if m["svc"] not in act or not (m["t0"] <= t <= m["t1"]):
                continue
            k = m["k"]
            i = bisect.bisect_right([x[0] for x in k], t) - 1
            i = max(0, min(i, len(k) - 1))
            if t <= k[i][1] or i == len(k) - 1:          # dwelling at a station
                d, nxt, at = k[i][2], k[i][3], 1
            else:
                a, b = k[i], k[i + 1]
                f = (t - a[1]) / max(1, b[0] - a[1])
                d, nxt, at = a[2] + f * (b[2] - a[2]), b[3], 2
            cum, sh = m["cum"], m["sh"]
            j = max(0, min(bisect.bisect_right(cum, d) - 1, len(sh) - 2))
            seg = cum[j + 1] - cum[j]
            f = (d - cum[j]) / seg if seg else 0
            p0, p1 = sh[j], sh[j + 1]
            lat, lon = p0[0] + f * (p1[0] - p0[0]), p0[1] + f * (p1[1] - p0[1])
            hdg = (math.degrees(math.atan2((p1[1] - p0[1]) * 79300, (p1[0] - p0[0]) * 111320)) + 360) % 360
            res.append([m["r"], m["d"], round(lat, 5), round(lon, 5), round(hdg), nxt, m["id"], at])
            break
    return res




def main(out):
    import shutil
    os.makedirs(os.path.join(out, "data"), exist_ok=True)
    static, stops, _trip_dir, metro, services = load_static()
    static["stops"] = stops
    with open(os.path.join(out, "data", "static.json"), "w", encoding="utf-8") as fh:
        json.dump(static, fh, ensure_ascii=False, separators=(",", ":"))
    names, nix = [], {}
    def ni(n):
        if n not in nix:
            nix[n] = len(names); names.append(n)
        return nix[n]
    trips = [[m["r"], m["d"], m["shape"], m["svc"], [[k[0], k[1], round(k[2]), ni(k[3])] for k in m["k"]]] for m in metro]
    cal = [[s["service_id"], "".join(s.get(d, "0") for d in ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")),
            s.get("start_date", "0"), s.get("end_date", "99999999")] for s in services]
    with open(os.path.join(out, "data", "metro.json"), "w", encoding="utf-8") as fh:
        json.dump({"names": names, "cal": cal, "trips": trips}, fh, ensure_ascii=False, separators=(",", ":"))
    for f in ("index.html", "config.js", os.path.join("pollution", "index.html"), os.path.join("pollution", "air.js")):   # pollution/: air-quality trial page
        if os.path.exists(os.path.join(HERE, f)):
            os.makedirs(os.path.dirname(os.path.join(out, f)), exist_ok=True)
            shutil.copy(os.path.join(HERE, f), os.path.join(out, f))
    print("Site written to", out, flush=True)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "_site")
