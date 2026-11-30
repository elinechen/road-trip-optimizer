PRAGMA foreign_keys = ON;

CREATE TABLE cities (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK (state IN ('Arizona', 'Nevada')),
    lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lon REAL NOT NULL CHECK (lon BETWEEN -180 AND 180)
);
CREATE TABLE attractions (
    id INTEGER PRIMARY KEY,
    city INTEGER NOT NULL REFERENCES cities,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lon REAL NOT NULL CHECK (lon BETWEEN -180 AND 180)
);
CREATE TABLE hotels (
    id INTEGER PRIMARY KEY,
    city INTEGER NOT NULL REFERENCES cities,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lon REAL NOT NULL CHECK (lon BETWEEN -180 AND 180)
);
CREATE TABLE city_routes (
    origin INTEGER NOT NULL REFERENCES cities,
    destination INTEGER NOT NULL REFERENCES cities,
    seconds REAL NOT NULL CHECK (seconds > 0),
    meters REAL NOT NULL CHECK (meters > 0),
    PRIMARY KEY (origin, destination),
    CHECK (origin <> destination)
);
CREATE VIEW attraction_planning AS
SELECT id, city, name, type, lat, lon,
       CASE type WHEN 'viewpoint' THEN 30 WHEN 'museum' THEN 90
                 WHEN 'trailhead' THEN 60 ELSE 45 END AS minutes,
       'estimated_default' AS source
FROM attractions;
