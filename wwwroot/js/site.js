/*
    <script src="https://cdn.jsdelivr.net/npm/turf/turf@7/turf.min.js"></script>
    <script src="https://unpkg.com/geojson2h3@latest/dist/geojson2h3.umd.js"></script>
    */
import chroma from 'https://unpkg.com/chroma-js@3.2.0/index.js';

mapboxgl.accessToken = 'pk.eyJ1Ijoid2lsc290YyIsImEiOiJjaXc1NmR6cTUwMHBnMm5yMzhhNzRtMW52In0.ngUOA-6mkUX_6Udko7N0Tw';
const map = new mapboxgl.Map({
    container: 'map',
    style: 'mapbox://styles/mapbox/light-v11',
    center: [-74.5, 40], // starting position [lng, lat]. Note that lat must be set between -90 and 90
    zoom: 9 // starting zoom
});


var geojson = JSON.parse('{ "type":"FeatureCollection","features":[] }');
var fillPaint = JSON.parse('{ "type":"FeatureCollection","features":[] }');
var maxDensity;
var zoom = map.getZoom();
var sqkm = calculateVisibleMapAreaInSqKm(map);
var h3res = getH3ResolutionForArea(sqkm / 10000);
var lastprecision = 0;

map.on('load', function () {

    map.addSource('h3-cells', {
        type: 'geojson',
        data: geojson,
    });

    map.addLayer({
        "id": "h3-cells-fill-layer",
        "type": "fill",
        "interactive": false,
        "source": "h3-cells",
        "paint": {
            'fill-color': {
                property: 'docs_per_km2_key',
                stops: [
                    [0, '#ffffff'],
                    [1, '#ffffcc'],
                    [2, '#ffeda0'],
                    [3, '#fed976'],
                    [4, '#feb24c'],
                    [5, '#fd8d3c'],
                    [6, '#fc4e2a'],
                    [7, '#e31a1c'],
                    [8, '#bd0026'],
                    [9, '#800026']
                ]
            },
            'fill-outline-color': 'rgba(0,0,0,0)',
            'fill-opacity': 0.5
        }
    });

});

// A very small degree increment to fix degenerate bounding boxes
const DEGENERATE_FIX_INCREMENT = 0.0001;
const FULL_WRAP_THRESHOLD = 359.99; // Treat any spread > this as a full 360 wrap

/**
 * Normalizes a longitude value to the standard [-180, 180] degree range.
 * This is necessary for OpenSearch compatibility.
 * @param {number} longitude The longitude value to normalize.
 * @returns {number} The normalized longitude between -180 and 180.
 */
function normalizeLongitude(longitude) {
    // The formula: (longitude + 540) % 360 - 180
    return (longitude + 540) % 360 - 180;
}

/**
 * Converts the current MapBox GL JS map view bounds into the 
 * OpenSearch geo_bounding_box query format. This includes longitude normalization 
 * and specific handling for full-globe wraps and zero-width boxes.
 *
 * @param {mapboxgl.Map} mapInstance The MapBox GL JS map object.
 * @returns {object} A dictionary structured for an OpenSearch geo_bounding_box query.
 * @throws {Error} If the map object is invalid or getBounds() fails.
 */
