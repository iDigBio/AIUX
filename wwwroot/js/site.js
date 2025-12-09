mapboxgl.accessToken = 'pk.eyJ1Ijoid2lsc290YyIsImEiOiJjaXc1NmR6cTUwMHBnMm5yMzhhNzRtMW52In0.ngUOA-6mkUX_6Udko7N0Tw';
const map = new mapboxgl.Map({
    container: 'map', // container ID
    center: [-74.5, 40], // starting position [lng, lat]. Note that lat must be set between -90 and 90
    zoom: 9 // starting zoom
});

/**
 * Build a GeoJSON FeatureCollection from H3 buckets suitable for Mapbox GL JS.
 *
 * Features:
 *  - H3 hex polygons, with properties:
 *      - h3_index
 *      - doc_count
 *      - docs_per_km2
 *  - Optional bbox polygon feature
 *  - Optional center point feature
 *
 * @param {{ key: string, doc_count: number }[]} buckets
 * @returns {GeoJSON.FeatureCollection}
 */
function buildH3GeoJsonFromBuckets(blah, buckets) {
    const features = [];

    // 1) H3 cell polygons
    for (const bucket of buckets) {
        const h3Index = bucket.key;
        if (!h3Index) continue;

        const density = blah.docsPerKm2ByIndex[h3Index] ?? 0;

        // cellToBoundary(h3Index, true) => [ [lon, lat], ... ] in GeoJSON order
        const boundary = h3.cellToBoundary(h3Index, true);
        if (!boundary || boundary.length === 0) continue;

        // Close the ring
        const ring = [...boundary, boundary[0]];

        features.push({
            type: 'Feature',
            properties: {
                h3_index: h3Index,
                doc_count: bucket.doc_count ?? 0,
                docs_per_km2: density,
                kind: 'cell',
            },
            geometry: {
                type: 'Polygon',
                coordinates: [ring],
            },
        });
    }

    /*
    // 2) Bounding box polygon feature (optional)
    if (bbox) {
        const tl = bbox.top_left;
        const br = bbox.bottom_right;

        const bboxRing = [
            [tl.lon, tl.lat],       // top-left
            [br.lon, tl.lat],       // top-right
            [br.lon, br.lat],       // bottom-right
            [tl.lon, br.lat],       // bottom-left
            [tl.lon, tl.lat],       // back to top-left
        ];

        features.push({
            type: 'Feature',
            properties: {
                kind: 'bbox',
            },
            geometry: {
                type: 'Polygon',
                coordinates: [bboxRing],
            },
        });
    }

    // 3) Center point feature (optional)
    if (center) {
        features.push({
            type: 'Feature',
            properties: {
                kind: 'center',
            },
            geometry: {
                type: 'Point',
                coordinates: [center.lon, center.lat],
            },
        });
    }


    // 4) Top-level GeoJSON bbox (minLon, minLat, maxLon, maxLat)
    let geojsonBbox;
    if (bbox) {
        geojsonBbox = [
            bbox.top_left.lon,
            bbox.bottom_right.lat,
            bbox.bottom_right.lon,
            bbox.top_left.lat,
        ];
    }
        */

    const featureCollection = {
        type: 'FeatureCollection',
        features,
    };

    /*
    if (geojsonBbox) {
        featureCollection.bbox = geojsonBbox;
    }
        */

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
        return { bbox: null, docsPerKm2ByIndex: {}, center: null };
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
        const blah = getH3BoundingBoxDensityAndCenterFromBuckets(data.aggregations.h3_grid.buckets);
        const geojson = buildH3GeoJsonFromBuckets(blah, data.aggregations.h3_grid.buckets);
        console.log(blah);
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

        const bounds = [[blah.bbox.bottom_right.lon, blah.bbox.top_left.lat], [blah.bbox.top_left.lon, blah.bbox.bottom_right.lat]];

        console.log(bounds);

        //map.fitBounds(bounds, { padding: 1 });

        map.addSource('h3-cells', {
            type: 'geojson',
            data: geojson,
        });


        // Fill polygons by density
        map.addLayer({
            id: 'h3-fill',
            type: 'fill',
            source: 'h3-cells',
            filter: ['==', ['get', 'kind'], 'cell'],
            paint: {
                // example: color by docs_per_km2 using an expression
                'fill-color': [
                    'interpolate',
                    ['linear'],
                    ['get', 'docs_per_km2'],
                    0, '#f1eef6',
                    10, '#bdc9e1',
                    50, '#74a9cf',
                    100, '#0570b0',
                ],
                'fill-opacity': 0.6,
            },
        });

        // Optional: outline for bbox
        map.addLayer({
            id: 'h3-bbox-outline',
            type: 'line',
            source: 'h3-cells',
            filter: ['==', ['get', 'kind'], 'bbox'],
            paint: {
                'line-width': 2,
                'line-color': '#000000',
            },
        });

        // Optional: center point
        map.addLayer({
            id: 'h3-center',
            type: 'circle',
            source: 'h3-cells',
            filter: ['==', ['get', 'kind'], 'center'],
            paint: {
                'circle-radius': 5,
                'circle-color': '#ff0000',
            },
        });

        map.flyTo({
            center: [blah.center.lon, blah.center.lat],
            zoom: 4
        });

        console.log(blah);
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