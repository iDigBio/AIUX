using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using PromptToBoolMvc.Models.BooleanApi;

namespace PromptToBoolMvc.Services;

public sealed class BooleanSearchService
{
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly IConfiguration _configuration;

    public BooleanSearchService(IHttpClientFactory httpClientFactory, IConfiguration configuration)
    {
        _httpClientFactory = httpClientFactory;
        _configuration = configuration;
    }

    public async Task<(JsonElement? Results, string RawResponse, string? Error)> ExecuteAsync(
        PromptBooleanEnvelope envelope,
        CancellationToken cancellationToken)
    {
        JsonSerializerOptions jsonOptions = new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            WriteIndented = true
        };

        string json = JsonSerializer.Serialize(envelope, jsonOptions);
        return await ExecuteRawJsonAsync(json, cancellationToken);
    }

    /// <summary>
    /// Posts the exact JSON body to the Boolean API (no model re-serialization).
    /// </summary>
    public async Task<(JsonElement? Results, string RawResponse, string? Error)> ExecuteRawJsonAsync(
        string jsonBody,
        CancellationToken cancellationToken)
    {
        string searchPath = _configuration["BooleanApi:SearchPath"] ?? "/api/Search";
        HttpClient client = _httpClientFactory.CreateClient("boolapi");

        using StringContent content = new StringContent(jsonBody, Encoding.UTF8, "application/json");
        using HttpResponseMessage resp = await client.PostAsync(searchPath, content, cancellationToken);

        string raw = await resp.Content.ReadAsStringAsync(cancellationToken);

        if (!resp.IsSuccessStatusCode)
        {
            // Return the body as the error payload so the LLM can repair from it.
            string msg = string.IsNullOrWhiteSpace(raw)
                ? ("Boolean API request failed: " + resp.StatusCode)
                : raw;

            return (null, raw, msg);
        }

        try
        {
            using JsonDocument doc = JsonDocument.Parse(raw);
            return (doc.RootElement.Clone(), raw, null);
        }
        catch (Exception ex)
        {
            return (null, raw, "Failed to parse Boolean API response JSON: " + ex.Message);
        }
    }
}