function convertMapboxBoundsToOpenSearch(mapInstance) {
    if (!mapInstance || typeof mapInstance.getBounds !== 'function') {
        throw new Error("Invalid MapBox GL JS map instance provided.");
    }

    // 1. Get the bounds and flatten to [westRaw, south, eastRaw, north]
    const [westRaw, south, eastRaw, north] = mapInstance.getBounds().toArray().flat();

    let west, east;

    // 2. CHECK FOR FULL GLOBAL WRAP
    const rawLonDifference = eastRaw - westRaw;

    if (rawLonDifference >= FULL_WRAP_THRESHOLD) {
        // If the map covers 360 degrees, set bounds to the absolute limits: -180 to 180.
        // This solves the issue where -180 == -180 after normalization.
        west = -180.0;
        east = 180.0;
    } else {
        // 3. Normalization for all other cases (including those crossing the Anti-Meridian)
        west = normalizeLongitude(westRaw);
        east = normalizeLongitude(eastRaw);
    }

    // 4. CHECK FOR REMAINING DEGENERATE (ZERO-AREA) BOXES
    // This handles non-full-wrap cases where floating point math still results in 0 width/height.
    if (west === east) {
        // Nudge the east boundary by a tiny amount.
        if (east + DEGENERATE_FIX_INCREMENT > 180) {
            east = east - DEGENERATE_FIX_INCREMENT; // Nudge inward
        } else {
            east = east + DEGENERATE_FIX_INCREMENT; // Nudge outward
        }
    }

    if (south === north) {
        // Nudge the north boundary by a tiny amount.
        if (north + DEGENERATE_FIX_INCREMENT > 90) {
            north = north - DEGENERATE_FIX_INCREMENT; // Nudge inward
        } else {
            north = north + DEGENERATE_FIX_INCREMENT; // Nudge outward
        }
    }

    // 5. Create the OpenSearch geo_bounding_box object
    const opensearchBbox = {
        "top_left": {
            "lat": north, // Max Latitude
            "lon": west   // Min Longitude
        },
        "bottom_right": {
            "lat": south, // Min Latitude
            "lon": east   // Max Longitude
        }
    };

    return opensearchBbox;
}

map.on('moveend', function () {
    // This code will execute every time the map finishes moving

    // Get the new center and zoom level of the map
    const newCenter = map.getCenter();
    const newZoom = map.getZoom();
    zoom = newZoom;

    sqkm = calculateVisibleMapAreaInSqKm(map);
    h3res = getH3ResolutionForArea(sqkm / 10000);

    console.log('Map has finished moving.');
    console.log(`New Center: Lng=${newCenter.lng.toFixed(4)}, Lat=${newCenter.lat.toFixed(4)}`);
    console.log(`New Zoom Level: ${newZoom.toFixed(2)}`);
    console.log(`sqkm in display: ` + sqkm);
    console.log(`get resolution: ` + h3res);

    // You can call another function here to update UI elements, 
    // fetch new data, or update the URL hash.
    //updateDataForNewView(newCenter, newZoom);
    //if (h3res != lastprecision) {
    //const bbox = map.getBounds();
    const bbox = convertMapboxBoundsToOpenSearch(map)
    queryrun($("#Query").val(), bbox.top_left.lat, bbox.bottom_right.lon, bbox.bottom_right.lat, bbox.top_left.lon, h3res);
    //}

});

/**
 * Finds the H3 resolution whose average cell area is greater than or equal to 
 * the target area in square kilometers.
 * * @param {number} targetAreaKm2 The target area in square kilometers (km^2).
 * @returns {number | null} The H3 resolution (0-15) or null if the area is 
 * larger than resolution 0.
 */
function getH3ResolutionForArea(targetAreaKm2) {
    // Lookup table of H3 resolutions and their approximate average cell areas in km^2.
    // The keys are the resolution (r0-r15) and the values are the average area (km^2).
    // This table is ordered from coarsest (largest area) to finest (smallest area).
    const averageAreaByResolution = {
        0: 4357449.0, // Resolution 0
        1: 609788.0,  // Resolution 1
        2: 86802.0,   // Resolution 2
        3: 12393.0,   // Resolution 3
        4: 1770.0,    // Resolution 4
        5: 252.9,     // Resolution 5
        6: 36.1,      // Resolution 6
        7: 5.18,      // Resolution 7
        8: 0.74,      // Resolution 8
        9: 0.105,     // Resolution 9
        10: 0.015,     // Resolution 10
        11: 0.0021,    // Resolution 11
        12: 0.00031,   // Resolution 12
        13: 0.000044,  // Resolution 13
        14: 0.0000063, // Resolution 14
        15: 0.0000009  // Resolution 15
    };

    // Edge case: If the target area is greater than the area of resolution 0, 
    // there is no matching resolution in H3.
    if (targetAreaKm2 > averageAreaByResolution[0]) {
        console.warn(`Target area of ${targetAreaKm2} km² is larger than the average H3 resolution 0 cell (approx. ${averageAreaByResolution[0]} km²).`);
        return null;
    }

    // Iterate through the resolutions (from 0 to 15)
    for (let r = 15; r >= 0; r--) {
        const area = averageAreaByResolution[r];

        // Find the first resolution whose average area is greater than or equal 
        // to the target area.
        if (area >= targetAreaKm2) {
            return r;
        }
    }

    // Should theoretically not be reached unless targetAreaKm2 is close to 0
    // and falls below the resolution 15 area (approx. 0.0000009 km^2).
    return 15;
}

