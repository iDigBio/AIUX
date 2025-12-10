//import "chroma" from "https://unpkg.com/chroma-js@3.2.0/index.js"

import chroma from 'https://unpkg.com/chroma-js@3.2.0/index.js';

mapboxgl.accessToken = 'pk.eyJ1Ijoid2lsc290YyIsImEiOiJjaXc1NmR6cTUwMHBnMm5yMzhhNzRtMW52In0.ngUOA-6mkUX_6Udko7N0Tw';
const map = new mapboxgl.Map({
    container: 'map', // container ID
    center: [-74.5, 40], // starting position [lng, lat]. Note that lat must be set between -90 and 90
    zoom: 9 // starting zoom
});


var geojson = JSON.parse('{ "type":"FeatureCollection","features":[] }');
var fillPaint = JSON.parse('{ "type":"FeatureCollection","features":[] }');
var maxDensity;

map.on('load', function () {


    map.addSource('h3-cells', {
        type: 'geojson',
        data: geojson,
    });

    /*
        let fillPaint;
    
        if (maxDensity > 0) {
            const logMax = Math.log10(maxDensity);
    
            // Logarithmic scale: log10(density) / log10(maxDensity) -> [0, 1]
            fillPaint = {
                'fill-color': [
                    'interpolate',
                    ['linear'],
                    [
                        '/',
                        [
                            'log10',
                            [
                                'max',
                                1, // avoid log10(0) / log10(negative)
                                ['get', 'docs_per_km2']
                            ]
                        ],
                        logMax
                    ],
                    // value 0  -> low density color
                    0, '#f1eef6',
                    // value 1  -> high density color (at maxDensity)
                    1, '#0570b0'
                ],
                'fill-opacity': 0.6,
            };
        } else {
            // Fallback if everything is zero
            fillPaint = {
                'fill-color': '#f1eef6',
                'fill-opacity': 0.3,
            };
        }
    
        map.addLayer({
            id: 'h3-fill',
            type: 'fill',
            source: 'h3-cells',
            filter: ['==', ['get', 'kind'], 'cell'],
            paint: fillPaint,
        });
        */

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

function fix(colorarray) {
    var newcolors = colorarray;
    var len = newcolors.length;
    for (var i = 0; i < len; i++) {
        newcolors[i] = Math.ceil(newcolors[i]);
    }
    colors = newcolors.filter(distinct);
}

// assumes getH3BoundingBoxDensityAndCenterFromBuckets is defined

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
    const hits = (data.hits && data.hits.hits) ? data.hits.hits : [];

    if (hits.length === 0) {
        resultsDiv.innerHTML =
            `<div class="alert alert-warning">No results found.</div>`;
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

async function queryrun(q) {

    const body = {
        Query: q
    }

    try {
        const response = await fetch('/api/opensearch/search', {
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
        renderResults(data);
        statusDiv.innerHTML =
            `<div class="alert alert-info">
                            Took ${data.took} ms, total hits: ${data.hits?.total?.value ?? 0}
                         </div>`;
    } catch (err) {
        statusDiv.innerHTML =
            `<div class="alert alert-danger">
                            Request failed: ${escapeHtml(err.toString())}
                         </div>`;
    }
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


async function queryrun2(q) {

    const body = {
        Query: q,
        precision: 2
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

        maxDensity = geojson.features
            .filter(f => f.properties && f.properties.kind === 'cell')
            .reduce((max, f) => {
                const d = f.properties.docs_per_km2 || 0;
                return d > max ? d : max;
            }, 0);

        console.log(h3info);
        console.log(geojson);
        /*
        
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
        */

        const bounds = [[h3info.bbox.bottom_right.lon, h3info.bbox.top_left.lat], [h3info.bbox.top_left.lon, h3info.bbox.bottom_right.lat]];

        console.log(bounds);


        //denormalizeArray(geojson.features);
        map.getSource('h3-cells').setData(geojson);
        //console.log(map.getLayer('h3-fill'));
        //map.setPaintProperty('h3-fill',fillPaint);

        map.flyTo({
            center: [h3info.center.lon, h3info.center.lat],
            zoom: 4
        });

        console.log(h3info);
        renderResults(data);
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
        queryrun2($("#Query").val());

    });
});