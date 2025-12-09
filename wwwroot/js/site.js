mapboxgl.accessToken = 'pk.eyJ1Ijoid2lsc290YyIsImEiOiJjaXc1NmR6cTUwMHBnMm5yMzhhNzRtMW52In0.ngUOA-6mkUX_6Udko7N0Tw';
const map = new mapboxgl.Map({
    container: 'map', // container ID
    center: [-74.5, 40], // starting position [lng, lat]. Note that lat must be set between -90 and 90
    zoom: 9 // starting zoom
});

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
function getH3BoundingBoxAndDensityFromBuckets(buckets) {
    if (!Array.isArray(buckets) || buckets.length === 0) {
        return { bbox: null, docsPerKm2ByIndex: {} };
    }

    let minLat = Infinity;
    let minLng = Infinity;
    let maxLat = -Infinity;
    let maxLng = -Infinity;

    const docsPerKm2ByIndex = {};

    for (const bucket of buckets) {
        const h3Index = bucket.key;
        const docCount = bucket.doc_count ?? 0;
        if (!h3Index) continue; // skip malformed entries

        // 1) Update bounding box using the hexagon’s vertices
        const boundary = h3.cellToBoundary(h3Index); // [[lat, lng], ...]

        for (const [lat, lng] of boundary) {
            if (lat < minLat) minLat = lat;
            if (lat > maxLat) maxLat = lat;
            if (lng < minLng) minLng = lng;
            if (lng > maxLng) maxLng = lng;
        }

        // 2) Get area (km²) and compute density (doc_count per km²)
        const areaKm2 = h3.cellArea(h3Index, h3.UNITS.km2);
        const density = areaKm2 > 0 ? docCount / areaKm2 : 0;

        docsPerKm2ByIndex[h3Index] = density;
    }

    // OpenSearch geo_bounding_box format:
    // top_left:     (maxLat, minLng)
    // bottom_right: (minLat, maxLng)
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

    return {
        bbox,
        docsPerKm2ByIndex,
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
        const blah = getH3BoundingBoxAndDensityFromBuckets(data.aggregations.h3_grid.buckets);
        console.log(blah);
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
        map.fitBounds(bounds, { padding: 1 });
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