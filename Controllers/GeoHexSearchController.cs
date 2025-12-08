// Controllers/GeoHexSearchController.cs
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;

namespace prototype2.Controllers // <- adjust if your namespace differs
{
    [ApiController]
    [Route("api/[controller]")]
    public class GeoHexSearchController : ControllerBase
    {
        private readonly HttpClient _httpClient;
        private readonly JsonSerializerOptions _jsonOptions;

        public GeoHexSearchController(HttpClient httpClient)
        {
            _httpClient = httpClient;

            _httpClient.BaseAddress = new Uri("http://10.13.44.83:9200/"); 

            _jsonOptions = new JsonSerializerOptions
            {
                PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
                PropertyNameCaseInsensitive = true
            };
        }

        /// <summary>
        /// GET api/geohexsearch/{index}
        ///
        /// Query parameters:
        ///   q           = query_string query (default "*")
        ///   geoField    = geo_point/geo_shape field (default "location")
        ///   precision   = H3/geohex precision (0–15, default 2)
        ///
        /// Optional bounding box (all 4 must be present to apply):
        ///   lat1, lon1  = first coordinate (any corner)
        ///   lat2, lon2  = second coordinate (opposite corner)
        ///
        /// If the bbox is provided, query is restricted to that window.
        /// </summary>
        [HttpGet("{index}")]
        public async Task<IActionResult> SearchWithGeoHex(
            string index,
            [FromQuery(Name = "q")] string? query = null,
            [FromQuery] string geoField = "geopoint",
            [FromQuery] int? precision = null,
            [FromQuery] double? lat1 = null,
            [FromQuery] double? lon1 = null,
            [FromQuery] double? lat2 = null,
            [FromQuery] double? lon2 = null)
        {
            if (string.IsNullOrWhiteSpace(index))
                return BadRequest("Index is required.");

            // H3 precision 0–15, default 2
            var prec = precision ?? 2;
            if (prec < 0) prec = 0;
            if (prec > 15) prec = 15;

            var q = string.IsNullOrWhiteSpace(query) ? "*" : query;

            // Determine if we have a complete bounding box
            bool anyBBoxParam =
                lat1.HasValue || lon1.HasValue || lat2.HasValue || lon2.HasValue;

            bool allBBoxParams =
                lat1.HasValue && lon1.HasValue && lat2.HasValue && lon2.HasValue;

            if (anyBBoxParam && !allBBoxParams)
            {
                return BadRequest(
                    "Bounding box is optional, but if used you must specify lat1, lon1, lat2, and lon2."
                );
            }

            // Base must clause: query_string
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
                // Normalize coordinates so ordering doesn't matter
                var minLat = Math.Min(lat1!.Value, lat2!.Value);
                var maxLat = Math.Max(lat1.Value, lat2.Value);
                var minLon = Math.Min(lon1!.Value, lon2!.Value);
                var maxLon = Math.Max(lon1.Value, lon2.Value);

                // OpenSearch expects top_left + bottom_right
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
                // No bbox filter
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

            // Full search body:
            // - size = 0 (only interested in aggregations)
            // - geohex_grid aggregation on geoField
            var searchBody = new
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

            var url = "idigbio-3.1.0/_search";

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
    }
}
