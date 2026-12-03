#!/usr/bin/env python3
"""
Bucharest live transport collector.

Every 30 seconds it downloads the TPBI GTFS-Realtime vehicle feed and appends each NEW vehicle report
(one row per vehicle per report, duplicates skipped) to a gzip-compressed CSV file per day:

    <out>/2026/12/2026-12-03.csv.gz      (the date is Bucharest local time)

Columns:
    feed_ts        when the feed was published (Unix seconds, UTC)
    report_ts      when this vehicle sent the position (Unix seconds, UTC)
    vehicle_id, label, plate
    route_id, trip_id, direction_id, start_date, start_time
    lat, lon, bearing, speed_mps
    status         0 = arriving at stop, 1 = stopped at stop, 2 = moving to stop
    stop_id, stop_seq

<out>/status.json shows the last successful download, today's counts and the snapshot size.

Needs Python 3.9+ and nothing else. Data: TPBI (Transport Public București-Ilfov), https://gtfs.tpbi.ro/regional/
Their terms: free to use, must credit "Data source: TPBI (Transport Public București-Ilfov)", must not be resold.

Usage:
    python3 collector.py                      # run for ever, data in ~/bucharest-data
    python3 collector.py --once               # one download, then stop (to test)
    python3 collector.py --out /data --every 30 --raw
"""
import argparse, csv, gzip, io, json, os, signal, struct, sys, time, urllib.request
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

FEEDS = ["https://bucharestlive.bog-vidrascu.workers.dev/",            # your relay (cached, so TPBI sees less load)
         "https://gtfs.tpbi.ro/api/gtfs-rt/vehiclePositions"]           # TPBI itself, if the relay is down
TZ = ZoneInfo("Europe/Bucharest")
COLS = ["feed_ts", "report_ts", "vehicle_id", "label", "plate", "route_id", "trip_id", "direction_id", "start_date", "start_time",
        "lat", "lon", "bearing", "speed_mps", "status", "stop_id", "stop_seq"]

# ---------- minimal protobuf reader (only what GTFS-Realtime VehiclePosition needs) ----------
def fields(b, s=0, e=None):
    e = len(b) if e is None else e
    p = s
    while p < e:
        k, p = varint(b, p)
        f, w = k >> 3, k & 7
        if w == 0:
            v, p = varint(b, p)
        elif w == 2:
            n, p = varint(b, p); v = b[p:p + n]; p += n
        elif w == 5:
            v = struct.unpack_from("<f", b, p)[0]; p += 4
        elif w == 1:
            v = struct.unpack_from("<d", b, p)[0]; p += 8
        else:
            raise ValueError("unsupported wire type %d" % w)
        yield f, v

def varint(b, p):
    r = sh = 0
    while True:
        x = b[p]; p += 1
        r |= (x & 127) << sh; sh += 7
        if not x & 128:
            return r, p

def txt(v):
    return v.decode("utf-8", "replace") if isinstance(v, (bytes, bytearray, memoryview)) else ""

def parse(buf):
    feed_ts, rows = None, []
    for f, v in fields(buf):
        if f == 1:
            for g, x in fields(v):
                if g == 3: feed_ts = x
        elif f == 2:
            eid, vp = "", None
            for g, x in fields(v):
                if g == 1: eid = txt(x)
                elif g == 4: vp = x
            if vp is None:
                continue
            r = dict.fromkeys(COLS, "")
            r["vehicle_id"] = eid
            for g, x in fields(vp):
                if g == 1:                                   # trip
                    for h, y in fields(x):
                        if h == 1: r["trip_id"] = txt(y)
                        elif h == 2: r["start_time"] = txt(y)
                        elif h == 3: r["start_date"] = txt(y)
                        elif h == 5: r["route_id"] = txt(y)
                        elif h == 6: r["direction_id"] = y
                elif g == 2:                                 # position
                    for h, y in fields(x):
                        if h == 1: r["lat"] = round(y, 6)
                        elif h == 2: r["lon"] = round(y, 6)
                        elif h == 3: r["bearing"] = round(y)
                        elif h == 5: r["speed_mps"] = round(y, 1)
                elif g == 3: r["stop_seq"] = x
                elif g == 4: r["status"] = x
                elif g == 5: r["report_ts"] = x
                elif g == 7: r["stop_id"] = txt(x)
                elif g == 8:                                 # vehicle descriptor
                    for h, y in fields(x):
                        if h == 1 and not r["vehicle_id"]: r["vehicle_id"] = txt(y)
                        elif h == 1: r["_vid"] = txt(y)
                        elif h == 2: r["label"] = txt(y)
                        elif h == 3: r["plate"] = txt(y)
            if r.get("_vid"):
                r["vehicle_id"] = r.pop("_vid")
            if r["lat"] == "":
                continue
            rows.append(r)
    for r in rows:
        r["feed_ts"] = feed_ts or ""
        if r["report_ts"] == "":
            r["report_ts"] = feed_ts or ""
    return feed_ts, rows

# ---------- download ----------
def download(feeds):
    last = None
    for url in feeds:
        for attempt in range(2):
            try:
                req = urllib.request.Request(url, headers={"User-Agent": "bucharest-live collector (research archive)"})
                with urllib.request.urlopen(req, timeout=15) as resp:
                    return resp.read(), url
            except Exception as e:                           # network hiccup: try again, then the next source
                last = e
                time.sleep(2)
    raise RuntimeError("all feeds failed: %s" % last)

