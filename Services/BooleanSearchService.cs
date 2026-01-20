using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using PromptToBoolMvc.Models.BoolAst;

namespace PromptToBoolMvc.Services;

public sealed class BooleanSearchService
{
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly IConfiguration _configuration;
    private readonly JsonSerializerOptions _jsonOptions;

    public BooleanSearchService(IHttpClientFactory httpClientFactory, IConfiguration configuration)
    {
        _httpClientFactory = httpClientFactory;
        _configuration = configuration;

        _jsonOptions = new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            WriteIndented = true
        };
    }

    public async Task<(JsonElement? Results, string RawResponse, string? Error)> ExecuteAsync(
        BooleanSearchRequest query,
        CancellationToken cancellationToken)
    {
        string searchPath = _configuration["BooleanApi:SearchPath"] ?? "/api/Search";

        HttpClient client = _httpClientFactory.CreateClient("boolapi");

        string json = JsonSerializer.Serialize(query, _jsonOptions);
        using StringContent content = new StringContent(json, Encoding.UTF8, "application/json");

        using HttpResponseMessage resp = await client.PostAsync(searchPath, content, cancellationToken);
        string raw = await resp.Content.ReadAsStringAsync(cancellationToken);

        if (!resp.IsSuccessStatusCode)
        {
            return (null, raw, "Boolean API request failed: " + resp.StatusCode);
        }

        try
        {
            using JsonDocument doc = JsonDocument.Parse(raw);
            JsonElement root = doc.RootElement.Clone();
            return (root, raw, null);
        }
        catch (Exception ex)
        {
            return (null, raw, "Failed to parse Boolean API response JSON: " + ex.Message);
        }
    }
}
