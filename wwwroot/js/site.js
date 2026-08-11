/*
    <script src="https://cdn.jsdelivr.net/npm/turf/turf@7/turf.min.js"></script>
    <script src="https://unpkg.com/geojson2h3@latest/dist/geojson2h3.umd.js"></script>
    */
import chroma from 'https://unpkg.com/chroma-js@3.2.0/index.js';

mapboxgl.accessToken = 'pk.eyJ1Ijoid2lsc290YyIsImEiOiJjaXc1NmR6cTUwMHBnMm5yMzhhNzRtMW52In0.ngUOA-6mkUX_6Udko7N0Tw';
const map = new mapboxgl.Map({
    container: 'map',
    //style: 'mapbox://styles/mapbox/light-v9',
    style: 'mapbox://styles/mapbox/light-v11',
    center: [-74.5, 40], // starting position [lng, lat]. Note that lat must be set between -90 and 90
    zoom: 9 // starting zoom
});


var geojson = JSON.parse('{ "type":"FeatureCollection","features":[] }');
var fillPaint = JSON.parse('{ "type":"FeatureCollection","features":[] }');
var maxDensity;
var zoom = map.getZoom();
var sqkm = bboxSurfaceAreaKm2(visibleGlobeToOpenSearchBBox(map));
var h3res = getH3ResolutionForArea(sqkm / 10000);
var lastprecision = 0;
var lastbbox;
var lastquery;


var size = 100;

var pulsingDot = {
    width: size,
    height: size,
    data: new Uint8Array(size * size * 4),

    onAdd: function () {
        var canvas = document.createElement('canvas');
        canvas.width = this.width;
        canvas.height = this.height;
        this.context = canvas.getContext('2d');
    },

    render: function () {
        var duration = 1000;
        var t = (performance.now() % duration) / duration;

        var radius = size / 2 * 0.3;
        var outerRadius = size / 2 * 0.7 * t + radius;
        var context = this.context;

        // draw outer circle
        context.clearRect(0, 0, this.width, this.height);
        context.beginPath();
        context.arc(this.width / 2, this.height / 2, outerRadius, 0, Math.PI * 2);
        context.fillStyle = 'rgba(150, 150, 255,' + (1 - t) + ')';
        context.fill();

        // draw inner circle
        context.beginPath();
        context.arc(this.width / 2, this.height / 2, radius, 0, Math.PI * 2);
        context.fillStyle = 'rgba(100, 100, 255, 1)';
        context.strokeStyle = 'white';
        context.lineWidth = 2 + 4 * (1 - t);
        context.fill();
        context.stroke();

        // update this image's data with data from the canvas
        this.data = context.getImageData(0, 0, this.width, this.height).data;

        // keep the map repainting
        map.triggerRepaint();

        // return `true` to let the map know that the image was updated
        return true;
    }
};

