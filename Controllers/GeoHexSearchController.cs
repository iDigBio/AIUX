using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using prototype3.Models;
using prototype3.Models.OpenSearchDsl;

namespace prototype3.Controllers
{
    [ApiController]
    [Route("api/[controller]")]
    public class GeoHexSearchController : ControllerBase
    {
        private readonly HttpClient _httpClient;
        private readonly OpenSearchSettings _settings;
        private readonly JsonSerializerOptions _jsonOptions;

        public GeoHexSearchController(HttpClient httpClient, IOptions<OpenSearchSettings> settings)
        {
            _httpClient = httpClient;
            _settings = settings.Value;

            _httpClient.BaseAddress = new Uri(_settings.BaseUrl);

            _jsonOptions = new JsonSerializerOptions
            {
                PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
                PropertyNameCaseInsensitive = true
            };
        }

        // GET api/geohexsearch?q=...&geoField=...&precision=...
        // Optional bbox:
        //   top_left.lat=..&top_left.lon=..&bottom_right.lat=..&bottom_right.lon=..
        // (also supports top_left_lat, top_left_lon, bottom_right_lat, bottom_right_lon)
        [HttpGet]
        public async Task<IActionResult> SearchWithGeoHex(
            [FromQuery(Name = "q")] string? query = null,
            [FromQuery] string geoField = "geopoint",
            [FromQuery] int? precision = null)
        {
            var index = _settings.GeoIndex;
            if (string.IsNullOrWhiteSpace(index))
                return StatusCode(500, "OpenSearch:GeoIndex is not configured in appsettings.json.");

            var req = new GeoHexSearchRequest
            {
                Query = query,
                GeoField = string.IsNullOrWhiteSpace(geoField) ? "geopoint" : geoField,
                Precision = precision
            };

            // Pull bbox corners from query-string (supports dot + underscore variants)
            if (TryReadGeoPointFromQuery("top_left", out var topLeft))
                req.TopLeft = topLeft;

            if (TryReadGeoPointFromQuery("bottom_right", out var bottomRight))
                req.BottomRight = bottomRight;

            var validationError = Validate(req);
            if (validationError != null)
                return BadRequest(validationError);

            var searchBody = BuildSearchBody(req);
            return await ExecuteSearch(index, searchBody);
        }

        // POST api/geohexsearch/search
        // Body JSON:
        // {
        //   "query": "...",
        //   "geoField": "geopoint",
        //   "precision": 2,
        //   "top_left": { "lat": ..., "lon": ... },
        //   "bottom_right": { "lat": ..., "lon": ... }
        // }
        [HttpPost("search")]
        public async Task<IActionResult> SearchWithGeoHexPost([FromBody] GeoHexSearchRequest request)
        {
            var index = _settings.GeoIndex;
            if (string.IsNullOrWhiteSpace(index))
                return StatusCode(500, "OpenSearch:GeoIndex is not configured in appsettings.json.");

            request.GeoField = string.IsNullOrWhiteSpace(request.GeoField) ? "geopoint" : request.GeoField;

            var validationError = Validate(request);
            if (validationError != null)
                return BadRequest(validationError);

            var searchBody = BuildSearchBody(request);
            return await ExecuteSearch(index, searchBody);
        }

        private async Task<IActionResult> ExecuteSearch(string index, OpenSearchGeoHexSearchRequest searchBody)
        {
            string url = $"{index}/_search";

            HttpResponseMessage response;
            try
            {
                response = await _httpClient.PostAsJsonAsync(url, searchBody, _jsonOptions);
            }
            catch (Exception ex)
            {
                return StatusCode(502, new
                {
                    error = "Failed to reach OpenSearch cluster.",
                    details = ex.Message
                });
            }

            if (!response.IsSuccessStatusCode)
            {
                string errorText = await response.Content.ReadAsStringAsync();
                return StatusCode((int)response.StatusCode, new
                {
                    error = "OpenSearch returned an error.",
                    statusCode = (int)response.StatusCode,
                    body = errorText
                });
            }

            string rawJson = await response.Content.ReadAsStringAsync();
            return Content(rawJson, "application/json");
        }