# ---------- storage ----------
def day_file(out, ts):
    d = datetime.fromtimestamp(ts, TZ)
    folder = os.path.join(out, d.strftime("%Y"), d.strftime("%m"))
    os.makedirs(folder, exist_ok=True)
    return os.path.join(folder, d.strftime("%Y-%m-%d") + ".csv.gz"), d.strftime("%Y-%m-%d")

def append_rows(path, rows):
    new = not os.path.exists(path)
    s = io.StringIO()
    w = csv.DictWriter(s, fieldnames=COLS, extrasaction="ignore", lineterminator="\n")
    if new:
        w.writeheader()
    w.writerows(rows)
    with open(path, "ab") as fh:                             # each write is its own gzip member; gzip, pandas and R read them as one file
        with gzip.GzipFile(fileobj=fh, mode="wb", compresslevel=9) as gz:
            gz.write(s.getvalue().encode("utf-8"))

def save_raw(out, ts, buf):
    d = datetime.fromtimestamp(ts, TZ)
    folder = os.path.join(out, "raw", d.strftime("%Y-%m-%d"))
    os.makedirs(folder, exist_ok=True)
    with gzip.open(os.path.join(folder, d.strftime("%H%M%S") + ".pb.gz"), "wb") as fh:
        fh.write(buf)

def write_status(out, st):
    tmp = os.path.join(out, "status.json.tmp")
    with open(tmp, "w") as fh:
        json.dump(st, fh, indent=1)
    os.replace(tmp, os.path.join(out, "status.json"))

# ---------- main loop ----------
def main():
    ap = argparse.ArgumentParser(description="Archive the Bucharest GTFS-Realtime vehicle feed.")
    ap.add_argument("--out", default=os.path.expanduser("~/bucharest-data"), help="folder for the data (default ~/bucharest-data)")
    ap.add_argument("--every", type=float, default=30, help="seconds between downloads (default 30)")
    ap.add_argument("--feed", action="append", help="feed URL (repeat for fallbacks); default: your relay, then TPBI")
    ap.add_argument("--raw", action="store_true", help="also keep every raw snapshot (about 3-4x more disk)")
    ap.add_argument("--once", action="store_true", help="download once, print a summary and stop")
    a = ap.parse_args()
    feeds = a.feed or FEEDS
    os.makedirs(a.out, exist_ok=True)

    stop = {"now": False}
    def quit_(*_):
        stop["now"] = True
    signal.signal(signal.SIGTERM, quit_); signal.signal(signal.SIGINT, quit_)

    seen_path = os.path.join(a.out, "seen.json")             # vehicle_id -> last report_ts written; kept on disk so a restart doesn't repeat rows
    try:
        with open(seen_path) as fh:
            seen = json.load(fh)
    except Exception:
        seen = {}
    st = {"started": datetime.now(timezone.utc).isoformat(timespec="seconds"), "day": None, "snapshots_today": 0, "rows_today": 0,
          "failures_today": 0, "last_ok": None, "last_error": None, "last_snapshot_bytes": None, "last_vehicles": None, "source": None}
    print("collecting every %gs into %s" % (a.every, a.out), flush=True)
    while not stop["now"]:
        t0 = time.time()
        try:
            buf, src = download(feeds)
            feed_ts, rows = parse(buf)
            now_ts = feed_ts or int(t0)
            fresh = []
            for r in rows:
                k, rt = r["vehicle_id"], r["report_ts"]
                if rt != "" and seen.get(k) == rt:
                    continue                                 # same report as last time: skip
                seen[k] = rt
                fresh.append(r)
            path, day = day_file(a.out, now_ts)
            if st["day"] != day:
                st.update(day=day, snapshots_today=0, rows_today=0, failures_today=0)
            if fresh:
                append_rows(path, fresh)
                tmp = seen_path + ".tmp"
                with open(tmp, "w") as fh:
                    json.dump(seen, fh)
                os.replace(tmp, seen_path)
            if a.raw:
                save_raw(a.out, now_ts, buf)
            st.update(snapshots_today=st["snapshots_today"] + 1, rows_today=st["rows_today"] + len(fresh),
                      last_ok=datetime.now(timezone.utc).isoformat(timespec="seconds"), last_snapshot_bytes=len(buf),
                      last_vehicles=len(rows), source=src, file=path, file_bytes=os.path.getsize(path) if os.path.exists(path) else 0)
            if a.once:
                print(json.dumps(st, indent=1)); write_status(a.out, st); return
        except Exception as e:
            st.update(failures_today=st["failures_today"] + 1, last_error="%s: %s" % (datetime.now(timezone.utc).isoformat(timespec="seconds"), e))
            print("error:", e, file=sys.stderr, flush=True)
            if a.once:
                sys.exit(1)
        write_status(a.out, st)
        if st["snapshots_today"] % 120 == 1:                 # about once an hour
            print("%s  %d snapshots, %d rows today, %s vehicles in the last one" % (st["day"], st["snapshots_today"], st["rows_today"], st["last_vehicles"]), flush=True)
        nxt = (int(time.time() // a.every) + 1) * a.every   # next whole 30 s mark
        while not stop["now"] and time.time() < nxt:
            time.sleep(min(1, nxt - time.time()))
    print("stopped", flush=True)

if __name__ == "__main__":
    main()
