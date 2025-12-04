// Please see documentation at https://docs.microsoft.com/aspnet/core/client-side/bundling-and-minification
// for details on configuring this project to bundle and minify static web assets.

var apiHost2 = "apiglobe.idigbio.org";
mapboxgl.accessToken = 'pk.eyJ1Ijoid2lsc290YyIsImEiOiJjaXc1NmR6cTUwMHBnMm5yMzhhNzRtMW52In0.ngUOA-6mkUX_6Udko7N0Tw';

var lastid;
var actconn = 0;
var data;
var size = 0;
var center = 80;
var zoom = 2.5;
var indexEntries = {};
var features = [];
var ufeatures = [];
var bnfeatures = [];
var hfeatures = [];
var seconds = 600;
var byte_count = 0;
let map;
var disable_rotation = false;
var glitchcount = 0;
var orbitTimeout = 20;
var orbitTimeoutCounter = 0;

$(".minuteVal").text((seconds / 60).toFixed(0));


class LatLonIndex2 {

    constructor(precision = 6, ndxById) {
        this.precision = precision;
        this.indexLatLon = {};
        this.itemCount = 0;
    }


    limitPrecision(lat, lon) {
        return [lat.toFixed(this.precision), lon.toFixed(this.precision)];
    }

    geoNormalize(lat, lon) {
        let la = Math.max(-90, Math.min(90, Number(lat)));
        let lo = ((Number(lon) + 180) % 360 + 360) % 360 - 180;
        return this.limitPrecision(la, lo, this.precision);
    }

    categorizeUserAgent(uaString) {
        if (!uaString || typeof uaString !== "string") return "bot";

        // Known bot indicators
        const botRegex = /(bot|crawl|spider|slurp|archiver|facebookexternalhit|pingdom|monitor|wget|curl|python-requests|java|httpclient|libwww|go-http-client|axios|headless)/i;

        // Common browser indicators
        const userRegex = /Mozilla\/\d+\.\d+.*(Chrome|Safari|Firefox|Edge|Trident|MSIE)/i;

        if (botRegex.test(uaString)) {
            return "bot";
        } else if (userRegex.test(uaString)) {
            return "user";
        } else {
            //return "unknown"; // could be custom client or spoofed
            return "bot"; // just assume it's a bot
        }
    }

    latlontokey(lat, lon, ndx) {
        var fixarr = this.geoNormalize(lat, lon);
        if (indexEntries[ndx].captured_request_headers_parts.length == 4) {
            var cua = this.categorizeUserAgent(indexEntries[ndx].captured_request_headers_parts[3]);
            return `${fixarr[0]},${fixarr[1]},${cua}`;
        }
        return `${fixarr[0]},${fixarr[1]},bot`;
    }

    /** Add a single object to the array for this coordinate. Returns new length. */
    add(lat, lon, ndx) {
        const k = this.latlontokey(lat, lon, ndx);
        if (!(k in this.indexLatLon)) this.indexLatLon[k] = [];
        this.indexLatLon[k].push(ndx);
        this.itemCount++;
        return this.indexLatLon[k].length;
    }

    get(lat, lon, ndx) {
        const k = this.latlontokey(lat, lon, ndx);
        if (!(k in this.indexLatLon)) {
            return this.indexLatLon[k];
        }
    }

    len(lat, lon, ndx) {
        const k = this.latlontokey(lat, lon, ndx);
        if (k in this.indexLatLon) {
            return this.indexLatLon[k].length;
        }
        return 0;
    }

    keysarray() {
        return Object.keys(this.indexLatLon);
    }


    remove(lat, lon, key) {
        const k = this.latlontokey(lat, lon, key);
        if (k in this.indexLatLon) {
            const beforefilter = this.indexLatLon[k].length;

            this.indexLatLon[k] = this.indexLatLon[k].filter(x => x !== key);
            this.itemCount -= (beforefilter - this.indexLatLon[k].length); //reduce itemCount by the number of elements removed;
        }
        if (k in this.indexLatLon) {
            if (this.indexLatLon[k].length == 0) {
                delete this.indexLatLon[k];
                return 0;
            }
            else {
                return this.indexLatLon[k].length;
            }
        }
        return 0;

    }

    keycount() {
        return Object.keys(this.indexLatLon).length;
    }

