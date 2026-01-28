using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Configuration;
using PromptToBoolMvc.Models;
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

    /// <summary>
    /// Ask the model to produce a tool call, and return the tool's raw arguments JSON string.
    /// If priorToolArgsJson/priorBooleanApiError are provided, the model is asked to repair.
    /// </summary>
    public async Task<(string? ToolArgsJson, string RawResponse, string? Error)> GenerateToolArgsJsonAsync(
        PromptSearchRequest request,
        string? priorToolArgsJson,
        string? priorBooleanApiError,
        CancellationToken cancellationToken)
    {
        string modelName = _configuration["Vllm:Model"] ?? "meta-llama/Llama-3.3-70B-Instruct";
        string sysPrompt = BuildSystemPrompt(request.Strict);

        VllmToolDefinition tool = BuildToolDefinition();

        List<VllmChatMessage> messages = new List<VllmChatMessage>
        {
            new VllmChatMessage { Role = "system", Content = sysPrompt }
        };

        if (!string.IsNullOrWhiteSpace(priorToolArgsJson) && !string.IsNullOrWhiteSpace(priorBooleanApiError))
        {
            // Repair instruction turn
            string repairUser =
                "The previous JSON you produced was rejected by the Boolean API.\n\n" +
                "BOOLEAN API ERROR (verbatim):\n" +
                priorBooleanApiError + "\n\n" +
                "PREVIOUS JSON (verbatim):\n" +
                priorToolArgsJson + "\n\n" +
                "Fix ONLY the JSON so it is accepted. Return ONLY a tool call with corrected JSON arguments.\n" +
                "Do not add explanations.";

            messages.Add(new VllmChatMessage { Role = "user", Content = repairUser });
        }
        else
        {
            // First attempt: use the user's prompt
            messages.Add(new VllmChatMessage { Role = "user", Content = request.Prompt });
        }

        VllmChatRequest chatRequest = new VllmChatRequest
        {
            Model = modelName,
            Temperature = ReadDouble("Vllm:Temperature", 0.1),
            MaxTokens = ReadInt("Vllm:MaxTokens", 700),
            Tools = new List<VllmToolDefinition> { tool },

            // Force tool usage (instead of free-form text)
            ToolChoice = "required",

            Messages = messages
        };

        HttpClient client = _httpClientFactory.CreateClient("vllm");

        string requestJson = JsonSerializer.Serialize(chatRequest, _jsonOptions);
        using StringContent content = new StringContent(requestJson, Encoding.UTF8, "application/json");

        using HttpResponseMessage resp = await client.PostAsync("/v1/chat/completions", content, cancellationToken);
        string raw = await resp.Content.ReadAsStringAsync(cancellationToken);

        if (!resp.IsSuccessStatusCode)
        {
            return (null, raw, "vLLM request failed: " + resp.StatusCode);
        }

        VllmChatResponse? chatResponse = JsonSerializer.Deserialize<VllmChatResponse>(raw, _jsonOptions);
        if (chatResponse == null || chatResponse.Choices == null || chatResponse.Choices.Count == 0)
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

        // Validate it is JSON (without transforming it)
        try
        {
            using JsonDocument doc = JsonDocument.Parse(argsJson);
        }
        catch (Exception ex)
        {
            return (null, raw, "Tool arguments were not valid JSON: " + ex.Message);
        }

        return (argsJson, raw, null);
    }

    private string BuildSystemPrompt(bool strict)
    {
        string strictLine = strict
            ? "You MUST return a valid tool call. Do NOT include explanations."
            : "Prefer a tool call. Do not include irrelevant text.";

        // IMPORTANT: This is the contract you want the model to follow.
        // - No function_score, no function, no value nodes.
        // - Only allowed AST node types.
        // - Country codes: ISO-3166-1 alpha-3 lowercase where applicable.
        // - Include geohex_agg when the user asks for map/grid/heatmap/density.
        return
            "You translate natural language biodiversity search prompts into a Boolean API request JSON.\n" +
            "Return ONLY via a tool call named build_boolean_query.\n" +
            strictLine + "\n\n" +
            "OUTPUT SHAPE (tool arguments) MUST be:\n" +
            "{\n" +
            "  \"query\": {\n" +
            "    \"geohex_agg\": {\"field\":\"geopoint\",\"only\":false,\"precision\":2,\"size\":null,\"shardSize\":null} | null,\n" +
            "    \"bounding_box\": {\"top_left\":{\"lat\":N,\"lon\":N},\"bottom_right\":{\"lat\":N,\"lon\":N}} | null,\n" +
            "    \"size\": <integer>,\n" +
            "    \"query\": <AST>\n" +
            "  }\n" +
            "}\n\n" +
            "AST RULES:\n" +
            "- Allowed node types ONLY: and, or, not, term, range, knn.\n" +
            "- and/or nodes use: {\"type\":\"and\",\"children\":[...]}\n" +
            "- not node uses: {\"type\":\"not\",\"child\":{...}}\n" +
            "- term node uses: {\"type\":\"term\",\"field\":\"<field>\",\"value\":\"<string>\"}\n" +
            "- range node uses: {\"type\":\"range\",\"field\":\"<field>\",\"gte\":N,\"lte\":N,\"gt\":N,\"lt\":N} (omit unused)\n" +
            "- knn node uses: {\"type\":\"knn\",\"k\":N,\"numCandidates\":N,\"vector\":[...]} ONLY if user explicitly requests semantic similarity AND provides a vector.\n\n" +
            "FIELD RULES:\n" +
            "- Use only valid field names (examples: kingdom, phylum, class, order, family, genus, species, countrycode, stateprovince, county, geopoint).\n" +
            "- Do NOT invent fields like \"state\".\n\n" +
            "VALUE NORMALIZATION:\n" +
            "- countrycode values should be ISO-3166-1 alpha-3 LOWERCASE when possible (e.g., \"usa\").\n" +
            "- Use lowercase for taxon strings if unsure.\n\n" +
            "MAP/GRID INTENT:\n" +
            "- If the prompt asks for a map, density grid, hex grid, heatmap, or record density, include geohex_agg (field=\"geopoint\", precision=2, only=false).\n";
    }

    private VllmToolDefinition BuildToolDefinition()
    {
        // Tool schema that matches the envelope you described: { query: { geohex_agg, bounding_box, size, query(ast) } }
        object parameters = new
        {
            type = "object",
            additionalProperties = false,
            properties = new
            {
                query = new
                {
                    type = "object",
                    additionalProperties = false,
                    properties = new
                    {
                        geohex_agg = new
                        {
                            anyOf = new object[]
                            {
                                new
                                {
                                    type = "object",
                                    additionalProperties = false,
                                    properties = new
                                    {
                                        field = new { type = "string" },
                                        only = new { type = "boolean" },
                                        precision = new { type = "integer", minimum = 0, maximum = 15 },
                                        size = new { type = new[] { "integer", "null" } },
                                        shardSize = new { type = new[] { "integer", "null" } }
                                    },
                                    required = new[] { "field", "only", "precision" }
                                },
                                new { type = "null" }
                            }
                        },
                        bounding_box = new
                        {
                            anyOf = new object[]
                            {
                                new
                                {
                                    type = "object",
                                    additionalProperties = false,
                                    properties = new
                                    {
                                        top_left = new
                                        {
                                            type = "object",
                                            additionalProperties = false,
                                            properties = new
                                            {
                                                lat = new { type = "number" },
                                                lon = new { type = "number" }
                                            },
                                            required = new[] { "lat", "lon" }
                                        },
                                        bottom_right = new
                                        {
                                            type = "object",
                                            additionalProperties = false,
                                            properties = new
                                            {
                                                lat = new { type = "number" },
                                                lon = new { type = "number" }
                                            },
                                            required = new[] { "lat", "lon" }
                                        }
                                    },
                                    required = new[] { "top_left", "bottom_right" }
                                },
                                new { type = "null" }
                            }
                        },
                        size = new { type = "integer", minimum = 0, maximum = 10000 },
                        query = new
                        {
                            type = "object",
                            description = "AST root node",
                            additionalProperties = true
                        }
                    },
                    required = new[] { "size", "query" }
                }
            },
            required = new[] { "query" }
        };

        return new VllmToolDefinition
        {
            Type = "function",
            Function = new VllmToolFunction
            {
                Name = "build_boolean_query",
                Description = "Build a Boolean API request body (envelope + AST).",
                Parameters = parameters
            }
        };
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
