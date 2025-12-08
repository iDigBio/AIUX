// Controllers/OpenSearchController.cs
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
    public class OpenSearchController : ControllerBase
    {
        private readonly HttpClient _httpClient;
        private readonly OpenSearchSettings _settings;
        private readonly JsonSerializerOptions _jsonOptions;

        public OpenSearchController(HttpClient httpClient, IOptions<OpenSearchSettings> settings)
        {
            _httpClient = httpClient;
            _settings = settings.Value;
            HttpClient hc = new HttpClient();
            hc.BaseAddress = new Uri(_settings.BaseUrl);

            _httpClient = hc;
            _jsonOptions = new JsonSerializerOptions
            {
                PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
                PropertyNameCaseInsensitive = true
            };
        }

        [HttpPost("search")]
        public async Task<IActionResult> Search([FromBody] OpenSearchSearchRequest request)
        {
            var index = _settings.SearchIndex;
            if (string.IsNullOrWhiteSpace(index))
                return StatusCode(500, "OpenSearch:SearchIndex is not configured in appsettings.json.");


            var searchBody = new
            {
                from = 0,
                size = 10,
                query = new
                {
                    simple_query_string = new
                    {
                        query = string.IsNullOrWhiteSpace(request.Query) ? "*" : request.Query
                    }
                }
            };

            var url = _settings.SearchIndex + "/_search";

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
                var errorContent = await response.Content.ReadAsStringAsync();
                return StatusCode((int)response.StatusCode, new
                {
                    error = "OpenSearch returned an error.",
                    statusCode = (int)response.StatusCode,
                    body = errorContent
                });
            }

            var searchResponse =
                await response.Content.ReadFromJsonAsync<OpenSearchSearchResponse<object>>(_jsonOptions);

            if (searchResponse == null)
                return StatusCode(500, new { error = "Unable to deserialize OpenSearch response." });

            return Ok(searchResponse);
        }
    }
}