    dropOldIndices(epoch) {
        for (const [key, value] of Object.entries(this.indexLatLon)) {
            //console.log(`Key: ${key}`);
            //console.log(`Value:`, value);
            var newarray = [];
            for (const element of value) {
                if (element in indexEntries && indexEntries[element].syslog_epoch > epoch) {
                    newarray.push(element);
                }
            }
            if (newarray.length > 0) {
                var olditemcount = this.indexLatLon[key].length;
                this.indexLatLon[key] = newarray;
                this.itemCount -= olditemcount - newarray.length;
            }
            else {
                this.itemCount -= this.indexLatLon[key].length;
                delete this.indexLatLon[key];
            }
        }
    }
}

//const idx = new LatLonIndex(5);
const idx = new LatLonIndex2(5, indexEntries);

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function celsiusToFahrenheit(celsius) {
    const fahrenheit = (celsius * 9 / 5) + 32;
    return fahrenheit;
}

function calculateDewPoint(temperatureCelsius, relativeHumidity) {
    // Ensure relativeHumidity is between 0 and 100
    if (relativeHumidity < 0 || relativeHumidity > 100) {
        console.warn("Relative humidity should be between 0 and 100.");
        relativeHumidity = Math.max(0, Math.min(100, relativeHumidity)); // Clamp the value
    }

    const A = 17.625; // Magnus-Tetens coefficients
    const B = 243.04; // Magnus-Tetens coefficients

    // Calculate the intermediate value alpha (α)
    const alpha = Math.log(relativeHumidity / 100) + (A * temperatureCelsius) / (B + temperatureCelsius);

    // Calculate the dew point temperature
    const dewPointCelsius = (B * alpha) / (A - alpha);

    return dewPointCelsius;
}

async function go() {


    center = (center + 10);
    console.log("current coordinates: ", map.getCenter());
    glitchcount++;
    var lon = (center % 360) - 180;
    console.log("moving to longitude: ", lon);

    if (!disable_rotation) {
        if (glitchcount % 10 == 0) {

            map.easeTo({
                center: [lon, 10],
                zoom: zoom - 0.01,
                easing: n => n,
                duration: 1000
            });

            //This doesn't fix the glitch:
            //map.resetNorth();
        }
        else {
            map.easeTo({
                center: [lon, 10],
                zoom: zoom,
                easing: n => n,
                duration: 1000
            });

        }
    }
    else {
        //orbitTimeoutCounter++;
        //if (orbitTimeoutCounter > orbitTimeout) disable_rotation = false;
    }

    //console.log("longitude is: " + lon);


    //console.log("number of entries: " + Object.keys(indexEntries).length);

    var sleepms = 1000 - (Date.now() % 1000);
    console.log("sleepms:", sleepms);
    await sleep(sleepms);

    var sleepms = Date.now() % 1000;
    console.log("next ms:", sleepms);


    query2(apiHost2, 'aggregates/lcibas.json', "", qsuc2, qfail);

    query2(apiHost2, 'observations/latest5', "", qsuc3, qfail);

}


function query2(_apiHost, _type, _queryParams, _successFunc, _errorFunc, _queryState) {
    //complete function param?
    $.ajax({
        type: "GET",
        url: 'https://' + _apiHost + '/api/' + _type,
        dataType: "json",
        data: _queryParams,
        contentType: "application/json; charset=utf-8",
        success: function (_data, _textStatus, _jqXHR) {
            if (typeof _data.error == "object" || _data == null) {
                alert('error!');
                return;
            }
            _successFunc(_data, _textStatus, _jqXHR, _queryState);
        },
        error: function (_jqXHR, _textStatus, _errorThrown) {
            _errorFunc(_jqXHR, _textStatus, _errorThrown);
            go(lastid);
        },
        complete: function (_jqXHR, _textStatus) {
        }
    });
}

function qsuc(d, st, s, qs) {
    //const features = [];
    if (d.length == 0) {
        console.log("no records received!");
    }
    const testUris = [];
    for (const entry of d) {

        indexEntries[entry.id] = entry;
        idx.add(entry.latitude, entry.longitude, entry.id);

        lastid = entry.id;

        actconn = entry.actconn;

        testUris.push(entry);
    }
    tracker.addRecords(testUris);
    tracker.summarizeText({ topN: 5 });

    go(lastid);
}

