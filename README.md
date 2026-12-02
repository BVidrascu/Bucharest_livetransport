# Bucharest transit, live in 3D

A live map of Bucharest's public transport. Every bus, tram and trolleybus that reports its position moves across a 3D model of the city, and metro trains run along their lines according to the timetable.


## What you can do

- **Watch the city move:** around 600 vehicles at a busy hour, refreshed every 15 seconds and gliding smoothly between updates.
- **Zoom into the streets:** from city level the vehicles are coloured dots; close up they become small 3D models of buses, trolleybuses, three-section trams and six-car metro trains, among the city's buildings.
- **Find a line:** search for any line number, or pick from the busiest lines right now, to show only that line and its vehicles.
- **Follow a vehicle:** click any vehicle to see where it's heading and its next stop, then follow it as it moves.
- **Filter:** show or hide trams, trolleybuses, buses, Ilfov buses, night buses and the metro.

## About the data

- **Buses, trams and trolleybuses** are live. Positions come from TPBI's open GTFS-Realtime feed and are usually seconds old. Positions older than 10 minutes are hidden by default.
- **Metro trains are not live.** Metrorex doesn't publish real-time train positions, so each train is placed where the published timetable says it should be. Delays and disruptions won't show.
- **Buildings and streets** come from OpenStreetMap. Building heights are OpenStreetMap's own, estimated where nobody has recorded one.
- **Vehicle models** are simplified shapes drawn to scale, not photographs or exact replicas. When zoomed out they're drawn larger than life so they stay visible.



The map uses MapLibre GL JS with tiles from OpenFreeMap. The page sets no cookies and has no tracking or logins.



## Credits

- **Transit data:** [TPBI – Asociația de Dezvoltare Intercomunitară pentru Transport Public București-Ilfov](https://gtfs.tpbi.ro/regional/), covering STB, Metrorex and the Ilfov operators. The feed is produced by FlashWeb IT.
- **Map data:** © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, via [OpenMapTiles](https://openmaptiles.org/) and [OpenFreeMap](https://openfreemap.org/).
- **Map rendering:** [MapLibre GL JS](https://maplibre.org/).

This is an independent, non-commercial project. It isn't affiliated with or endorsed by TPBI, STB, Metrorex or any transport operator. For official journey information, use the operators' own apps and sites.

Made by Bogdan-Adrian Vidrașcu with a lot of help from Claude.
