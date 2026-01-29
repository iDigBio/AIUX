using System.Text.Json;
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
    /// Ask vLLM to produce a tool call, and return the raw tool arguments JSON string.
    /// We do NOT deserialize/normalize here (the Boolean API is the validator).
    /// </summary>
    public async Task<(string? ToolArgsJson, string RawResponse, string? Error)> GenerateToolArgsJsonAsync(
        PromptSearchRequest request,
        string? feedback,
        CancellationToken cancellationToken)
    {
        if (request == null || string.IsNullOrWhiteSpace(request.Prompt))
        {
            return (null, string.Empty, "Prompt is required.");
        }

        string modelName = _configuration["Vllm:Model"] ?? "meta-llama/Llama-3.3-70B-Instruct";
        string sysPrompt = BuildSystemPrompt(request.Strict);

        VllmToolDefinition tool = BuildToolDefinition();

        List<VllmChatMessage> messages = new List<VllmChatMessage>
        {
            new VllmChatMessage { Role = "system", Content = sysPrompt },
            new VllmChatMessage { Role = "user", Content = request.Prompt }
        };

        if (!string.IsNullOrWhiteSpace(feedback))
        {
            // Feed Boolean API errors back to the model to repair the exact JSON shape.
            messages.Add(new VllmChatMessage
            {
                Role = "user",
                Content =
                    "The previous query failed validation/execution. " +
                    "Fix the JSON and call build_boolean_query again. " +
                    "Here is the error/output to repair against:\n" +
                    feedback
            });
        }

        VllmChatRequest chatRequest = new VllmChatRequest
        {
            Model = modelName,
            Temperature = ReadDouble("Vllm:Temperature", 0.1),
            MaxTokens = ReadInt("Vllm:MaxTokens", 700),
            Tools = new List<VllmToolDefinition> { tool },

            // Force tool usage
            ToolChoice = "required",
            Messages = messages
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
        if (string.IsNullOrWhiteSpace(argsJson))
        {
            return (null, raw, "Tool arguments were empty.");
        }

        return (argsJson, raw, null);
    }

    private string BuildSystemPrompt(bool strict)
    {
        string strictLine = strict
            ? "You MUST return a valid tool call. Do NOT include explanations."
            : "Prefer a tool call. Do not include irrelevant text.";

        return
            "You translate a natural language biodiversity prompt into the EXACT JSON body for our Boolean API prompt query.\n" +
            "Return ONLY via the tool call named build_boolean_query.\n" +
            strictLine + "\n\n" +
            "Output JSON SHAPE (tool arguments) MUST be:\n" +
            "{\n" +
            "  \"query\": {\n" +
            "    \"geohex_agg\": { \"field\":\"geopoint\", \"only\": false, \"precision\": 2, \"size\": null, \"shardSize\": null } | null,\n" +
            "    \"bounding_box\": { \"top_left\": {\"lat\": <num>, \"lon\": <num>}, \"bottom_right\": {\"lat\": <num>, \"lon\": <num>} } | null,\n" +
            "    \"size\": <int>,\n" +
            "    \"query\": <BOOLEAN AST ROOT NODE>\n" +
            "  }\n" +
            "}\n\n" +
            "BOOLEAN AST NODE TYPES allowed: and, or, not, term, range, knn.\n" +
            "Rules:\n" +
            "- Always use lowercase field names.\n" +
            "- term.value is a string.\n" +
            "- range uses gte/lte/gt/lt numeric fields (no nested value object).\n" +
            "- If user asks for a map/grid/heatmap/density, include geohex_agg (field geopoint).\n" +
            "- If you don't know a bounding box, set bounding_box to null.\n";
    }

    private VllmToolDefinition BuildToolDefinition()
    {
        object parameters = new
        {
            type = "object",
            additionalProperties = false,
            properties = new
            {
                // Tool args root must contain "query"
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
                                    shardSize = new { type = new[] { "integer", "null" } },
                                    size = new { type = new[] { "integer", "null" } }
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

                        // AST root node
                        query = new
                        {
                            type = "object",
                            additionalProperties = true,
                            properties = new
                            {
                                type = new { type = "string", @enum = new[] { "and", "or", "not", "term", "range", "knn" } },

                                // boolean nodes
                                children = new { type = "array", items = new { type = "object" } },
                                child = new { type = "object" },

                                // term
                                field = new { type = "string" },
                                value = new { type = "string" },

                                // range
                                gte = new { type = "number" },
                                lte = new { type = "number" },
                                gt = new { type = "number" },
                                lt = new { type = "number" },

                                // knn
                                k = new { type = "integer" },
                                numCandidates = new { type = "integer" },
                                vector = new { type = "array", items = new { type = "number" } }
                            },
                            required = new[] { "type" }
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
                Description = "Build the exact JSON body for the Boolean API (envelope with query + AST).",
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
