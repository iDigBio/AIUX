using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Configuration;
using PromptToBoolMvc.Models;
using PromptToBoolMvc.Models.BoolAst;
using PromptToBoolMvc.Models.Vllm;

namespace PromptToBoolMvc.Services;

public static class LocationAstDetector
{
    private static readonly HashSet<string> LocationFields = new HashSet<string>(StringComparer.Ordinal)
    {
        // DwC-ish “location” constraints
        "countrycode",
        "stateprovince",
        "county",
        "municipality",
        "locality",
        "waterbody",
        "island",
        "islandgroup",
        "continent",
        "highergeography",
        "verbatimlocality"
        // add more if you want
    };

    public static bool ContainsLocationConstraint(AstNode node)
    {
        if (node is TermNode term)
        {
            return LocationFields.Contains(term.Field);
        }

        if (node is RangeNode range)
        {
            return LocationFields.Contains(range.Field);
        }

        if (node is AndNode andNode)
        {
            foreach (AstNode child in andNode.Children)
            {
                if (ContainsLocationConstraint(child)) return true;
            }
        }

        if (node is OrNode orNode)
        {
            foreach (AstNode child in orNode.Children)
            {
                if (ContainsLocationConstraint(child)) return true;
            }
        }

        if (node is NotNode notNode && notNode.Child != null)
        {
            return ContainsLocationConstraint(notNode.Child);
        }

        return false;
    }
}


public sealed class LlmBoolService
{
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly IConfiguration _configuration;
    private readonly JsonSerializerOptions _jsonOptions;

    private static readonly Dictionary<string, string> FieldSynonyms = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
    {
        // Your common mismatch
        //["country"] = "countrycode", // country *is* a valid field
        ["country_code"] = "countrycode",
        ["countryCode"] = "countrycode",
        ["state"] = "stateprovince",  // there is no state field

        // Optional future-proofing (add more as you see them in logs)
        ["familyname"] = "family"
    };

    private static void NormalizeBooleanRequestJson(JsonNode rootNode)
    {
        JsonObject? obj = rootNode as JsonObject;
        if (obj == null)
        {
            return;
        }

        if (obj.TryGetPropertyValue("query", out JsonNode? queryNode) && queryNode is JsonObject queryObj)
        {
            NormalizeAstNode(queryObj);
        }
    }

    private static void EnsureTypeFirst(JsonObject node)
    {
        if (!node.TryGetPropertyValue("type", out JsonNode? typeNode) || typeNode == null)
        {
            return;
        }

        // If "type" is already first, do nothing.
        IEnumerator<KeyValuePair<string, JsonNode?>> enumerator = node.GetEnumerator();
        if (enumerator.MoveNext() && string.Equals(enumerator.Current.Key, "type", StringComparison.Ordinal))
        {
            return;
        }

        // Clone values so we never move nodes between parents.
        JsonNode typeClone = typeNode.DeepClone();

        List<KeyValuePair<string, JsonNode?>> otherProps = new List<KeyValuePair<string, JsonNode?>>();
        foreach (KeyValuePair<string, JsonNode?> kvp in node)
        {
            if (string.Equals(kvp.Key, "type", StringComparison.Ordinal))
            {
                continue;
            }

            JsonNode? clonedValue = kvp.Value == null ? null : kvp.Value.DeepClone();
            otherProps.Add(new KeyValuePair<string, JsonNode?>(kvp.Key, clonedValue));
        }

        node.Clear();
        node["type"] = typeClone;

        foreach (KeyValuePair<string, JsonNode?> kvp in otherProps)
        {
            node[kvp.Key] = kvp.Value;
        }
    }


