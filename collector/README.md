# Collector: archive the live data every 30 seconds

`collector.py` downloads the TPBI vehicle feed every 30 seconds and saves every new vehicle report to one compressed CSV file per day:

```
~/bucharest-data/2026/12/2026-12-03.csv.gz
```

Each row is one position report from one vehicle. Columns:

| column | meaning |
|---|---|
| `feed_ts`, `report_ts` | when the feed was published / when the vehicle sent this position (Unix seconds, UTC) |
| `vehicle_id`, `label`, `plate` | which vehicle |
| `route_id`, `trip_id`, `direction_id`, `start_date`, `start_time` | which line and trip (`route_id` matches `routes.txt` in the TPBI timetable). TPBI leaves `start_time` empty |
| `lat`, `lon`, `bearing`, `speed_mps` | where it was and which way it faced |
| `status`, `stop_id`, `stop_seq` | 0 = arriving at, 1 = stopped at, 2 = on its way to the stop `stop_id` |

Reports that haven't changed since the last download are skipped, so nothing is stored twice.

The CSV holds IDs only. Names (stops, line numbers, trip destinations) are in TPBI's static timetable, a GTFS zip that the collector also saves once a day, keeping a new copy only when TPBI changes it:

```
~/bucharest-data/timetable/2026-12-03.zip     the timetable as first seen that day (stops.txt, routes.txt, trips.txt, shapes.txt …)
~/bucharest-data/timetable/days.csv           date, zip file in force that day, sha256: one line per day collected
```

`status.json` in the same folder shows the last successful download, today's counts and how big one snapshot of the feed is.

It needs only Python 3.9 or newer, no extra packages, and it runs on any computer that stays on. The steps below set it up on a free Google Cloud server.

**Data credit.** TPBI's terms let you use the data for free, including in research, as long as anything you publish shows **"Data source: TPBI (Transport Public București-Ilfov)"** and the data is never resold.

## 1. Create the free server (Google Cloud, about 15 minutes)

1. Go to [console.cloud.google.com](https://console.cloud.google.com), sign in, and create a project (for example `bucharest-live`). Google asks for a card to turn on billing. The server below stays inside the **free tier**, so nothing is charged.
2. Recommended: go to **Billing → Budgets & alerts** and create a budget of **1 USD** with email alerts, so you'd hear about it if anything ever cost money.
3. Go to **Compute Engine → VM instances → Create instance** and set:
   - **Region:** `us-central1` (Iowa), `us-east1` or `us-west1`. Only these three are free.
   - **Machine type:** `e2-micro`.
   - **Boot disk → Change:** Debian 12, disk type **Standard persistent disk**, size **30 GB**. "Balanced" disks are not free.
   - Leave everything else as it is and click **Create**.
4. When it's running, click **SSH** next to it. A terminal opens in your browser.

## 2. Install the collector (copy and paste into that terminal)

```bash
curl -fsSLO https://raw.githubusercontent.com/BVidrascu/Bucharest_livetransport/main/collector/collector.py
python3 collector.py --once
```

The second line should print a summary with `"last_vehicles"` in the hundreds. If it does, make it run for ever, including after reboots:

```bash
sudo tee /etc/systemd/system/bucharest-collector.service >/dev/null <<EOF
[Unit]
Description=Bucharest live transport collector
After=network-online.target
Wants=network-online.target

[Service]
User=$USER
ExecStart=/usr/bin/python3 $HOME/collector.py --out $HOME/bucharest-data --every 30
Restart=always
RestartSec=15

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now bucharest-collector
```

Check on it any time:

```bash
systemctl status bucharest-collector      # should say "active (running)"
cat ~/bucharest-data/status.json          # last download, rows today, snapshot size
du -sh ~/bucharest-data                   # how much disk it uses so far
```

To update to a newer `collector.py` from this repository (data already collected is kept):

```bash
cd ~ && curl -fsSLO https://raw.githubusercontent.com/BVidrascu/Bucharest_livetransport/main/collector/collector.py && sudo systemctl restart bucharest-collector
```

## 3. Get the data onto your computer

- **A few days:** the download box needs the full path. In the SSH window, `ls -d $HOME/bucharest-data/*/*/*.csv.gz $HOME/bucharest-data/timetable/*` lists the files with full paths (they look like `/home/your_name/bucharest-data/2026/12/2026-12-03.csv.gz`). Copy one, click the gear icon, choose **Download file**, and paste it.
- **Everything at once:** install the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install) on your Mac, then run:
  ```bash
  gcloud compute scp --recurse INSTANCE-NAME:~/bucharest-data ~/Desktop/ --zone us-central1-a
  ```
  The free tier includes 1 GB a month of downloads from the server. Downloading about one month of data at a time stays inside that.

Reading the data in Python:

```python
import pandas as pd, glob
df = pd.concat(pd.read_csv(f) for f in sorted(glob.glob("bucharest-data/2026/12/*.csv.gz")))
df["time"] = pd.to_datetime(df.report_ts, unit="s", utc=True).dt.tz_convert("Europe/Bucharest")
```

Adding stop names and line numbers from the timetable that applied that day (R):

```r
d    <- read.csv(gzfile("2026-12-03.csv.gz"), colClasses = c(stop_id = "character", route_id = "character"))
days <- read.csv("timetable/days.csv")
z    <- file.path("timetable", days$file[days$date == "2026-12-03"])
stops  <- read.csv(unz(z, "stops.txt"),  colClasses = "character")[, c("stop_id", "stop_name")]
routes <- read.csv(unz(z, "routes.txt"), colClasses = "character")[, c("route_id", "route_short_name")]
d <- merge(merge(d, stops, all.x = TRUE), routes, all.x = TRUE)
d$time <- as.POSIXct(d$report_ts, origin = "1970-01-01", tz = "Europe/Bucharest")
```

## How much disk it needs

`status.json` shows the real numbers after the first day. As a rough guide: Bucharest has about 700 vehicles on the road at busy times, and one report per vehicle every 30 seconds is at most about 2 million rows a day. Compressed, that is a few tens of MB a day, so the 30 GB free disk lasts a long time. Timetable copies add only a few MB each time TPBI changes the timetable. If it ever gets full, delete or download old months (`rm -r ~/bucharest-data/2026/12`).

`--raw` also keeps every original feed snapshot as received, in case you ever need fields the CSV leaves out. It uses several times more disk, so it's off by default.

## Running it somewhere else

The same file works on a Mac, a Raspberry Pi or a university server. Run `python3 collector.py`, and it collects for as long as that machine is on and awake. A Mac that goes to sleep will leave gaps.