function fix(colorarray) {
    var newcolors = colorarray;
    var len = newcolors.length;
    for (var i = 0; i < len; i++) {
        newcolors[i] = Math.ceil(newcolors[i]);
    }
    colors = newcolors.filter(distinct);
}

function calculateVisibleMapAreaInSqKm(map) {
    // 1. Get the visible bounding box
    const bounds = map.getBounds();

    const sw = bounds.getSouthWest();
    const ne = bounds.getNorthEast();

    // 2. Define the four corners of the bounding box
    // Note: GeoJSON Polygon format requires the first and last coordinate to be the same.
    const coordinates = [
        [sw.lng, sw.lat],
        [sw.lng, ne.lat],
        [ne.lng, ne.lat],
        [ne.lng, sw.lat],
        [sw.lng, sw.lat]
    ];

    // Create a GeoJSON Polygon Feature
    const visiblePolygon = {
        type: 'Feature',
        geometry: {
            type: 'Polygon',
            coordinates: [coordinates]
        },
        properties: {}
    };

    // 3. Calculate area in square meters using turf.js
    // turf.area() is the function you need for accurate area calculation.
    // 
    const areaInSquareMeters = turf.area(visiblePolygon);

    // 4. Convert to square kilometers
    const areaInSquareKilometers = areaInSquareMeters / 1000000;

    return areaInSquareKilometers;
}

function normalizeRingAcrossAntimeridian(ring) {
    if (!ring || ring.length === 0) return ring;

    const unwrapped = [];
    let [prevLon, prevLat] = ring[0];
    unwrapped.push([prevLon, prevLat]);

    for (let i = 1; i < ring.length; i++) {
        let [lon, lat] = ring[i];
        const delta = lon - prevLon;

        if (delta > 180) lon -= 360;
        else if (delta < -180) lon += 360;

        unwrapped.push([lon, lat]);
        prevLon = lon;
    }

    const meanLon =
        unwrapped.reduce((sum, c) => sum + c[0], 0) / unwrapped.length;

    let shift = 0;
    if (meanLon > 180) shift = -360;
    else if (meanLon < -180) shift = 360;

    if (shift !== 0) {
        for (const c of unwrapped) c[0] += shift;
    }

    unwrapped.push([...unwrapped[0]]);
    return unwrapped;
}

/**
 * Map a density to a key 0–9 using chroma-js limits.
 * `limits` is an array of length 11 (for 10 classes).
 */
function densityToChromaKey(density, limits) {
    if (!limits || !Number.isFinite(density) || density <= 0) {
        return 0; // bucket 0 for empty/zero/invalid
    }

    // chroma.limits returns like [min, ..., max] (length = numClasses + 1)
    for (let i = 0; i < limits.length - 1; i++) {
        if (density <= limits[i + 1]) return i; // 0..9
    }
    return limits.length - 2; // last bucket
}

/**
 * Build a GeoJSON FeatureCollection from H3 buckets suitable for Mapbox GL JS.
 *
 * Each H3 cell feature gets:
 *   - docs_per_km2
 *   - docs_per_km2_key  (0–9, based on chroma-js log limits up to maxDensity)
 */
