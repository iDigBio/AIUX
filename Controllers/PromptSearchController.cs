using Microsoft.AspNetCore.Mvc;
using PromptToBoolMvc.Models;
using PromptToBoolMvc.Models.BooleanApi;
using PromptToBoolMvc.Services;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace PromptToBoolMvc.Controllers;

[ApiController]
[Route("api/prompt-search")]
public sealed class PromptSearchController : ControllerBase
{
    private readonly LlmBoolService _llm;
    private readonly BooleanSearchService _boolApi;

    public PromptSearchController(LlmBoolService llm, BooleanSearchService boolApi)
    {
        _llm = llm;
        _boolApi = boolApi;
    }

    [HttpPost]
    public async Task<ActionResult<PromptSearchResponse>> Post(
        [FromBody] PromptSearchRequest request,
        CancellationToken cancellationToken)
    {
        if (request == null || string.IsNullOrWhiteSpace(request.Prompt))
        {
            return BadRequest("prompt is required.");
        }

        int maxAttempts = 3;

        StringBuilder rawBuilder = new StringBuilder();
        string? feedback = null;

        // Track what we actually sent, and what actually succeeded.
        string? lastAttemptToolArgsJson = null;
        string? successfulToolArgsJson = null;

        JsonElement? lastResults = null;
        string lastBoolRaw = string.Empty;
        string? lastError = null;

        for (int attempt = 1; attempt <= maxAttempts; attempt++)
        {
            (string? toolArgsJson, string llmRaw, string? llmErr) =
                await _llm.GenerateToolArgsJsonAsync(request, feedback, cancellationToken);

            rawBuilder.AppendLine("=== LLM RAW (attempt " + attempt + ") ===");
            rawBuilder.AppendLine(llmRaw);
            rawBuilder.AppendLine();

            if (string.IsNullOrWhiteSpace(toolArgsJson))
            {
                lastError = llmErr ?? "LLM did not produce tool args.";
                feedback = lastError;
                continue;
            }

            // Enforce caller-provided size by patching query.size
            toolArgsJson = ForceEnvelopeSize(toolArgsJson, request.Size);

            // Record the JSON we are about to POST
            lastAttemptToolArgsJson = toolArgsJson;

            (JsonElement? results, string boolRaw, string? boolErr) =
                await _boolApi.ExecuteRawJsonAsync(toolArgsJson, cancellationToken);

            rawBuilder.AppendLine("=== BOOLEAN API RAW (attempt " + attempt + ") ===");
            rawBuilder.AppendLine(boolRaw);
            rawBuilder.AppendLine();

            lastBoolRaw = boolRaw;

            if (boolErr == null)
            {
                // Success — capture the exact JSON that produced results
                successfulToolArgsJson = toolArgsJson;
                lastResults = results;
                lastError = null;
                break;
            }

            // Failure — feed Boolean API error back to LLM
            lastError = boolErr;

            string clippedRaw = boolRaw.Length > 2000 ? boolRaw.Substring(0, 2000) : boolRaw;
            feedback =
                "Boolean API error:\n" + boolErr + "\n\n" +
                "Previous tool args JSON:\n" + toolArgsJson + "\n\n" +
                "Boolean API raw response (clipped):\n" + clippedRaw;
        }

        // Prefer the successful JSON for display; otherwise show the last attempt
        string? toDisplayJson = successfulToolArgsJson ?? lastAttemptToolArgsJson;

        // Best-effort parsed envelope (only for display). This may be null if the JSON doesn't match your AstNode models.
        PromptBooleanEnvelope? displayEnvelope = null;
        if (!string.IsNullOrWhiteSpace(toDisplayJson))
        {
            displayEnvelope = TryBuildEnvelopeForResponse(toDisplayJson);
        }

        PromptSearchResponse response = new PromptSearchResponse
        {
            Prompt = request.Prompt,
            GeneratedQuery = displayEnvelope,
            GeneratedQueryRawJson = toDisplayJson, // <-- ALWAYS show the exact JSON we posted (prefer successful)
            Results = lastResults,
            LlmRawResponse = rawBuilder.ToString().TrimEnd(),
            Error = lastError
        };

        return Ok(response);
    }

    private static string ForceEnvelopeSize(string toolArgsJson, int size)
    {
        try
        {
            JsonNode? root = JsonNode.Parse(toolArgsJson);
            if (root == null)
            {
                return toolArgsJson;
            }

            // Two accepted shapes:
            // A) { "Query": { "size":..., "query":..., ... } }
            // B) { "query": { "size":..., "query":..., ... } }
            JsonObject? obj = root as JsonObject;
            if (obj == null)
            {
                return toolArgsJson;
            }

            JsonObject? inner = null;

            if (obj.TryGetPropertyValue("Query", out JsonNode? qCap) && qCap is JsonObject qCapObj)
            {
                inner = qCapObj;
            }
            else if (obj.TryGetPropertyValue("query", out JsonNode? qLow) && qLow is JsonObject qLowObj)
            {
                inner = qLowObj;
            }

            if (inner == null)
            {
                return toolArgsJson;
            }

            inner["size"] = size;

            JsonSerializerOptions opts = new JsonSerializerOptions
            {
                PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
                WriteIndented = false
            };

            return root.ToJsonString(opts);
        }
        catch
        {
            return toolArgsJson;
        }
    }

    private static PromptBooleanEnvelope? TryBuildEnvelopeForResponse(string toolArgsJson)
    {
        // IMPORTANT: This is for DISPLAY ONLY. If the LLM produces the wrong AST shape,
        // this will fail because BooleanApiQueryBody.Query is typed as AstNode.
        // That’s OK because we still return GeneratedQueryRawJson.

        try
        {
            // If it already is the C# envelope form, deserialize directly.
            JsonSerializerOptions opts = new JsonSerializerOptions
            {
                PropertyNamingPolicy = JsonNamingPolicy.CamelCase
            };

            PromptBooleanEnvelope? direct = JsonSerializer.Deserialize<PromptBooleanEnvelope>(toolArgsJson, opts);
            if (direct != null && direct.Query != null && direct.Query.Query != null)
            {
                return direct;
            }
        }
        catch
        {
            // fall through
        }

        // If it is the LLM tool args form: { "query": { ... } }, wrap into { "Query": ... }.
        try
        {
            JsonNode? root = JsonNode.Parse(toolArgsJson);
            JsonObject? obj = root as JsonObject;
            if (obj == null)
            {
                return null;
            }

            if (!obj.TryGetPropertyValue("query", out JsonNode? qLow) || qLow == null)
            {
                return null;
            }

            string innerJson = qLow.ToJsonString(new JsonSerializerOptions
            {
                PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
                WriteIndented = false
            });

            JsonSerializerOptions innerOpts = new JsonSerializerOptions
            {
                PropertyNamingPolicy = JsonNamingPolicy.CamelCase
            };

            BooleanApiQueryBody? body = JsonSerializer.Deserialize<BooleanApiQueryBody>(innerJson, innerOpts);
            if (body == null)
            {
                return null;
            }

            PromptBooleanEnvelope wrapped = new PromptBooleanEnvelope
            {
                Query = body
            };

            return wrapped;
        }
        catch
        {
            return null;
        }
    }
}