map.on('load', function () {

    map.addSource('h3-cells', {
        type: 'geojson',
        data: geojson,
    });

    map.addImage('pulsing-dot', pulsingDot, {
        pixelRatio: 2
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

    map.addLayer({
        "id": "points",
        "type": "symbol",
        "source": {
            "type": "geojson",
            "data": {
                "type": "FeatureCollection",
                "features": [{
                    "type": "Feature",
                    "geometry": {
                        "type": "Point",
                        "coordinates": [0, 0]
                    }
                }]
            }
        },
        "layout": {
            "icon-image": "pulsing-dot"
        }
    });

});

/**
 * Return a 12-point polygon outlining the current map view (clockwise).
 * Automatically detects and corrects antimeridian wrapping if needed.
 *
 * Output: GeoJSON Polygon (closed by default).
 *
 * @param {mapboxgl.Map} map
 * @param {object} [opts]
 * @param {boolean} [opts.close=true] - Close the ring by repeating the first point.
 * @param {boolean} [opts.autoAntimeridian=true] - Detect and unwrap longitudes when the viewport crosses the antimeridian.
 * @returns {import('geojson').Polygon}
 */
function viewportPolygon12(map, opts = {}) {
    const { close = true, autoAntimeridian = true } = opts;

    const canvas = map.getCanvas();
    const w = canvas.width;
    const h = canvas.height;

    const f = [0, 1 / 3, 2 / 3, 1];

    const ll = (x, y) => {
        const p = map.unproject([x, y]);
        return [p.lng, p.lat];
    };

    // 12 points clockwise, starting at top-left
    const ring = [];

    // Left edge (top -> bottom)
    ring.push(ll(0, 0));
    ring.push(ll(0, f[1] * h));
    ring.push(ll(0, f[2] * h));
    ring.push(ll(0, h));

    // Bottom edge (left -> right)
    ring.push(ll(f[1] * w, h));
    ring.push(ll(f[2] * w, h));
    ring.push(ll(w, h));

    // Right edge (bottom -> top)
    ring.push(ll(w, f[2] * h));
    ring.push(ll(w, f[1] * h));
    ring.push(ll(w, 0));

    // Top edge (right -> left)
    ring.push(ll(f[2] * w, 0));
    ring.push(ll(f[1] * w, 0));

    // Auto-detect antimeridian wrap and unwrap if needed
    if (autoAntimeridian && ringCrossesAntimeridian(ring, /*considerClosure=*/close)) {
        unwrapRingLongitudesInPlace(ring);
    }

    if (close) ring.push([...ring[0]]);

    return {
        type: "Polygon",
        coordinates: [ring],
    };
}

/**
 * Detect whether adjacent points jump across the antimeridian.
 * If any adjacent longitude delta exceeds 180°, we consider it wrapped.
 *
 * @param {Array<[number, number]>} ring - array of [lng,lat]
 * @param {boolean} considerClosure - also check last->first edge
 */
function ringCrossesAntimeridian(ring, considerClosure) {
    const n = ring.length;
    if (n < 2) return false;

    const maxJump = 180;

    for (let i = 1; i < n; i++) {
        const d = Math.abs(ring[i][0] - ring[i - 1][0]);
        if (d > maxJump) return true;
    }

    if (considerClosure) {
        const dClose = Math.abs(ring[0][0] - ring[n - 1][0]);
        if (dClose > maxJump) return true;
    }

    return false;
}

/**
 * Mutates ring coords [lng,lat] so adjacent points differ by <= 180 deg.
 * This “unwraps” longitude so the polygon is continuous across the antimeridian.
 */
function unwrapRingLongitudesInPlace(ring) {
    for (let i = 1; i < ring.length; i++) {
        const prev = ring[i - 1][0];
        let lng = ring[i][0];

        // Shift lng by +/-360 until it's closest to prev
        while (lng - prev > 180) lng -= 360;
        while (lng - prev < -180) lng += 360;

        ring[i][0] = lng;
    }
}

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
 * Compute surface area (km²) of an OpenSearch geo_bounding_box-style rectangle
 * on a spherical Earth.
 *
 * bbox = { top_left:{lat,lon}, bottom_right:{lat,lon} }
 * Supports antimeridian-crossing boxes where top_left.lon > bottom_right.lon.
 */
function bboxSurfaceAreaKm2(bbox, earthRadiusKm = 6371.0088) {
    const clampLat = (v) => Math.max(-90, Math.min(90, v));
    const wrapLon = (lon) => {
        let x = ((((lon + 180) % 360) + 360) % 360) - 180; // [-180, 180)
        if (x === -180 && lon > 0) x = 180;                // keep +180 when relevant
        return x;
    };
    const toRad = (deg) => (deg * Math.PI) / 180;

    // Ensure north/south are correct even if caller swaps them
    const northDeg = clampLat(Math.max(bbox.top_left.lat, bbox.bottom_right.lat));
    const southDeg = clampLat(Math.min(bbox.top_left.lat, bbox.bottom_right.lat));

    const leftDeg = wrapLon(bbox.top_left.lon);
    const rightDeg = wrapLon(bbox.bottom_right.lon);

    // Δλ in degrees, wrapped to [0, 360)
    let dLonDeg = rightDeg - leftDeg;
    if (dLonDeg < 0) dLonDeg += 360;

    const north = toRad(northDeg);
    const south = toRad(southDeg);
    const dLon = toRad(dLonDeg);

    // Area of lat-lon rectangle on a sphere: R^2 * Δλ * (sin φN − sin φS)
    const area = earthRadiusKm * earthRadiusKm * dLon * (Math.sin(north) - Math.sin(south));
    return Math.abs(area);
}

// Example:
// const areaKm2 = bboxSurfaceAreaKm2(bbox);

function visibleGlobeToOpenSearchBBox(map, opts = {}) {
    const {
        edgeStepPx = 4,        // dense edge sampling fixes "missing bottom"
        gridStepPx = 48,       // interior sampling for robustness
        epsilonPx = 3.0,       // looser "on-globe" test
        latMarginDeg = 0,   // small safety pad (tune)
    } = opts;

    const canvas = map.getCanvas();
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;

    const to360 = (lon) => ((lon % 360) + 360) % 360;
    const to180 = (lon360) => {
        let x = (((lon360 + 180) % 360) + 360) % 360 - 180; // [-180,180)
        if (x === -180 && lon360 > 180) x = 180;
        return x;
    };

    const pts = [];

    const acceptIfOnGlobe = (x, y) => {
        const ll = map.unproject([x, y]);
        const p2 = map.project(ll);
        if (Number.isFinite(p2.x) && Number.isFinite(p2.y)) {
            const dx = p2.x - x;
            const dy = p2.y - y;
            if (Math.hypot(dx, dy) <= epsilonPx) pts.push(ll);
        }
    };

    // 1) sample all four edges densely (this fixes missing extremes)
    for (let x = 0; x <= W; x += edgeStepPx) {
        acceptIfOnGlobe(x, 0);
        acceptIfOnGlobe(x, H);
    }
    for (let y = 0; y <= H; y += edgeStepPx) {
        acceptIfOnGlobe(0, y);
        acceptIfOnGlobe(W, y);
    }

    // 2) sample interior grid more coarsely (helps when edges are partly off-globe)
    for (let y = gridStepPx; y < H; y += gridStepPx) {
        for (let x = gridStepPx; x < W; x += gridStepPx) {
            acceptIfOnGlobe(x, y);
        }
    }

    // fallback
    if (pts.length < 3) {
        const b = map.getBounds();
        return {
            top_left: { lat: b.getNorth(), lon: b.getWest() },
            bottom_right: { lat: b.getSouth(), lon: b.getEast() },
        };
    }

    // lat bounds
    let minLat = 90, maxLat = -90;
    const lons360 = [];

    for (const ll of pts) {
        if (ll.lat < minLat) minLat = ll.lat;
        if (ll.lat > maxLat) maxLat = ll.lat;
        lons360.push(to360(ll.lng));
    }

    // safety padding so you don't clip edge cells
    minLat = Math.max(-90, minLat - latMarginDeg);
    maxLat = Math.min(90, maxLat + latMarginDeg);

    // smallest longitude arc covering all points
    lons360.sort((a, b) => a - b);

    let maxGap = -1;
    let gapStart = 0;

    for (let i = 0; i < lons360.length; i++) {
        const a = lons360[i];
        const b = (i === lons360.length - 1) ? lons360[0] + 360 : lons360[i + 1];
        const gap = b - a;
        if (gap > maxGap) {
            maxGap = gap;
            gapStart = i;
        }
    }

    const start360 = lons360[(gapStart + 1) % lons360.length];
    const end360 = lons360[gapStart];
    const crosses0 = start360 > end360;

    // Encode dateline-crossing by making left > right if we cross 0°
    const leftLon = to180(start360);
    const rightLon = to180(end360);

    return {
        top_left: { lat: maxLat, lon: crosses0 ? leftLon : leftLon },
        bottom_right: { lat: minLat, lon: crosses0 ? rightLon : rightLon },
    };
}


map.on('moveend', function () {
    // This code will execute every time the map finishes moving

    // Get the new center and zoom level of the map
    const newCenter = map.getCenter();
    const newZoom = map.getZoom();
    zoom = newZoom;

    sqkm = bboxSurfaceAreaKm2(visibleGlobeToOpenSearchBBox(map));
    h3res = getH3ResolutionForArea(sqkm / 10000);

    console.log('Map has finished moving.');
    console.log(`New Center: Lng=${newCenter.lng.toFixed(4)}, Lat=${newCenter.lat.toFixed(4)}`);
    console.log(`New Zoom Level: ${newZoom.toFixed(2)}`);
    console.log(`sqkm in display: ` + sqkm);
    console.log(`get resolution: ` + h3res);
    console.log("map polygon:");
    console.log(viewportPolygon12(map));

    // You can call another function here to update UI elements, 
    // fetch new data, or update the URL hash.
    //updateDataForNewView(newCenter, newZoom);
    //if (h3res != lastprecision) {
    //const bbox = map.getBounds();

    const bbox = visibleGlobeToOpenSearchBBox(map);
    if ((h3res > 2 && JSON.stringify(lastbbox) != JSON.stringify(bbox)) || h3res != lastprecision) {
        lastbbox = bbox;
        queryrun(lastquery, bbox, h3res);

    }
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


var features = {};

async function getFinalUrl(url) {
    try {
        // We use 'follow' so the browser completes the redirect chain
        // This gives us the final URL and the final status code
        const response = await fetch(url, {
            method: 'GET', // Or 'HEAD' if the server supports it and you just want the status
            redirect: 'follow'
        });

        // 1. Check for 4xx or 5xx errors
        if (!response.ok) {
            console.warn(`URL failed with status ${response.status}: ${url}`);
            return null; // Return null so we can skip this image in the UI
        }

        // 2. Return the final resolved URL
        return response.url;

    } catch (error) {
        // This catches Network errors or CORS blocks
        console.error("Network or CORS error for URL:", url);
        return null;
    }
}

function scrollToTopLeft(elementId) {
    const element = document.getElementById(elementId);

    if (element) {
        element.scrollTo({
            top: 0,
            left: 0,
            behavior: 'smooth' // Use 'auto' for an instant jump
        });
    }
}

/**
 * Fetches specimen metadata from the iDigBio API.
 * @param {string} uuid - The unique identifier for the record.
 * @returns {Promise<Object|null>} The processed JSON data or null if an error occurs.
 */
async function getMediaMetadata(uuid) {
    const url = `https://api.idigbio.org/v2/view/${uuid}`;

    try {
        const response = await fetch(url);

        // Check if the HTTP request was successful (status 200-299)
        if (!response.ok) {
            //throw new Error(`HTTP error! Status: ${response.status}`);
            return null;
        }

        const json = await response.json();

        // Log key data points for confirmation
        //console.log("Metadata Retrieved:", json.data["ac:providerManagedID"]);
        //console.log("Image URL:", json.data["ac:accessURI"]);

        return json;
    } catch (error) {
        console.error("Failed to fetch specimen data:", error);
        return null;
    }
}

/**
 * Generates an HTML string for an iDigBio thumbnail with custom ID and styling.
 * @param {string} uuid - The unique identifier for the media.
 * @param {string} elementId - The ID to be assigned to the img tag.
 * @returns {string} The formatted HTML string.
 */
function getThumbnailHtml(uuid, sn, elementId) {
    const baseUrl = "https://api.idigbio.org/v2/media/";
    const thumbUrl = `${baseUrl}${uuid}?size=thumbnail`;
    const fullUrl = `${baseUrl}${uuid}?size=fullsize`;

    return `
    <img 
      id="${elementId}"
      class="rec img-thumbnail clickable-thumb"
      src="${thumbUrl}" 
      alt="image of ${sn}" 
      style="max-height:160px; min-height:160px; object-fit: cover; cursor: pointer;"
      onclick="window.open('${fullUrl}', '_blank')"
      onerror="this.style.display='none'"
    />`.trim();
}

/**
 * Normalizes a date using the 'gte' property of a range object.
 * @param {Object|string} rawDateInput - The object containing { gte, lte } or a raw string.
 * @param {string} outputFormat - The desired normalized format.
 * @returns {Moment} - A Moment.js date object.
 */
function normalizeDate(rawDateInput, outputFormat = 'YYYY-MM-DD') {
    // 1. Handle empty, null, or undefined values safely
    if (!rawDateInput) {
        return moment.invalid();
    }

    let dateStr = '';

    // 2. Check if the input is an object containing the 'gte' property
    if (typeof rawDateInput === 'object' && rawDateInput !== null) {
        // Fallback to 'lte' if 'gte' is missing, otherwise stringify
        dateStr = rawDateInput.gte ? String(rawDateInput.gte).trim() : (rawDateInput.lte ? String(rawDateInput.lte).trim() : '');
    } else {
        // If it's already a string/number, handle it normally
        dateStr = String(rawDateInput).trim();
    }

    // If no usable string was extracted, fail early
    if (!dateStr) {
        return moment.invalid();
    }

    // --- PREPROCESSING FOR SPECIAL FORMATS ---

    // A. Handle Date Ranges separated by slashes (if still present in gte)
    if (dateStr.includes('/')) {
        dateStr = dateStr.split('/')[0];
    }

    // B. Handle "Zeroed" Fuzzy Dates (e.g., "1986-12-00")
    if (dateStr.endsWith('-00')) {
        dateStr = dateStr.replace('-00', '-01');
    }

    // --- PARSING STATE ---

    // Added ISO_8601 to safely catch standard JSON timestamp formats like "1987-08-21T00:00:00"
    const knownFormats = [
        moment.ISO_8601,
        "YYYY-MM-DD",
        "D/M/YYYY",
        "MM/DD/YYYY",
        "DD-MM-YYYY",
        "YYYY-MM",
        "YYYY",
        "YYYY/MM/DD",
        "X"
    ];

    // Try strict parsing first
    let parsedDate = moment(dateStr, knownFormats, true);

    // Loose fallback if strict parsing misses anything
    if (!parsedDate.isValid()) {
        parsedDate = moment(dateStr);
    }

    if (!parsedDate.isValid()) {
        console.log("COULD NOT PARSE DATE:", rawDateInput);
    }

    return parsedDate;
}

async function present(d, i) {
    var markup = "";
    if (d == undefined) return;

    // We use a for...of loop to allow the use of 'await' inside the loop
    for (const rec of d.hits) {
        features[rec._id] = {
            geometry: rec._source.geopoint,
            basisofrecord: rec._source.basisofrecord,
            "class": rec._source["class"],
            datecollected: normalizeDate(rec._source.datecollected),
            family: rec._source.family,
            genus: rec._source.genus,
            kingdom: rec._source.kingdom,
            order: rec._source.order,
            phylum: rec._source.phylum,
            scientificname: rec._source.indexData["dwc:scientificName"],
            scientificnameauthorship: rec._source.indexData["dwc:scientificNameAuthorship"],
            specificepithet: rec._source.specificepithet
        };

        var id = rec._id;

        if (i != true) {
            // Records View
            markup += "<div class='row rec border-bottom' style='cursor: pointer' id='" + id + "'>";
            markup += "<div class='col-4'><span><b><i>" + features[id].scientificname + "</i></b>" + (features[id].scientificnameauthorship !== undefined ? " " + features[id].scientificnameauthorship : "") + "</span></div><div class='col-6'><span>" + features[id].family + " > " + features[id].order + " > " + features[id]["class"] + " > " + features[id].phylum + " > " + features[id].kingdom + "</span></div>";
            markup += "<div class='col-2'><span>";
            if (rec._source.geopoint !== undefined) {
                markup += "<i class='fa fa-map-marker text-secondary' aria-hidden='true'></i>&nbsp;";
            }
            if (rec._source.hasImage == true) {
                markup += "<i class='fas fa-images text-secondary' aria-hidden='true'></i>&nbsp;";
            }
            markup += "</span></div>";
            //markup += "<div class='col-6'><span>" + features[id].basisofrecord + " <strong><em><small>" + ((moment.isMoment(features[id].datecollected) && features[id].datecollected.isValid()) ? features[id].datecollected.format('LL') : "INVALID DATE") + "</small></em></strong></span></div><div class='col-6'></div></div>";
            markup += "<div class='col-6'><span>" + features[id].basisofrecord + " <strong><em><small>(" + features[id].datecollected.format('LL') + ")</small></em></strong></span></div><div class='col-6'></div></div>";
            //console.log('EVENT DATE ' + features[id].datecollected.format('LL'));
        } else {
            // Images View
            // ... inside the 'else' block of your present function ...
            if (rec._source.hasImage == true) {
                var index = 1;
                for (const element of rec._source.mediarecords) {
                    //var directApiUrl = "https://api.idigbio.org/v2/media/" + element + "?size=webview";
                    //var directApiUrl = "https://api.idigbio.org/v2/media/" + element + "?size=thumbnail";

                    //markup += "<img id='" + id + "' src='" + directApiUrl + "' class='img-thumbnail' style='max-height:160px; min-height:160px; object-fit: cover;' onerror='this.style.display=\"none\"' />";

                    // Add it to your webpage
                    markup += getThumbnailHtml(element, features[id].scientificname, id + "_" + index++);

                    /*
                    const myResult = await getMediaMetadata(element);

                    if (myResult) {
                        var isImage = false;
                        if (myResult.data !== undefined) {
                            if (myResult.data["dcterms:format"] !== undefined)
                                isImage = ("image" === myResult.data["dcterms:format"].split('/')[0].toLowerCase());
                            else if (myResult.data["dc:format"] !== undefined)
                                isImage = ("image" === myResult.data["dc:format"].split('/')[0].toLowerCase());
                            else if (myResult.data["dc:type"] !== undefined)
                                isImage = ("image" === myResult.data["dc:type"].toLowerCase());
                        }
                        else {
                            console.log("mime type property isn't defined!")
                            console.log(myResult.data);
                        }
                        if (isImage) {
                            markup += getThumbnailHtml(element, id + "_" + index++);
                        }
                    }
                    */
                }

            }
        }
    }

    // UI Logic
    console.log("Setting max height of resultsDiv...");
    const listParentHeight = $("#listparent").height();
    const inputGroupHeight = $('#listparent').find('.input-group.mb-3').first().outerHeight(true);
    document.querySelector("#resultsDiv").style.maxHeight = (listParentHeight - inputGroupHeight - 60) + "px";

    // Inject markup and bind events
    $("#resultsDiv").html(markup);


    // Event bindings for the newly created elements
    $("div.rec").mouseenter(function (e) {
        $(this).addClass("highlight-selector");
        const feature = features[$(this)[0].id];
        if (feature && feature.geometry !== undefined) {
            var fc = {
                "type": "FeatureCollection",
                "features": [{
                    "type": "Feature",
                    "geometry": {
                        "type": "Point",
                        "coordinates": [feature.geometry.lon, feature.geometry.lat]
                    }
                }]
            };
            map.getSource('points').setData(fc);
            map.setLayoutProperty('points', 'visibility', 'visible');
            if (lastprecision == 2) {
                map.flyTo({
                    center: [feature.geometry.lon, feature.geometry.lat],
                    zoom: 2.5,
                    essential: true
                });
            }
        } else {
            map.setLayoutProperty('points', 'visibility', 'none');
        }
    });

    $("div.rec").mouseleave(function (e) {
        $(this).removeClass("highlight-selector");
        map.setLayoutProperty('points', 'visibility', 'none');
    });

    // Event bindings for the newly created elements
    $("img.rec").mouseenter(function (e) {
        $(this).addClass("highlight-selector");
        const feature = features[$(this)[0].id.split('_')[0]];
        if (feature && feature.geometry !== undefined) {
            var fc = {
                "type": "FeatureCollection",
                "features": [{
                    "type": "Feature",
                    "geometry": {
                        "type": "Point",
                        "coordinates": [feature.geometry.lon, feature.geometry.lat]
                    }
                }]
            };
            map.getSource('points').setData(fc);
            map.setLayoutProperty('points', 'visibility', 'visible');
            if (lastprecision == 2) {
                map.flyTo({
                    center: [feature.geometry.lon, feature.geometry.lat],
                    zoom: 2.5,
                    essential: true
                });
            }
        } else {
            map.setLayoutProperty('points', 'visibility', 'none');
        }
    });

    $("img.rec").mouseleave(function (e) {
        $(this).removeClass("highlight-selector");
        map.setLayoutProperty('points', 'visibility', 'none');
    });

    scrollToTopLeft("resultsDiv");
}

/**
 * Generates a Bootstrap 5.1 row div for the root properties of a JSON object.
 * @param {Object} jsonObj - The data object to parse.
 * @returns {string} - An HTML string of the Bootstrap row.
 */
function generateBootstrapRow(jsonObj) {
    let html = '<div class="row g-3 p-3 border rounded bg-light">';

    for (const key in jsonObj) {
        if (jsonObj.hasOwnProperty(key)) {
            let value = jsonObj[key];
            let displayValue = '';

            // Handle different data types for the UI
            if (typeof value === 'object' && value !== null) {
                // For nested objects/arrays, show a count or placeholder
                displayValue = Array.isArray(value)
                    ? `<span class="badge bg-secondary">${value.length} items</span>`
                    : `<span class="text-muted small italic">{Object}</span>`;
            } else {
                displayValue = `<strong>${value}</strong>`;
            }

            // Create a column for each property
            // col-md-4 ensures 3 columns per row on medium screens
            html += `
                <div class="col-sm-6 col-md-4 col-lg-3">
                    <div class="p-2 border-bottom">
                        <small class="text-uppercase text-muted d-block" style="font-size: 0.7rem;">${key}</small>
                        <div class="text-truncate" title="${value}">${displayValue}</div>
                    </div>
                </div>`;
        }
    }

    html += '</div>';
    return html;
}

/**
 * Iterates through an array of objects and calls a callback function.
 * @param {Array} array - The array of objects.
 * @param {Function} callback - The function to run for each object.
 */
function processObjects(array, callback) {
    if (!Array.isArray(array)) {
        console.error("Input is not an array");
        return;
    }

    array.forEach((item, index) => {
        document.getElementById("resultsDiv").insertAdjacentHTML('beforeend', generateBootstrapRow(item._source.indexData));
    });
}

// Usage with your data:
// const myRowHtml = generateBootstrapRow(yourJsonObject);
// document.getElementById('container').innerHTML = myRowHtml;

function apiResults(data) {
    //total.value
    //const hits = data.results.hits.total.value;
    document.getElementById("resultsDiv").innerHTML = "";

    processObjects(data);

    /*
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
        */


}

function promptResults(data) {
    //total.value
    const hits = data.results.hits.total.value;

    present(data.results.hits, lastquery.Query.ui_context.views.includes('images'));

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

/**
 * Compute great-circle distance between two lat/lon points (in km)
 * using the haversine formula.
 */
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
 *   {
 *     top_left: { lat, lon },
 *     bottom_right: { lat, lon }
 *   }
 *
 * If the selected cells straddle the international date line and the
 * wrapped bbox is narrower, it returns a bbox where top_left.lon > bottom_right.lon,
 * which OpenSearch interprets as a dateline-crossing bounding box.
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
 *   coverage: number,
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

    coverage = Math.max(0, Math.min(1, coverage));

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

    // 2) Sort by distance ascending (closest first)
    withDistance.sort((a, b) => a.distance - b.distance);

    // 3) Select buckets until we hit desired doc_count coverage
    const selectedBuckets = [];
    let accumulatedDocs = 0;

    for (const { bucket } of withDistance) {
        selectedBuckets.push(bucket);
        accumulatedDocs += bucket.doc_count ?? 0;
        if (accumulatedDocs >= targetDocs) break;
    }

    // 4) Compute lat/lon bounds over selected buckets
    let minLat = Infinity;
    let maxLat = -Infinity;

    let minLng = Infinity;
    let maxLng = -Infinity;

    const allLongitudes = []; // track all vertex longitudes for dateline detection

    for (const bucket of selectedBuckets) {
        const h3Index = bucket.key;
        if (!h3Index) continue;

        const boundary = h3.cellToBoundary(h3Index); // [[lat, lng], ...]

        for (const [lat, lng] of boundary) {
            if (lat < minLat) minLat = lat;
            if (lat > maxLat) maxLat = lat;
            if (lng < minLng) minLng = lng;
            if (lng > maxLng) maxLng = lng;
            allLongitudes.push(lng);
        }
    }

    if (minLat === Infinity) {
        return { bbox: null, coverage: 0, selectedBuckets: [] };
    }

    // 5) Decide whether to use a normal bbox or a dateline-wrapping bbox

    // Normal span (assuming longitudes are in [-180, 180])
    const normalSpan = maxLng - minLng;

    let useDatelineWrap = false;
    let leftLon = minLng;
    let rightLon = maxLng;

    // Only makes sense to consider wrapping if both negative and positive
    // longitudes are present (cells on both sides of the dateline).
    const negatives = allLongitudes.filter((lon) => lon < 0);
    const nonNegatives = allLongitudes.filter((lon) => lon >= 0);

    if (negatives.length > 0 && nonNegatives.length > 0) {
        const maxNeg = Math.max(...negatives);   // closest to 0 from the west (e.g. -170)
        const minPos = Math.min(...nonNegatives); // closest to 0 from the east (e.g. 170)

        // Width of the region if we wrap across the dateline:
        // distance from maxNeg -> -180, then 180 -> minPos
        const wrappedSpan = (180 - minPos) + (maxNeg + 180); // in degrees

        if (wrappedSpan < normalSpan) {
            useDatelineWrap = true;
            // For OpenSearch, we want top_left.lon > bottom_right.lon
            leftLon = minPos;  // e.g. 170 (east side)
            rightLon = maxNeg; // e.g. -170 (west side)
        }
    }

    let bbox;

    if (!useDatelineWrap) {
        // Standard bbox (does NOT intentionally span dateline)
        bbox = {
            top_left: {
                lat: maxLat,
                lon: minLng,
            },
            bottom_right: {
                lat: minLat,
                lon: maxLng,
            },
        };
    } else {
        // Dateline-crossing bbox (OpenSearch interprets left.lon > right.lon as wrapping)
        bbox = {
            top_left: {
                lat: maxLat,
                lon: leftLon,   // e.g. 170
            },
            bottom_right: {
                lat: minLat,
                lon: rightLon,  // e.g. -170
            },
        };
    }

    const actualCoverage = accumulatedDocs / totalDocs;

    return {
        bbox,
        coverage: actualCoverage,
        selectedBuckets,
    };
}

// Change the cursor to a pointer when the mouse is over the places layer.
map.on('mouseenter', 'h3-cells-fill-layer', function () {
    map.getCanvas().style.cursor = 'crosshair';
});

// Change it back to a pointer when it leaves.
map.on('mouseleave', 'h3-cells-fill-layer', function () {
    map.getCanvas().style.cursor = '';
});

map.on('click', 'h3-cells-fill-layer', function (e) {
    var coordinates = e.features[0].geometry.coordinates.slice();
    var description = e.features[0].properties.h3_index;

    $("#btnInView").removeClass("btn-success");
    $("#btnSelected").addClass("btn-success");
    $("#btnTotal").removeClass("btn-success");
    // Ensure that if the map is zoomed out such that multiple
    // copies of the feature are visible, the popup appears
    // over the copy being pointed to.
    while (Math.abs(e.lngLat.lng - coordinates[0]) > 180) {
        coordinates[0] += e.lngLat.lng > coordinates[0] ? 360 : -360;
    }
    console.log(description);
    console.log(coordinates);
    /*
    var data = {
        data: $("#tbSearch").val(),
        //_pg: coordinates[0]
        h3i: description
        //precision: precisionForView()
    };
 
    lockmap = true;
    console.log(coordinates);
    query2('polygon', data, polysuc, polyfail, {
        dt: data
    });
    */
});

async function queryrun(q, _bbox, p) {
    map.resize(); //corrects issue with mouse cursor misalignment
    sqkm = bboxSurfaceAreaKm2(visibleGlobeToOpenSearchBBox(map));
    h3res = getH3ResolutionForArea(sqkm / 10000);

    if (p != null) {
        lastprecision = p;
    }
    else {
        lastprecision = h3res;
    }

    var body;

    const bbox = visibleGlobeToOpenSearchBBox(map);

    const ibbox = query_bbox != null ? intersectBoundingBoxes(query_bbox, bbox) : bbox;

    if (query_bbox != null && ibbox == null) return; //user has selected an area that has no data

    body = q;
    if (lastprecision != 2) {
        body.Query.bounding_box = body.Query.bounding_box || {};
        body.Query.bounding_box = ibbox;

        body.Query.geohex_agg.precision = lastprecision;
    }
    else {
        body = lastquery;
        body.Query.bounding_box = body.Query.bounding_box || {};
        body.Query.bounding_box = query_bbox;
        body.Query.geohex_agg.precision = lastprecision;
    }


    try {
        const response = await fetch('http://localhost:5005/api/Search', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(body)
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.log(errorText);
            /*
            statusDiv.innerHTML =
                `<div class="alert alert-danger">
                                OpenSearch error (HTTP ${response.status}):<br/>
                                <pre>${escapeHtml(errorText)}</pre>
                             </div>`;
                             */
            return;
        }

        const data = await response.json();
        const h3info = getH3BoundingBoxDensityAndCenterFromBuckets(data.aggregations.geohex.buckets);
        const geojson = buildH3GeoJsonFromBuckets(h3info, data.aggregations.geohex.buckets);
        const opensearchbbox = getCoverageBoundingBoxFromBuckets(data.aggregations.geohex.buckets, h3info.center.lat, h3info.center.lon, 0.98);

        maxDensity = geojson.features
            .filter(f => f.properties && f.properties.kind === 'cell')
            .reduce((max, f) => {
                const d = f.properties.docs_per_km2 || 0;
                return d > max ? d : max;
            }, 0);

        console.log(h3info);
        console.log(geojson);

        //apiResults(data.hits.hits);
        present(data.hits, lastquery.Query.ui_context.views.includes('images'));

        if (h3info.bbox == null) return;

        const bounds = [[opensearchbbox.bbox.bottom_right.lon, opensearchbbox.bbox.top_left.lat], [opensearchbbox.bbox.top_left.lon, opensearchbbox.bbox.bottom_right.lat]];

        console.log(bounds);


        //denormalizeArray(geojson.features);
        map.getSource('h3-cells').setData(geojson);
        //console.log(map.getLayer('h3-fill'));
        //map.setPaintProperty('h3-fill',fillPaint);
        if (lastquery != q) {
            if (Math.abs(opensearchbbox.bbox.bottom_right.lon - opensearchbbox.bbox.top_left.lon) > 160 || Math.abs(opensearchbbox.bbox.top_left.lat - opensearchbbox.bbox.bottom_right.lat) > 65) {
                map.flyTo({
                    center: [h3info.center.lon, h3info.center.lat],
                    zoom: 3
                });
            }
            else {
                map.fitBounds(bounds, {
                    // Optional: Customize the animation and padding
                    //padding: { top: 50, bottom: 50, left: 50, right: 50 }, // Add padding (in pixels)
                    duration: 2000, // Animate over 2 seconds (2000ms)
                    maxZoom: 14 // Don't zoom in closer than this level
                });
            }
        }
        /*
        
        if (h3info.center.lat != null && p == 2 && lastquery != q) {
            map.flyTo({
                center: [h3info.center.lon, h3info.center.lat],
                zoom: 3
            });
 
        }
        */

        lastquery = q;

        console.log(h3info);
        //data.results.hits.total.value

        const totalHits = data.hits?.total?.value;
        const formattedHits = `${totalHits === 10000 ? '>' : ''}${totalHits.toLocaleString()}`;
        if (data.took == null) {
            console.trace("took is null");

        }
        /*
        statusDiv.innerHTML =
            `<div class="alert alert-info">
                            Took ${data.took} ms, total hits: ` + formattedHits +
            `</div>`;
            */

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


function intersectBoundingBoxes(boxA, boxB) {
    // 1. Latitude Intersection (Standard)
    const top = Math.min(boxA.top_left.lat, boxB.top_left.lat);
    const bottom = Math.max(boxA.bottom_right.lat, boxB.bottom_right.lat);

    if (top <= bottom) return null; // No vertical overlap

    // 2. Longitude Logic
    // Helper to normalize "wrap-around" boxes into arrays of [start, end]
    const getLonRanges = (box) => {
        if (box.top_left.lon <= box.bottom_right.lon) {
            return [[box.top_left.lon, box.bottom_right.lon]];
        } else {
            // Box crosses the Date Line: split into two ranges
            return [[box.top_left.lon, 180], [-180, box.bottom_right.lon]];
        }
    };

    const rangesA = getLonRanges(boxA);
    const rangesB = getLonRanges(boxB);
    let intersectedLons = [];

    // Check every sub-range of A against every sub-range of B
    for (const [startA, endA] of rangesA) {
        for (const [startB, endB] of rangesB) {
            const startMax = Math.max(startA, startB);
            const endMin = Math.min(endA, endB);

            if (startMax <= endMin) {
                intersectedLons.push([startMax, endMin]);
            }
        }
    }

    if (intersectedLons.length === 0) return null;

    // If we have multiple ranges (crossing the line), OpenSearch usually
    // represents this as a single box where left > right.
    // For your specific data, we'll return the most relevant overlap:
    const finalLeft = intersectedLons[0][0];
    const finalRight = intersectedLons[intersectedLons.length - 1][1];

    return {
        top_left: { lat: top, lon: finalLeft },
        bottom_right: { lat: bottom, lon: finalRight }
    };
}

var query_bbox;

async function promptrun(q) {
    map.resize(); //corrects issue with mouse cursor misalignment

    var body = {
        Prompt: q,
        Size: 100
    }

    try {
        console.log("running promptrun");
        const response = await fetch('/api/prompt-search', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(body)
        });

        console.log("after fetch");

        if (!response.ok) {
            const errorText = await response.text();
            console.log(errorText);
            /*
            statusDiv.innerHTML =
                `<div class="alert alert-danger">
                                OpenSearch error (HTTP ${response.status}):<br/>
                                <pre>${escapeHtml(errorText)}</pre>
                             </div>`;
                             */
            return;
        }
        console.log("no error");

        const rawText = await response.text();
        console.log("raw response text: ", rawText);
        let data;
        try {
            data = JSON.parse(rawText);
        } catch (e) {
            console.error("JSON parse failed:", e);
            console.error("Response text was:", rawText);
            return;
        }
        //const h3info = getH3BoundingBoxDensityAndCenterFromBuckets(data.aggregations.h3_grid.buckets);
        //const geojson = buildH3GeoJsonFromBuckets(h3info, data.aggregations.h3_grid.buckets);
        //const opensearchbbox = getCoverageBoundingBoxFromBuckets(data.aggregations.h3_grid.buckets, h3info.center.lat, h3info.center.lon, 0.98);
        console.log("got data");
        console.log("data is: ");
        console.log(data);

        if (data.results?.aggregations != null) {
            const h3info = getH3BoundingBoxDensityAndCenterFromBuckets(data.results.aggregations.geohex.buckets);
            const geojson = buildH3GeoJsonFromBuckets(h3info, data.results.aggregations.geohex.buckets);
            if (geojson.features.length > 0) {

            }
            const opensearchbbox = getCoverageBoundingBoxFromBuckets(data.results.aggregations.geohex.buckets, h3info.center.lat, h3info.center.lon, 0.98);

            maxDensity = geojson.features
                .filter(f => f.properties && f.properties.kind === 'cell')
                .reduce((max, f) => {
                    const d = f.properties.docs_per_km2 || 0;
                    return d > max ? d : max;
                }, 0);

            console.log(h3info);
            console.log(geojson);

            if (h3info.bbox == null) return;

            const bounds = [[opensearchbbox.bbox.bottom_right.lon, opensearchbbox.bbox.top_left.lat], [opensearchbbox.bbox.top_left.lon, opensearchbbox.bbox.bottom_right.lat]];

            console.log(bounds);


            //denormalizeArray(geojson.features);
            map.getSource('h3-cells').setData(geojson);
            //console.log(map.getLayer('h3-fill'));
            //map.setPaintProperty('h3-fill',fillPaint);
            if (lastquery != q) {
                if (Math.abs(opensearchbbox.bbox.bottom_right.lon - opensearchbbox.bbox.top_left.lon) > 160 || Math.abs(opensearchbbox.bbox.top_left.lat - opensearchbbox.bbox.bottom_right.lat) > 65) {
                    map.flyTo({
                        center: [h3info.center.lon, h3info.center.lat],
                        zoom: 3
                    });
                }
                else {
                    map.fitBounds(bounds, {
                        // Optional: Customize the animation and padding
                        //padding: { top: 50, bottom: 50, left: 50, right: 50 }, // Add padding (in pixels)
                        duration: 2000, // Animate over 2 seconds (2000ms)
                        maxZoom: 14 // Don't zoom in closer than this level
                    });
                }
            }
            /*
            
            if (h3info.center.lat != null && p == 2 && lastquery != q) {
                map.flyTo({
                    center: [h3info.center.lon, h3info.center.lat],
                    zoom: 3
                });
     
            }
            */

        }
        else {
            console.log("no map data?");
        }

        lastquery = {
            Query: JSON.parse(data.generatedQuery).query
        };
        console.log("setting last query from promptrun to: ");
        query_bbox = lastquery.Query.bounding_box;

        console.log(lastquery);

        promptResults(data);

        if (data.results.took == null) {
            console.trace('took is null');
        }

        const totalHits = data.results.hits?.total?.value;
        const formattedHits = `${totalHits === 10000 ? '>' : ''}${totalHits.toLocaleString()}`;
        /*
        statusDiv.innerHTML =
            `<div class="alert alert-info">
                            Took ${data.results.took} ms, total hits: ` + formattedHits +
            `</div>`;
            */

    } catch (err) {
        /*
        statusDiv.innerHTML =
            `<div class="alert alert-danger">
                            Request failed: ${escapeHtml(err.toString())}
                         </div>`;
                         */
        console.error("promptrun failed:", err);
    }
}


const inputField = document.getElementById('Query');

inputField.addEventListener('keydown', function (event) {
    if (event.key === 'Enter') {
        // Prevent the default action (like submitting a form) if necessary
        event.preventDefault();

        // Call your function here
        promptrun($("#Query").val());
    }
});

$(document).ready(function () {
    /*
        $("#btnSearch").click(function () {
            queryrun($("#Query").val(), null, null, null, null, 2);
    
        });
    */
    /*
     $("#btnSearch").click(function () {
         promptrun($("#Query").val());
 
     });
     */
    $("#magniClick").click(function () {
        promptrun($("#Query").val());
    });

});