        private static string? Validate(GeoHexSearchRequest req)
        {
            var hasAny = req.TopLeft != null || req.BottomRight != null;
            var hasBoth = req.TopLeft != null && req.BottomRight != null;

            if (hasAny && !hasBoth)
                return "Bounding box is optional, but if used you must specify both top_left and bottom_right (lat & lon).";

            // Basic sanity
            if (req.TopLeft != null)
            {
                if (req.TopLeft.Lat is < -90 or > 90) return "top_left.lat must be between -90 and 90.";
                if (req.TopLeft.Lon is < -180 or > 180) return "top_left.lon must be between -180 and 180.";
            }
            if (req.BottomRight != null)
            {
                if (req.BottomRight.Lat is < -90 or > 90) return "bottom_right.lat must be between -90 and 90.";
                if (req.BottomRight.Lon is < -180 or > 180) return "bottom_right.lon must be between -180 and 180.";
            }

            return null;
        }

        private static int ClampPrecision(int? precision)
        {
            var p = precision ?? 2;
            if (p < 0) return 0;
            if (p > 15) return 15;
            return p;
        }

        private static string NormalizeQuery(string? q)
            => string.IsNullOrWhiteSpace(q) ? "*" : q;

        private OpenSearchGeoHexSearchRequest BuildSearchBody(GeoHexSearchRequest req)
        {
            var prec = ClampPrecision(req.Precision);

            var request = new OpenSearchGeoHexSearchRequest();
            request.Size = 0;

            // must: query_string
            var qs = new QueryStringQuery();
            qs.Query = NormalizeQuery(req.Query);
            qs.DefaultOperator = "and";

            var mustClause = new QueryStringClause();
            mustClause.QueryString = qs;

            request.Query.Bool.Must.Add(mustClause);

            // optional filter: geo_bounding_box
            if (req.TopLeft != null && req.BottomRight != null)
            {
                // Lat: always enforce north/south orientation
                var north = Math.Max(req.TopLeft.Lat, req.BottomRight.Lat);
                var south = Math.Min(req.TopLeft.Lat, req.BottomRight.Lat);

                // Lon: DO NOT min/max. Preserve order so antimeridian-crossing survives.
                // The client should send a dateline-crossing box as: top_left.lon > bottom_right.lon
                var leftLon = WrapLon(req.TopLeft.Lon);
                var rightLon = WrapLon(req.BottomRight.Lon);

                var coords = new GeoBoundingBoxCoords();
                coords.TopLeft = new GeoPoint { Lat = north, Lon = leftLon };
                coords.BottomRight = new GeoPoint { Lat = south, Lon = rightLon };

                var bbox = new GeoBoundingBoxClause();
                bbox.GeoBoundingBox[req.GeoField] = coords;

                request.Query.Bool.Filter = new List<object>();
                request.Query.Bool.Filter.Add(bbox);
            }

            // aggs: h3_grid -> geohex_grid
            var geohex = new GeoHexGridAggregation();
            geohex.Field = req.GeoField;
            geohex.Precision = prec;

            var agg = new AggregationContainer();
            agg.GeoHexGrid = geohex;

            request.Aggs["h3_grid"] = agg;

            return request;
        }

        private static double WrapLon(double lon)
        {
            // Normalize to [-180, 180], preserving +180 (optional)
            var x = ((((lon + 180) % 360) + 360) % 360) - 180;
            if (x == -180 && lon > 0) x = 180;
            return x;
        }

        private bool TryReadGeoPointFromQuery(string cornerKey, out GeoPoint point)
        {
            point = new GeoPoint();

            // Prefer dot notation: top_left.lat
            var latKeyDot = $"{cornerKey}.lat";
            var lonKeyDot = $"{cornerKey}.lon";

            // Also accept underscore: top_left_lat
            var latKeyUnderscore = $"{cornerKey}_lat";
            var lonKeyUnderscore = $"{cornerKey}_lon";

            if (!TryGetDouble(latKeyDot, out var lat) && !TryGetDouble(latKeyUnderscore, out lat))
                return false;

            if (!TryGetDouble(lonKeyDot, out var lon) && !TryGetDouble(lonKeyUnderscore, out lon))
                return false;

            point.Lat = lat;
            point.Lon = lon;
            return true;
        }

        private bool TryGetDouble(string key, out double value)
        {
            value = 0;

            if (!Request.Query.TryGetValue(key, out var raw))
                return false;

            return double.TryParse(raw.ToString(), System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out value);
        }
    }
}