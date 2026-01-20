using System.Text.Json;
using Microsoft.Extensions.Configuration;
using PromptToBoolMvc.Models;
using PromptToBoolMvc.Models.BoolAst;
using PromptToBoolMvc.Models.Vllm;

namespace PromptToBoolMvc.Services;

public sealed class LlmBoolService
{
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly IConfiguration _configuration;
    private readonly JsonSerializerOptions _jsonOptions;

    public LlmBoolService(IHttpClientFactory httpClientFactory, IConfiguration configuration)
    {
        _httpClientFactory = httpClientFactory;
        _configuration = configuration;

        _jsonOptions = new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            WriteIndented = true
        };
    }

    public async Task<(BooleanSearchRequest? Query, string RawResponse, string? Error)> GenerateBooleanQueryAsync(
        PromptSearchRequest request,
        CancellationToken cancellationToken)
    {
        string modelName = _configuration["Vllm:Model"] ?? "meta-llama/Llama-3.3-70B-Instruct";
        string sysPrompt = BuildSystemPrompt(request.Strict);

        VllmToolDefinition tool = BuildToolDefinition();

        VllmChatRequest chatRequest = new VllmChatRequest
        {
            Model = modelName,
            Temperature = ReadDouble("Vllm:Temperature", 0.1),
            MaxTokens = ReadInt("Vllm:MaxTokens", 600),
            Tools = new List<VllmToolDefinition> { tool },

            // Force tool usage (instead of free-form text)
            ToolChoice = new Dictionary<string, object>
            {
                ["type"] = "function",
                ["function"] = new Dictionary<string, object>
                {
                    ["name"] = "build_boolean_query"
                }
            },
            Messages = new List<VllmChatMessage>
            {
                new VllmChatMessage { Role = "system", Content = sysPrompt },
                new VllmChatMessage { Role = "user", Content = request.Prompt }
            }
        };

        HttpClient client = _httpClientFactory.CreateClient("vllm");

        string requestJson = JsonSerializer.Serialize(chatRequest, _jsonOptions);
        using StringContent content = new StringContent(requestJson, System.Text.Encoding.UTF8, "application/json");

        using HttpResponseMessage resp = await client.PostAsync("/v1/chat/completions", content, cancellationToken);
        string raw = await resp.Content.ReadAsStringAsync(cancellationToken);

        if (!resp.IsSuccessStatusCode)
        {
            return (null, raw, "vLLM request failed: " + resp.StatusCode);
        }

        VllmChatResponse? chatResponse = JsonSerializer.Deserialize<VllmChatResponse>(raw, _jsonOptions);
        if (chatResponse == null || chatResponse.Choices.Count == 0)
        {
            return (null, raw, "No choices returned from vLLM.");
        }

        VllmAssistantMessage msg = chatResponse.Choices[0].Message;

        if (msg.ToolCalls == null || msg.ToolCalls.Count == 0)
        {
            return (null, raw, "Model did not produce a tool call.");
        }

        VllmToolCall toolCall = msg.ToolCalls[0];
        if (!string.Equals(toolCall.Function.Name, "build_boolean_query", StringComparison.Ordinal))
        {
            return (null, raw, "Unexpected tool name: " + toolCall.Function.Name);
        }

        string argsJson = toolCall.Function.Arguments;

        // Tool arguments should be a JSON string containing { "size":..., "query":... }
        BooleanSearchRequest? parsed = null;
        try
        {
            parsed = JsonSerializer.Deserialize<BooleanSearchRequest>(argsJson, _jsonOptions);
        }
        catch (Exception ex)
        {
            return (null, raw, "Failed to parse tool arguments into BooleanSearchRequest: " + ex.Message);
        }

        if (parsed == null)
        {
            return (null, raw, "Parsed tool arguments were null.");
        }

        // Optional: enforce size from input request
        parsed.Size = request.Size;

        return (parsed, raw, null);
    }

    private string BuildSystemPrompt(bool strict)
    {
        string strictLine = strict
            ? "You MUST return a valid tool call. Do NOT include explanations."
            : "Prefer a tool call. Do not include irrelevant text.";

        return
            "You translate natural language biodiversity search prompts into a strict boolean AST JSON object.\n" +
            "Return ONLY via the tool call named build_boolean_query.\n" +
            strictLine + "\n" +
            "Rules:\n" +
            "- Use fields exactly as provided by the user if possible.\n" +
            "- Term values are strings.\n" +
            "- Ranges use numeric values and gte/lte/gt/lt.\n" +
            "- If the user requests multiple constraints, combine them using 'and'.\n" +
            "- If you are unsure of a field, omit it.\n" +
            "- Do not hallucinate vector embeddings; only produce knn if the user explicitly asks for semantic similarity and provides a vector.\n";
    }

    private VllmToolDefinition BuildToolDefinition()
    {
        // Minimal JSON Schema for the tool output.
        // NOTE: vLLM llama3_json tool parser likes simple schemas.
        Dictionary<string, object> astNodeSchema = new Dictionary<string, object>
        {
            ["oneOf"] = new object[]
            {
                new Dictionary<string, object>
                {
                    ["type"] = "object",
                    ["properties"] = new Dictionary<string, object>
                    {
                        ["type"] = new Dictionary<string, object> { ["const"] = "and" },
                        ["children"] = new Dictionary<string, object>
                        {
                            ["type"] = "array",
                            ["items"] = new Dictionary<string, object> { ["$ref"] = "#/definitions/astNode" }
                        }
                    },
                    ["required"] = new object[] { "type", "children" }
                },
                new Dictionary<string, object>
                {
                    ["type"] = "object",
                    ["properties"] = new Dictionary<string, object>
                    {
                        ["type"] = new Dictionary<string, object> { ["const"] = "term" },
                        ["field"] = new Dictionary<string, object> { ["type"] = "string" },
                        ["value"] = new Dictionary<string, object> { ["type"] = "string" }
                    },
                    ["required"] = new object[] { "type", "field", "value" }
                },
                new Dictionary<string, object>
                {
                    ["type"] = "object",
                    ["properties"] = new Dictionary<string, object>
                    {
                        ["type"] = new Dictionary<string, object> { ["const"] = "range" },
                        ["field"] = new Dictionary<string, object> { ["type"] = "string" },
                        ["gte"] = new Dictionary<string, object> { ["type"] = "number" },
                        ["lte"] = new Dictionary<string, object> { ["type"] = "number" }
                    },
                    ["required"] = new object[] { "type", "field" }
                }
            }
        };

        Dictionary<string, object> parameters = new Dictionary<string, object>
        {
            ["type"] = "object",
            ["properties"] = new Dictionary<string, object>
            {
                ["size"] = new Dictionary<string, object> { ["type"] = "integer" },
                ["query"] = new Dictionary<string, object> { ["$ref"] = "#/definitions/astNode" }
            },
            ["required"] = new object[] { "size", "query" },
            ["definitions"] = new Dictionary<string, object>
            {
                ["astNode"] = astNodeSchema
            }
        };

        VllmToolDefinition tool = new VllmToolDefinition
        {
            Type = "function",
            Function = new VllmToolFunction
            {
                Name = "build_boolean_query",
                Description = "Build a boolean AST request for the search API",
                Parameters = new VllmJsonSchema
                {
                    Type = "object",
                    Properties = new Dictionary<string, object>
                    {
                        ["schema"] = parameters
                    },
                    Required = new List<string>()
                }
            }
        };

        // IMPORTANT:
        // Some OpenAI tool schema implementations expect "parameters" to be the JSON schema directly.
        // But vLLM llama3_json has worked well when given a simple structure.
        // If you want the strict OpenAI shape, I can provide that variant too.

        return tool;
    }

    private int ReadInt(string key, int fallback)
    {
        string? value = _configuration[key];
        if (int.TryParse(value, out int result))
        {
            return result;
        }
        return fallback;
    }

    private double ReadDouble(string key, double fallback)
    {
        string? value = _configuration[key];
        if (double.TryParse(value, out double result))
        {
            return result;
        }
        return fallback;
    }
}
