using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;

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

    /// <summary>
    /// POST the raw JSON body directly to the Boolean API. No model binding needed here.
    /// </summary>
    public async Task<(JsonElement? Results, string RawResponse, string? Error)> ExecuteRawJsonAsync(
        string requestJson,
        CancellationToken cancellationToken)
    {
        string searchPath = _configuration["BooleanApi:SearchPath"] ?? "/api/Search";

        HttpClient client = _httpClientFactory.CreateClient("boolapi");

        using StringContent content = new StringContent(requestJson, Encoding.UTF8, "application/json");
        using HttpResponseMessage resp = await client.PostAsync(searchPath, content, cancellationToken);

        string raw = await resp.Content.ReadAsStringAsync(cancellationToken);

        if (!resp.IsSuccessStatusCode)
        {
            // Return the raw body so the controller can feed it back to the LLM repair loop.
            string msg =
                "Boolean API request failed: " +
                ((int)resp.StatusCode).ToString() +
                " " + (resp.ReasonPhrase ?? string.Empty) +
                "\n" + raw;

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
