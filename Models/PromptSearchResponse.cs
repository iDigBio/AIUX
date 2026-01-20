using System.Text.Json;
using PromptToBoolMvc.Models.BoolAst;

namespace PromptToBoolMvc.Models;

public sealed class PromptSearchResponse
{
    public string Prompt { get; set; } = string.Empty;

    public BooleanSearchRequest? GeneratedQuery { get; set; }

    public JsonElement? Results { get; set; }

    public string? LlmRawResponse { get; set; }

    public string? Error { get; set; }
}