function buildH3GeoJsonFromBuckets(data, buckets) {
    const {
        bbox,
        docsPerKm2ByIndex,
        center,
        maxDensity,
    } = data;

    const features = [];

    // --- 1) Collect densities & basic info ---
    const bucketInfos = [];
    const densities = [];

    for (const bucket of buckets) {
        const h3Index = bucket.key;
        if (!h3Index) continue;

        const density = docsPerKm2ByIndex[h3Index] ?? 0;
        bucketInfos.push({ bucket, h3Index, density });

        if (Number.isFinite(density) && density > 0) {
            densities.push(density);
        }
    }

    let limits = null;
    if (densities.length > 0 && maxDensity > 0) {
        // Ensure maxDensity is included as the upper bound
        densities.push(maxDensity);
        // 'l' = logarithmic mode, 10 classes → 11 breakpoints
        limits = chroma.limits(densities, 'l', 10);
    }

    // --- 2) Build cell features with docs_per_km2_key ---
    for (const { bucket, h3Index, density } of bucketInfos) {
        const boundary = h3.cellToBoundary(h3Index, true);
        if (!boundary || boundary.length === 0) continue;

        const ring = normalizeRingAcrossAntimeridian(boundary);
        const key = densityToChromaKey(density, limits);

        features.push({
            type: 'Feature',
            properties: {
                h3_index: h3Index,
                doc_count: bucket.doc_count ?? 0,
                docs_per_km2: density,
                docs_per_km2_key: key,   // <-- Mapbox uses this
                kind: 'cell',
            },
            geometry: {
                type: 'Polygon',
                coordinates: [ring],
            },
        });
    }

    // --- 3) BBox polygon feature (optional) ---
    /*
    if (bbox) {
        const tl = bbox.top_left;
        const br = bbox.bottom_right;

        const rawBboxRing = [
            [tl.lon, tl.lat], // top-left
            [br.lon, tl.lat], // top-right
            [br.lon, br.lat], // bottom-right
            [tl.lon, br.lat], // bottom-left
        ];

        const bboxRing = normalizeRingAcrossAntimeridian(rawBboxRing);

        features.push({
            type: 'Feature',
            properties: { kind: 'bbox' },
            geometry: {
                type: 'Polygon',
                coordinates: [bboxRing],
            },
        });
    }
    */

    // --- 4) Center point feature (optional) ---
    /*
    if (center) {
        features.push({
            type: 'Feature',
            properties: { kind: 'center' },
            geometry: {
                type: 'Point',
                coordinates: [center.lon, center.lat],
            },
        });
    }
    */

    // --- 5) Top-level GeoJSON bbox ---
    let geojsonBbox;
    if (bbox) {
        geojsonBbox = [
            bbox.top_left.lon,
            bbox.bottom_right.lat,
            bbox.bottom_right.lon,
            bbox.top_left.lat,
        ];
    }

    const featureCollection = {
        type: 'FeatureCollection',
        features,
    };

    if (geojsonBbox) {
        featureCollection.bbox = geojsonBbox;
    }

    return featureCollection;
}

/**
 * Given an array of { key, doc_count } objects where `key` is an H3 index,
 * return:
 *  - the overall bounding box (lat/lng)
 *  - a dictionary of doc_count per km² for each H3 index
 *
 * @param {{ key: string, doc_count: number }[]} buckets
 * @returns {{
 *   bbox: { minLat: number, minLng: number, maxLat: number, maxLng: number } | null,
 *   docsPerKm2ByIndex: Record<string, number>
 * }}
 */
// CommonJS

/**
 * Given an array of { key, doc_count } objects where `key` is an H3 index,
 * return:
 *  - bbox: object shaped for OpenSearch geo_bounding_box queries
 *  - docsPerKm2ByIndex: density (doc_count per km²) keyed by H3 index
 *  - center: doc_count-weighted centerpoint as { lat, lon }
 *
 * @param {{ key: string, doc_count: number }[]} buckets
 * @returns {{
 *   bbox: {
 *     top_left: { lat: number, lon: number },
 *     bottom_right: { lat: number, lon: number }
 *   } | null,
 *   docsPerKm2ByIndex: Record<string, number>,
 *   center: { lat: number, lon: number } | null
 * }}
 */
