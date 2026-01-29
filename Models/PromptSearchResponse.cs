using System.Text.Json;
using PromptToBoolMvc.Models.BooleanApi;

namespace PromptToBoolMvc.Models;


public sealed class PromptSearchResponse
{
    public string Prompt { get; set; } = string.Empty;

    public string? GeneratedQuery { get; set; }

    public JsonElement? Results { get; set; }

    public string? LlmRawResponse { get; set; }

    public string? Error { get; set; }
}