    private static void NormalizeAstNode(JsonObject node)
    {
        // Normalize "type" first (helps safety when other keys come first)
        string type = GetString(node, "type") ?? string.Empty;

        // Normalize field name + synonyms
        if (node.TryGetPropertyValue("field", out JsonNode? fieldNode) && fieldNode != null)
        {
            string? field = fieldNode.GetValue<string>();
            if (!string.IsNullOrWhiteSpace(field))
            {
                string normalizedField = field.Trim();

                // Lowercase canonical form (your fields are lowercase)
                normalizedField = normalizedField.ToLowerInvariant();

                // Apply synonym mapping
                if (FieldSynonyms.TryGetValue(normalizedField, out string? mapped))
                {
                    normalizedField = mapped;
                }

                node["field"] = normalizedField;
            }
        }

        // Fix range nodes that come in as: { type:"range", field:"dqs", value:{ gte:0.8 } }
        if (string.Equals(type, "range", StringComparison.OrdinalIgnoreCase))
        {
            if (node.TryGetPropertyValue("value", out JsonNode? valueNode) && valueNode is JsonObject valueObj)
            {
                CopyIfPresent(valueObj, node, "gte");
                CopyIfPresent(valueObj, node, "lte");
                CopyIfPresent(valueObj, node, "gt");
                CopyIfPresent(valueObj, node, "lt");

                // Remove wrapper to match your strict RangeNode model
                node.Remove("value");
            }
        }

        // Recurse on AND/OR children
        if (string.Equals(type, "and", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(type, "or", StringComparison.OrdinalIgnoreCase))
        {
            if (node.TryGetPropertyValue("children", out JsonNode? childrenNode) && childrenNode is JsonArray arr)
            {
                for (int i = 0; i < arr.Count; i++)
                {
                    if (arr[i] is JsonObject childObj)
                    {
                        NormalizeAstNode(childObj);
                    }
                }
            }
        }

        // Recurse on NOT child
        if (string.Equals(type, "not", StringComparison.OrdinalIgnoreCase))
        {
            if (node.TryGetPropertyValue("child", out JsonNode? childNode) && childNode is JsonObject childObj)
            {
                NormalizeAstNode(childObj);
            }
        }

        EnsureTypeFirst(node);
    }

    private static void CopyIfPresent(JsonObject from, JsonObject to, string key)
    {
        if (from.TryGetPropertyValue(key, out JsonNode? value) && value != null)
        {
            to[key] = value.DeepClone();
        }
    }

    private static string? GetString(JsonObject obj, string prop)
    {
        if (!obj.TryGetPropertyValue(prop, out JsonNode? node) || node == null)
        {
            return null;
        }

        try
        {
            return node.GetValue<string>();
        }
        catch
        {
            return null;
        }
    }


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
            ToolChoice = "required",
            /*
            ToolChoice = new Dictionary<string, object>
            {
                ["type"] = "function",
                ["function"] = new Dictionary<string, object>
                {
                    ["name"] = "build_boolean_query"
                }
            },
            */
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
        BooleanSearchRequest? parsed = null;
        string? error = null;
        string? normalizedJson = null;

        try
        {
            JsonNode? rootNode = JsonNode.Parse(argsJson);
            if (rootNode == null)
            {
                error = "Tool arguments JSON parsed to null.";
            }
            else
            {
                // Normalize AST (field synonyms, range.value, type-first ordering, etc.)
                NormalizeBooleanRequestJson(rootNode);

                // Serialize normalized JSON for debugging & final deserialization
                normalizedJson = rootNode.ToJsonString(new JsonSerializerOptions
                {
                    PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
                    WriteIndented = false
                });

                parsed = JsonSerializer.Deserialize<BooleanSearchRequest>(
                    normalizedJson,
                    _jsonOptions
                );

                if (parsed == null)
                {
                    error = "Parsed tool arguments were null after normalization.";
                }
                else
                {
                    // Enforce caller-provided size
                    parsed.Size = request.Size;
                }
            }
        }
        catch (Exception ex)
        {
            error =
                "Failed to parse tool arguments into BooleanSearchRequest: "
                + ex.Message
                + (normalizedJson == null
                    ? string.Empty
                    : "\n\nNormalized JSON:\n" + normalizedJson);
        }

        if (parsed == null)
        {
            return (null, raw, error ?? "Unknown parsing error.");
        }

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
        object parameters = new
        {
            type = "object",
            additionalProperties = false,
            properties = new
            {
                size = new
                {
                    type = "integer",
                    minimum = 1,
                    maximum = 500
                },
                query = new
                {
                    type = "object",
                    description = "Boolean AST root node. Must include 'type' and (usually) 'children'.",
                    additionalProperties = true
                }
            },
            required = new[] { "size", "query" }
        };

        return new VllmToolDefinition
        {
            Type = "function",
            Function = new VllmToolFunction
            {
                Name = "build_boolean_query",
                Description = "Build a boolean AST request for the search API",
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