function getH3BoundingBoxDensityAndCenterFromBuckets(buckets) {
    if (!Array.isArray(buckets) || buckets.length === 0) {
        return {
            bbox: null,
            docsPerKm2ByIndex: {},
            center: null,
            maxDensity: 0,
        };
    }

    let minLat = Infinity;
    let minLng = Infinity;
    let maxLat = -Infinity;
    let maxLng = -Infinity;

    const docsPerKm2ByIndex = {};

    // For doc_count-weighted centerpoint on the sphere
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    let totalWeight = 0;

    // Track maximum density
    let maxDensity = 0;

    for (const bucket of buckets) {
        const h3Index = bucket.key;
        const docCount = bucket.doc_count ?? 0;
        if (!h3Index) continue; // skip malformed entries

        // --- 1) Bounding box from the cell boundary ---
        const boundary = h3.cellToBoundary(h3Index); // [[lat, lng], ...]

        for (const [lat, lng] of boundary) {
            if (lat < minLat) minLat = lat;
            if (lat > maxLat) maxLat = lat;
            if (lng < minLng) minLng = lng;
            if (lng > maxLng) maxLng = lng;
        }

        // --- 2) Density: doc_count per km² ---
        const areaKm2 = h3.cellArea(h3Index, h3.UNITS.km2);
        const density = areaKm2 > 0 ? docCount / areaKm2 : 0;
        docsPerKm2ByIndex[h3Index] = density;

        if (density > maxDensity) {
            maxDensity = density;
        }

        // --- 3) Weighted centerpoint (spherical average) ---
        if (docCount > 0) {
            const [cellLat, cellLng] = h3.cellToLatLng(h3Index); // [lat, lng] in degrees

            const latRad = (cellLat * Math.PI) / 180;
            const lngRad = (cellLng * Math.PI) / 180;

            const x = Math.cos(latRad) * Math.cos(lngRad);
            const y = Math.cos(latRad) * Math.sin(lngRad);
            const z = Math.sin(latRad);

            sumX += x * docCount;
            sumY += y * docCount;
            sumZ += z * docCount;
            totalWeight += docCount;
        }
    }

    // Build OpenSearch geo_bounding_box format:
    // top_left:     (maxLat, minLng)
    // bottom_right: (minLat, maxLng)
    const bbox =
        minLat === Infinity
            ? null
            : {
                top_left: {
                    lat: maxLat,
                    lon: minLng,
                },
                bottom_right: {
                    lat: minLat,
                    lon: maxLng,
                },
            };

    // Compute weighted centerpoint, if we have any weight
    let center = null;
    if (totalWeight > 0) {
        const avgX = sumX / totalWeight;
        const avgY = sumY / totalWeight;
        const avgZ = sumZ / totalWeight;

        const lonRad = Math.atan2(avgY, avgX);
        const hyp = Math.sqrt(avgX * avgX + avgY * avgY);
        const latRad = Math.atan2(avgZ, hyp);

        center = {
            lat: (latRad * 180) / Math.PI,
            lon: (lonRad * 180) / Math.PI,
        };
    }

    return {
        bbox,
        docsPerKm2ByIndex,
        center,
        maxDensity,
    };
}

function renderResults(data) {
    //total.value
    const hits = data.hits.total.value;

    if (hits === 0) {
        resultsDiv.innerHTML =
            `<div class="alert alert-warning">No results found.</div>`;
        return;
    }
    else {
        resultsDiv.innerHTML =
            `<div class="alert alert-warning">` + hits + `</div>`;
        return;

    }

    let html = `
                    <table class="table table-striped table-bordered table-sm">
                        <thead>
                            <tr>
                                <th>Score</th>
                                <th>Title</th>
                                <th>Content (snippet)</th>
                                <th>Index</th>
                                <th>Id</th>
                            </tr>
                        </thead>
                        <tbody>
                `;

    for (const hit of hits) {
        const score = hit._score != null ? hit._score.toFixed(3) : '';
        const doc = hit._source || {};
        const title = doc.title || '';
        const content = (doc.content || '').toString();
        const snippet = content.length > 200 ? content.substring(0, 200) + '…' : content;
        const indexName = hit._index || '';
        const id = hit._id || '';

        html += `
                        <tr>
                            <td>${score}</td>
                            <td>${escapeHtml(title)}</td>
                            <td>${escapeHtml(snippet)}</td>
                            <td>${escapeHtml(indexName)}</td>
                            <td>${escapeHtml(id)}</td>
                        </tr>
                    `;
    }

    html += `
                        </tbody>
                    </table>
                `;

    resultsDiv.innerHTML = html;
}

