// Controllers/OpenSearchController.cs
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using prototype3.Models;

namespace prototype3.Controllers
{
    [ApiController]
    [Route("api/[controller]")]
    public class OpenSearchController : ControllerBase
    {
        private readonly HttpClient _httpClient;
        private readonly JsonSerializerOptions _jsonOptions;

        public OpenSearchController(HttpClient httpClient)
        {
            // HttpClient should be configured with BaseAddress pointing at your OpenSearch node
            // e.g. http://opensearch-node:9200/

            HttpClient hc = new HttpClient();
            hc.BaseAddress = new Uri("http://10.13.44.83:9200/");

            _httpClient = hc;

            _jsonOptions = new JsonSerializerOptions
            {
                PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
                PropertyNameCaseInsensitive = true
            };
        }

        /// <summary>
        /// POST api/opensearch/search
        /// Body: OpenSearchSearchRequest
        /// </summary>
        [HttpPost("search")]
        public async Task<IActionResult> Search([FromBody] OpenSearchSearchRequest request)
        {
            // Build a very basic OpenSearch query body. Replace with your own DSL as needed.
            /*
            var searchBody = new
            {
                from = 0,
                size = 10,
                query = new
                {
                    simple_query_string = new
                    {
                        query = string.IsNullOrWhiteSpace(request.Query) ? "*" : request.Query,
                        default_operator = "and",
                        fields = new[] { "title^3", "content", "*_text" }
                    }
                }
            };
            */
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

            var url = "idigbio-3.1.0/_search";

            HttpResponseMessage response;
            try
            {
                response = await _httpClient.PostAsJsonAsync(url, searchBody, _jsonOptions);
            }
            catch (Exception ex)
            {
                // Connection / DNS / network failure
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

            // Deserialize into a typed response; MyDocument is your document type
            var searchResponse =
                await response.Content.ReadFromJsonAsync<OpenSearchSearchResponse<object>>(_jsonOptions);

            if (searchResponse == null)
            {
                return StatusCode(500, new { error = "Unable to deserialize OpenSearch response." });
            }

            // Return JSON to client
            return Ok(searchResponse);
        }
    }
}