function qsuc3(d, st, s, qs) {
    var kWh = 0;
    var kW = 0;
    var mb = 0;
    var tempC = 0;
    var tempF = 0;
    var pRH = 0;
    var dpF = 0;

    d.forEach(function (observation) {
        if (observation.sensor_id == "d007c056-4123-4821-b11b-6ebc120ffc9d") {
            kWh = observation.val;
        }
        if (observation.sensor_id == "70e24d7e-7336-4f5c-aea6-45fdc1f5b355") {
            kW = parseFloat(observation.val / 1000).toFixed(1);
        }
        if (observation.sensor_id == "f6c26f90-044d-4737-b66c-d1d3802053a2") {
            mb = parseFloat(observation.val.toFixed(1));
        }
        if (observation.sensor_id == "c6e9d362-5c99-41c7-8e50-b5353dbaf7be") {
            pRH = parseFloat(observation.val.toFixed(1));
        }
        if (observation.sensor_id == "5840c246-4316-4145-8a9b-ee4551ed73f3") {
            tempF = parseFloat(celsiusToFahrenheit(observation.val).toFixed(1));
            tempC = parseFloat(observation.val.toFixed(1));
        }

    });
    dpF = parseFloat(celsiusToFahrenheit(calculateDewPoint(tempC, pRH)).toFixed(1));
    $("#kWh").text(kWh);
    $("#kW").text(kW);
    $("#tempF").text(tempF);
    $("#pRH").text(pRH);
    $("#mb").text(mb);
    $("#dpF").text(dpF);
}