// Basic HTML escaping to avoid XSS from document fields
function escapeHtml(str) {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function shift(pairs, min, max) {
    pairs.forEach(function (pair, index) {
        if (pair[0] < 0) {
            pair[0] = (180 + pair[0]) + 180;
        }
    });
}

function stats(pairs) {
    var total = 0;
    var min = pairs[0][0];
    var max = pairs[0][0];
    pairs.forEach(function (pair, index) {
        total += pair[0];
        if (pair[0] < min) min = pair[0];
        if (pair[0] > max) max = pair[0];
    });
    //return [(total / pairs.length), min, max];
    return [0, min, max];
}

//Assumes normalized lat, lng pairs where lng is the first of each pair
function denormalizeArray(gj) {
    gj.forEach(function (coords, index) {
        coords.geometry.coordinates.forEach(function (pairs, index) {
            if (Math.abs(pairs[0][0]) > 160) {
                var s = stats(pairs);
                if ((s[2] - s[1]) > 180) {
                    shift(pairs);
                }
            }
        });
    });
}

function haversineDistanceKm(lat1, lon1, lat2, lon2) {
    const R = 6371; // Earth radius in km

    const toRad = (deg) => (deg * Math.PI) / 180;

    const φ1 = toRad(lat1);
    const φ2 = toRad(lat2);
    const Δφ = toRad(lat2 - lat1);
    const Δλ = toRad(lon2 - lon1);

    const a =
        Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
        Math.cos(φ1) * Math.cos(φ2) *
        Math.sin(Δλ / 2) * Math.sin(Δλ / 2);

    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return R * c;
}

/**
 * Find a bounding box that contains at least `coverage` fraction of
 * the total doc_count, by expanding outward from a given (lat, lon)
 * and adding H3 cells in order of distance from that point.
 *
 * The bbox is returned in OpenSearch geo_bounding_box format:
 * {
 *   top_left:    { lat, lon },
 *   bottom_right:{ lat, lon }
 * }
 *
 * @param {{ key: string, doc_count: number }[]} buckets
 * @param {number} centerLat  Latitude of the reference point (degrees)
 * @param {number} centerLon  Longitude of the reference point (degrees)
 * @param {number} coverage   Fraction of total doc_count to cover (default 0.98)
 * @returns {{
 *   bbox: {
 *     top_left: { lat: number, lon: number },
 *     bottom_right: { lat: number, lon: number }
 *   } | null,
 *   coverage: number,   // actual covered fraction (>= requested)
 *   selectedBuckets: { key: string, doc_count: number }[]
 * }}
 */
function getCoverageBoundingBoxFromBuckets(
    buckets,
    centerLat,
    centerLon,
    coverage = 0.98
) {
    if (!Array.isArray(buckets) || buckets.length === 0) {
        return { bbox: null, coverage: 0, selectedBuckets: [] };
    }

    // Clamp coverage to [0, 1]
    coverage = Math.max(0, Math.min(1, coverage));

    // Total docs
    const totalDocs = buckets.reduce(
        (sum, b) => sum + (b.doc_count ?? 0),
        0
    );
    if (totalDocs === 0) {
        return { bbox: null, coverage: 0, selectedBuckets: [] };
    }

    const targetDocs = totalDocs * coverage;

    // 1) Compute distance from the given coordinate to each H3 cell center
    const withDistance = buckets.map((b) => {
        const h3Index = b.key;
        let distance = Infinity;

        if (h3Index) {
            const [cellLat, cellLon] = h3.cellToLatLng(h3Index); // [lat, lon]
            distance = haversineDistanceKm(centerLat, centerLon, cellLat, cellLon);
        }

        return { bucket: b, distance };
    });

    // 2) Sort by distance ascending: closest cells first, farthest last
    withDistance.sort((a, b) => a.distance - b.distance);

    // 3) Select buckets until we reach the desired coverage of doc_count
    const selectedBuckets = [];
    let accumulatedDocs = 0;

    for (const { bucket } of withDistance) {
        selectedBuckets.push(bucket);
        accumulatedDocs += bucket.doc_count ?? 0;
        if (accumulatedDocs >= targetDocs) break;
    }

    // 4) Compute bounding box over selected buckets via H3 boundaries
    let minLat = Infinity;
    let minLng = Infinity;
    let maxLat = -Infinity;
    let maxLng = -Infinity;

    for (const bucket of selectedBuckets) {
        const h3Index = bucket.key;
        if (!h3Index) continue;

        const boundary = h3.cellToBoundary(h3Index); // [[lat, lng], ...]

        for (const [lat, lng] of boundary) {
            if (lat < minLat) minLat = lat;
            if (lat > maxLat) maxLat = lat;
            if (lng < minLng) minLng = lng;
            if (lng > maxLng) maxLng = lng;
        }
    }

    if (minLat === Infinity) {
        // Shouldn't happen if there were valid H3 keys
        return { bbox: null, coverage: 0, selectedBuckets: [] };
    }

    // 5) OpenSearch geo_bounding_box format
    const bbox = {
        top_left: {
            lat: maxLat,
            lon: minLng,
        },
        bottom_right: {
            lat: minLat,
            lon: maxLng,
        },
    };

    const actualCoverage = accumulatedDocs / totalDocs;

    return {
        bbox,
        coverage: actualCoverage,
        selectedBuckets,
    };
}

async function queryrun(q, lat1, lon1, lat2, lon2, p) {
    lastprecision = (p == null ? 2 : p)
    var body;

    if (lastprecision != 2) {

        body = {
            Query: q,
            Lat1: lat1,
            Lat2: lat2,
            Lon1: lon1,
            Lon2: lon2,
            precision: lastprecision
        }
    }
    else {

        body = {
            Query: q,
            precision: lastprecision
        }
    }


    try {
        const response = await fetch('/api/geohexsearch/search', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(body)
        });

        if (!response.ok) {
            const errorText = await response.text();
            statusDiv.innerHTML =
                `<div class="alert alert-danger">
                                OpenSearch error (HTTP ${response.status}):<br/>
                                <pre>${escapeHtml(errorText)}</pre>
                             </div>`;
            return;
        }

        const data = await response.json();
        const h3info = getH3BoundingBoxDensityAndCenterFromBuckets(data.aggregations.h3_grid.buckets);
        const geojson = buildH3GeoJsonFromBuckets(h3info, data.aggregations.h3_grid.buckets);
        const opensearchbbox = getCoverageBoundingBoxFromBuckets(data.aggregations.h3_grid.buckets, h3info.center.lat, h3info.center.lon, 0.98);

        maxDensity = geojson.features
            .filter(f => f.properties && f.properties.kind === 'cell')
            .reduce((max, f) => {
                const d = f.properties.docs_per_km2 || 0;
                return d > max ? d : max;
            }, 0);

        console.log(h3info);
        console.log(geojson);

        renderResults(data);

        if (h3info.bbox == null) return;

        const bounds = [[opensearchbbox.bbox.bottom_right.lon, opensearchbbox.bbox.top_left.lat], [opensearchbbox.bbox.top_left.lon, opensearchbbox.bbox.bottom_right.lat]];

        console.log(bounds);


        //denormalizeArray(geojson.features);
        map.getSource('h3-cells').setData(geojson);
        //console.log(map.getLayer('h3-fill'));
        //map.setPaintProperty('h3-fill',fillPaint);
        /*
                if (Math.abs(opensearchbbox.bbox.bottom_right.lon - opensearchbbox.bbox.top_left.lon) > 160 || Math.abs(opensearchbbox.bbox.top_left.lat - opensearchbbox.bbox.bottom_right.lat) > 65) {
                    map.flyTo({
                        center: [h3info.center.lon, h3info.center.lat],
                        zoom: 3
                    });
                }
                else {
                    map.fitBounds(bounds, {
                        // Optional: Customize the animation and padding
                        padding: { top: 50, bottom: 50, left: 50, right: 50 }, // Add padding (in pixels)
                        duration: 2000, // Animate over 2 seconds (2000ms)
                        maxZoom: 14 // Don't zoom in closer than this level
                    });
                }
        
                map.flyTo({
                    center: [h3info.center.lon, h3info.center.lat],
                    zoom: 3
                });
        */

        console.log(h3info);
        statusDiv.innerHTML =
            `<div class="alert alert-info">
                            Took ${data.took} ms, total hits: ${data.hits?.total?.value ?? 0}
                         </div>`;
    } catch (err) {
        /*
        statusDiv.innerHTML =
            `<div class="alert alert-danger">
                            Request failed: ${escapeHtml(err.toString())}
                         </div>`;
                         */
        console.log(err);
    }
}


$(document).ready(function () {

    $("#btnSearch").click(function () {
        queryrun($("#Query").val());

    });
});