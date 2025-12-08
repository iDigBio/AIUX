// Controllers/GeoHexSearchController.cs
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using prototype3.Models;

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

        // GET api/geohexsearch?q=...&geoField=...&precision=...&lat1=...&lon1=...&lat2=...&lon2=...
        [HttpGet]
        public async Task<IActionResult> SearchWithGeoHex(
            [FromQuery(Name = "q")] string? query = null,
            [FromQuery] string geoField = "geopoint",
            [FromQuery] int? precision = null,
            [FromQuery] double? lat1 = null,
            [FromQuery] double? lon1 = null,
            [FromQuery] double? lat2 = null,
            [FromQuery] double? lon2 = null)
        {
            var index = _settings.GeoIndex;
            if (string.IsNullOrWhiteSpace(index))
                return StatusCode(500, "OpenSearch:GeoIndex is not configured in appsettings.json.");

            var searchBody = BuildSearchBody(
                query, geoField, precision,
                lat1, lon1, lat2, lon2,
                out string? validationError);

            if (validationError != null)
                return BadRequest(validationError);

            return await ExecuteSearch(index, searchBody);
        }

        // POST api/geohexsearch/search
        [HttpPost("search")]
        public async Task<IActionResult> SearchWithGeoHexPost([FromBody] GeoHexSearchRequest request)
        {
            var index = _settings.GeoIndex;
            if (string.IsNullOrWhiteSpace(index))
                return StatusCode(500, "OpenSearch:GeoIndex is not configured in appsettings.json.");

            var searchBody = BuildSearchBody(
                request.Query,
                request.GeoField,
                request.Precision,
                request.Lat1, request.Lon1,
                request.Lat2, request.Lon2,
                out string? validationError);

            if (validationError != null)
                return BadRequest(validationError);

            return await ExecuteSearch(index, searchBody);
        }

        private async Task<IActionResult> ExecuteSearch(string index, object searchBody)
        {
            var url = _settings.GeoIndex + "/_search";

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
                var errorText = await response.Content.ReadAsStringAsync();
                return StatusCode((int)response.StatusCode, new
                {
                    error = "OpenSearch returned an error.",
                    statusCode = (int)response.StatusCode,
                    body = errorText
                });
            }

            var rawJson = await response.Content.ReadAsStringAsync();
            return Content(rawJson, "application/json");
        }

        private object BuildSearchBody(
            string? query,
            string geoField,
            int? precision,
            double? lat1, double? lon1,
            double? lat2, double? lon2,
            out string? validationError)
        {
            validationError = null;

            var prec = precision ?? 2;
            if (prec < 0) prec = 0;
            if (prec > 15) prec = 15;

            var q = string.IsNullOrWhiteSpace(query) ? "*" : query;

            bool anyBBoxParam =
                lat1.HasValue || lon1.HasValue || lat2.HasValue || lon2.HasValue;
            bool allBBoxParams =
                lat1.HasValue && lon1.HasValue && lat2.HasValue && lon2.HasValue;

            if (anyBBoxParam && !allBBoxParams)
            {
                validationError =
                    "Bounding box is optional, but if used you must specify lat1, lon1, lat2, and lon2.";
                return new { };
            }

            var mustQuery = new
            {
                query_string = new
                {
                    query = q,
                    default_operator = "and"
                }
            };

            var filters = new List<object>();

            if (allBBoxParams)
            {
                var minLat = Math.Min(lat1!.Value, lat2!.Value);
                var maxLat = Math.Max(lat1.Value, lat2.Value);
                var minLon = Math.Min(lon1!.Value, lon2!.Value);
                var maxLon = Math.Max(lon1.Value, lon2.Value);

                var bboxFilter = new
                {
                    geo_bounding_box = new Dictionary<string, object>
                    {
                        [geoField] = new
                        {
                            top_left = new { lat = maxLat, lon = minLon },
                            bottom_right = new { lat = minLat, lon = maxLon }
                        }
                    }
                };

                filters.Add(bboxFilter);
            }

            object queryBody;
            if (filters.Count == 0)
            {
                queryBody = new
                {
                    @bool = new
                    {
                        must = new[] { mustQuery }
                    }
                };
            }
            else
            {
                queryBody = new
                {
                    @bool = new
                    {
                        must = new[] { mustQuery },
                        filter = filters
                    }
                };
            }

            return new
            {
                size = 0,
                query = queryBody,
                aggs = new
                {
                    h3_grid = new
                    {
                        geohex_grid = new
                        {
                            field = geoField,
                            precision = prec
                        }
                    }
                }
            };
        }
    }
}