function qsuc2(d, st, s, qs) {
    //const features = [];
    //if (Object(d).fromEpoch == null) {
    //    console.log("no records received!");
    //}

    byte_count = 0;
    var request_count = 0;
    var bot_locations = 0;
    var botnet_locations = 0;
    var hacker_locations = 0;
    var user_locations = 0;
    var ulocations = {};
    var blocations = {};
    var bnlocations = {};
    var hlocations = {};
    var locationIpCount = {};

    var locationUserIpCount = {};
    var locationBotIpCount = {};
    var locationBotnetIpCount = {};
    var locationHackerIpCount = {};

    actconn = d.activeConnections;

    features = [];
    ufeatures = [];
    bnfeatures = [];
    hfeatures = [];

    for (const location of d) {
        locationIpCount[location[0]] = 0;
        for (const clientIp of location[1]) {
            locationIpCount[location[0]]++;
            for (const backend of clientIp[1]) {
                for (const agent of backend[1]) {
                    for (const status_code of agent[1]) {
                        byte_count += status_code[1].bytesRead;
                        request_count += status_code[1].requests;
                        if (agent[0] == "browser") {
                            if (backend[0] == "challenge_issue") {
                                if (!(location[0] in locationBotnetIpCount)) locationBotnetIpCount[location[0]] = 1
                                else locationBotnetIpCount[location[0]]++;
                                if (!(location[0] in bnlocations)) {
                                    botnet_locations++;

                                    var afeature = {
                                        type: 'Feature',
                                        geometry: { type: 'Point', coordinates: [location[0].split(",")[1], location[0].split(",")[0]] },
                                        properties: {
                                            id: location[0] + "-bn",
                                            ipCount: locationBotnetIpCount[location[0]]
                                        }
                                    };
                                    bnlocations[location[0]] = location[0];
                                    bnfeatures.push(afeature);

                                }

                            }
                            else {
                                if (backend[0] == "no-match-any-acl-to-backend") {
                                    if (!(location[0] in locationHackerIpCount)) locationHackerIpCount[location[0]] = 1
                                    else locationHackerIpCount[location[0]]++;
                                    if (!(location[0] in hlocations)) {
                                        hacker_locations++;

                                        var afeature = {
                                            type: 'Feature',
                                            geometry: { type: 'Point', coordinates: [location[0].split(",")[1], location[0].split(",")[0]] },
                                            properties: {
                                                id: location[0] + "-hacker",
                                                ipCount: locationHackerIpCount[location[0]]
                                            }
                                        };
                                        hlocations[location[0]] = location[0];
                                        hfeatures.push(afeature);
                                    }
                                }
                                else {
                                    if (!(location[0] in locationUserIpCount)) locationUserIpCount[location[0]] = 1
                                    else locationUserIpCount[location[0]]++;
                                    if (!(location[0] in ulocations)) {
                                        user_locations++;

                                        var afeature = {
                                            type: 'Feature',
                                            geometry: { type: 'Point', coordinates: [location[0].split(",")[1], location[0].split(",")[0]] },
                                            properties: {
                                                id: location[0] + "-users",
                                                status_code: locationUserIpCount[location[0]]
                                            }
                                        };
                                        ulocations[location[0]] = location[0];
                                        ufeatures.push(afeature);
                                    }
                                }
                            }
                        }
                        else {
                            if (!(location[0] in locationBotIpCount)) locationBotIpCount[location[0]] = 1
                            else locationBotIpCount[location[0]]++;
                            if (!(location[0] in blocations)) {
                                bot_locations++;

                                var afeature = {
                                    type: 'Feature',
                                    geometry: { type: 'Point', coordinates: [location[0].split(",")[1], location[0].split(",")[0]] },
                                    properties: {
                                        id: location[0] + "-bots",
                                        ipCount: locationBotIpCount[location[0]]
                                    }
                                };
                                blocations[location[0]] = location[0];
                                features.push(afeature);

                            }
                        }
                    }
                }
            }
        }
    }

    var bytesPerSecond = byte_count / seconds;
    var bitsPerSecond = bytesPerSecond * 8;
    var Mbps = bitsPerSecond / (1024 * 1024);

    var usr_count = 0;
    for (const loc of Object.keys(locationUserIpCount)) {
        usr_count += locationUserIpCount[loc];
    }
    var bot_count = 0;
    for (const loc of Object.keys(locationBotIpCount)) {
        bot_count += locationBotIpCount[loc];
    }
    var botnet_count = 0;
    for (const loc of Object.keys(locationBotnetIpCount)) {
        botnet_count += locationBotnetIpCount[loc];
    }
    var hacker_count = 0;
    for (const loc of Object.keys(locationHackerIpCount)) {
        hacker_count += locationHackerIpCount[loc];
    }

    $('#netbw').text(Mbps.toFixed(2) + ' Mbps');
    $('#indexCount').text(request_count);
    $('#botLocCount').text(bot_locations);
    $('#botnetLocCount').text(botnet_locations);
    $('#hackerLocCount').text(hacker_locations);
    $('#usrLocCount').text(user_locations);
    $('#usrCount').text(usr_count);
    $('#botCount').text(bot_count);
    $('#botnetCount').text(botnet_count);
    $('#hackerCount').text(hacker_count);
    $('#totalLocCount').text(features.length + ufeatures.length);
    $('#actconn').text(actconn);

    console.log("count of ip addresses at user locations: ", locationUserIpCount.keycount);

    console.log("count of users: ", usr_count);

    console.log("total number of features: ", features.length);
    console.log("total number of ufeatures: ", ufeatures.length);
    console.log("total number of bnfeatures: ", bnfeatures.length);
    console.log("total number of hfeatures: ", hfeatures.length);


    const src = map.getSource('httplogs');
    if (src) {
        src.setData({
            type: 'FeatureCollection',
            features
        });
    }

    const src2 = map.getSource('httplogs2');
    if (src2) {
        src2.setData({
            type: 'FeatureCollection',
            features: ufeatures
        });
    }

    const src3 = map.getSource('httplogs3');
    if (src3) {
        src3.setData({
            type: 'FeatureCollection',
            features: bnfeatures
        });
    }

    const src4 = map.getSource('httplogs4');
    if (src4) {
        src4.setData({
            type: 'FeatureCollection',
            features: hfeatures
        });
    }

    go();

}

function qfail(data) {
    console.log("network error? ", data);

}



$(document).ready(function () {

    map = new mapboxgl.Map({
        container: 'map',
        style: 'mapbox://styles/mapbox/light-v11',
        center: [-80, 0],
        zoom: zoom,
    });

    map.on('style.load', () => {
        if (typeof map.setFog === 'function') map.setFog({});
    });

    map.on('zoomend', (e) => {
        if (disable_rotation) {
            zoom = map.getZoom();
        }
    });

    map.on('click', (e) => {
        // e contains information about the click event
        disable_rotation = true;
    });

    map.on('contextmenu', (e) => {
        // e contains information about the click event
        disable_rotation = false;
    });
    //map.addControl(new mapboxgl.NavigationControl(), 'top-right');

    map.on('load', async () => {

        const style = map.getStyle();
        style.layers.forEach(layer => {
            if (layer.type === 'symbol') {
                map.setLayoutProperty(layer.id, 'visibility', 'none');
            }
        });

        // 1) Define the pulsing dot image
        const size = 64; // base raster size in pixels (affects sharpness)

        const pulsingDot = {
            width: size,
            height: size,
            data: new Uint8Array(size * size * 4),

            onAdd: function () {
                const canvas = document.createElement('canvas');
                canvas.width = this.width;
                canvas.height = this.height;
                this.context = canvas.getContext('2d');
                this.context.willReadFrequently = true;
            },

            render: function () {
                const duration = 1000; // ms per cycle
                const t = (performance.now() % duration) / duration; // 0..1

                const ctx = this.context;
                const w = this.width;
                const h = this.height;

                ctx.clearRect(0, 0, w, h);

                // Outer pulsing ring
                const outerRadius = (size / 2) * (0.35 + 0.65 * t); // expands
                ctx.beginPath();
                ctx.arc(w / 2, h / 2, outerRadius, 0, Math.PI * 2);
                ctx.fillStyle = `rgba(230, 57, 70, ${1 - t})`; // fade as it grows
                ctx.fill();

                // Inner solid core
                const innerRadius = size / 7;
                ctx.beginPath();
                ctx.arc(w / 2, h / 2, innerRadius, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(230, 57, 70, 1)';
                ctx.fill();

                this.data = ctx.getImageData(0, 0, w, h).data;
                map.triggerRepaint(); // ensure animation
                return true;
            }
        };


        const pulsingDot2 = {
            width: size,
            height: size,
            data: new Uint8Array(size * size * 4),

            onAdd: function () {
                const canvas = document.createElement('canvas');
                canvas.width = this.width;
                canvas.height = this.height;
                this.context = canvas.getContext('2d');
                this.context.willReadFrequently = true;
            },

            render: function () {
                const duration = 1000; // ms per cycle
                const t = (performance.now() % duration) / duration; // 0..1

                const ctx = this.context;
                const w = this.width;
                const h = this.height;

                ctx.clearRect(0, 0, w, h);

                // Outer pulsing ring
                const outerRadius = (size / 2) * (0.35 + 0.65 * t); // expands
                ctx.beginPath();
                ctx.arc(w / 2, h / 2, outerRadius, 0, Math.PI * 2);
                ctx.fillStyle = `rgba(57, 70, 230, ${1 - t})`; // fade as it grows
                ctx.fill();

                // Inner solid core
                const innerRadius = size / 7;
                ctx.beginPath();
                ctx.arc(w / 2, h / 2, innerRadius, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(57, 70, 230, 1)';
                ctx.fill();

                this.data = ctx.getImageData(0, 0, w, h).data;
                map.triggerRepaint(); // ensure animation
                return true;
            }
        };

        const pulsingDot3 = {
            width: size,
            height: size,
            data: new Uint8Array(size * size * 4),

            onAdd: function () {
                const canvas = document.createElement('canvas');
                canvas.width = this.width;
                canvas.height = this.height;
                this.context = canvas.getContext('2d');
                this.context.willReadFrequently = true;
            },

            render: function () {
                const duration = 1000; // ms per cycle
                const t = (performance.now() % duration) / duration; // 0..1

                const ctx = this.context;
                const w = this.width;
                const h = this.height;

                ctx.clearRect(0, 0, w, h);

                // Outer pulsing ring
                const outerRadius = (size / 2) * (0.35 + 0.65 * t); // expands
                ctx.beginPath();
                ctx.arc(w / 2, h / 2, outerRadius, 0, Math.PI * 2);
                ctx.fillStyle = `rgba(0, 0, 0, ${1 - t})`; // fade as it grows
                ctx.fill();

                // Inner solid core
                const innerRadius = size / 7;
                ctx.beginPath();
                ctx.arc(w / 2, h / 2, innerRadius, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(0, 0, 0, 1)';
                ctx.fill();

                this.data = ctx.getImageData(0, 0, w, h).data;
                map.triggerRepaint(); // ensure animation
                return true;
            }
        };

        const pulsingDot4 = {
            width: size,
            height: size,
            data: new Uint8Array(size * size * 4),

            onAdd: function () {
                const canvas = document.createElement('canvas');
                canvas.width = this.width;
                canvas.height = this.height;
                this.context = canvas.getContext('2d');
                this.context.willReadFrequently = true;
            },

            render: function () {
                const duration = 1000; // ms per cycle
                const t = (performance.now() % duration) / duration; // 0..1

                const ctx = this.context;
                const w = this.width;
                const h = this.height;

                ctx.clearRect(0, 0, w, h);

                // Outer pulsing ring
                const outerRadius = (size / 2) * (0.35 + 0.65 * t); // expands
                ctx.beginPath();
                ctx.arc(w / 2, h / 2, outerRadius, 0, Math.PI * 2);
                ctx.fillStyle = `rgba(0, 183, 235, ${1 - t})`; // fade as it grows
                ctx.fill();

                // Inner solid core
                const innerRadius = size / 7;
                ctx.beginPath();
                ctx.arc(w / 2, h / 2, innerRadius, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(0, 183, 235, 1)';
                ctx.fill();

                this.data = ctx.getImageData(0, 0, w, h).data;
                map.triggerRepaint(); // ensure animation
                return true;
            }
        };


        // 2) Add the image once
        if (!map.hasImage('pulsing-dot')) {
            map.addImage('pulsing-dot', pulsingDot, { pixelRatio: 2 });
        }

        // 2) Add the image once
        if (!map.hasImage('pulsing-dot2')) {
            map.addImage('pulsing-dot2', pulsingDot2, { pixelRatio: 2 });
        }

        // 2) Add the image once
        if (!map.hasImage('pulsing-dot3')) {
            map.addImage('pulsing-dot3', pulsingDot3, { pixelRatio: 2 });
        }

        // 2) Add the image once
        if (!map.hasImage('pulsing-dot4')) {
            map.addImage('pulsing-dot4', pulsingDot4, { pixelRatio: 2 });
        }

        // 3) Empty source (we’ll fill it after fetch)
        map.addSource('httplogs', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] }
        });

        // 3) Empty source (we’ll fill it after fetch)
        map.addSource('httplogs2', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] }
        });

        // 3) Empty source (we’ll fill it after fetch)
        map.addSource('httplogs3', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] }
        });

        // 3) Empty source (we’ll fill it after fetch)
        map.addSource('httplogs4', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] }
        });

        // 4) Symbol layer using the pulsing-dot image
        map.addLayer({
            id: 'httplogs-pulsing',
            type: 'symbol',
            source: 'httplogs',
            layout: {
                'icon-image': 'pulsing-dot',
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                // keep roughly similar apparent size across zooms; tweak as desired
                'icon-size': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    1, 0.45,
                    4, 0.7,
                    8, 1.0,
                    12, 1.25
                ]
            }
        });

        // 4) Symbol layer using the pulsing-dot image
        map.addLayer({
            id: 'httplogs-pulsing2',
            type: 'symbol',
            source: 'httplogs2',
            layout: {
                'icon-image': 'pulsing-dot2',
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                // keep roughly similar apparent size across zooms; tweak as desired
                'icon-size': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    1, 0.45,
                    4, 0.7,
                    8, 1.0,
                    12, 1.25
                ]
            }
        });

        // 4) Symbol layer using the pulsing-dot image
        map.addLayer({
            id: 'httplogs-pulsing3',
            type: 'symbol',
            source: 'httplogs3',
            layout: {
                'icon-image': 'pulsing-dot3',
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                // keep roughly similar apparent size across zooms; tweak as desired
                'icon-size': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    1, 0.45,
                    4, 0.7,
                    8, 1.0,
                    12, 1.25
                ]
            }
        });

        // 4) Symbol layer using the pulsing-dot image
        map.addLayer({
            id: 'httplogs-pulsing4',
            type: 'symbol',
            source: 'httplogs4',
            layout: {
                'icon-image': 'pulsing-dot4',
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                // keep roughly similar apparent size across zooms; tweak as desired
                'icon-size': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    1, 0.45,
                    4, 0.7,
                    8, 1.0,
                    12, 1.25
                ]
            }
        });
    });

    var epoch = (Math.floor(Date.now() / 1000) - seconds);

    query2(apiHost2, 'aggregates/lcibas.json', "", qsuc2, qfail);
    query2(apiHost2, 'observations/latest5', "", qsuc3, qfail);


});
