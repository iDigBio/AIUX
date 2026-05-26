using Microsoft.AspNetCore.Mvc;
using System.Text.Json;
using PromptToBoolMvc.Models;
using PromptToBoolMvc.Models.BooleanApi;
using PromptToBoolMvc.Services;
using Microsoft.CodeAnalysis.Diagnostics;
using System.Text.RegularExpressions;

namespace PromptToBoolMvc.Controllers;

[ApiController]
[Route("api/prompt-search")]
public sealed class PromptSearchController : ControllerBase
{
    private readonly LlmBoolService _llm;
    private readonly BooleanSearchService _boolApi;

    private readonly JsonSerializerOptions _camel = new JsonSerializerOptions
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = true
    };

    private static JsonElement? TryParseJsonElement(string json)
    {
        try
        {
            using JsonDocument doc = JsonDocument.Parse(json);
            return doc.RootElement.Clone();
        }
        catch
        {
            return null;
        }
    }

    // Works even when llmRaw has banners / multiple attempts
    private static string? TryExtractToolArgumentsJsonFromLlmRaw(string llmRaw, out string note)
    {
        note = "OK";

        if (string.IsNullOrWhiteSpace(llmRaw))
        {
            note = "llmRaw was empty.";
            return null;
        }

        int firstBrace = llmRaw.IndexOf('{');
        if (firstBrace < 0)
        {
            note = "No '{' found in llmRaw; cannot parse JSON.";
            return null;
        }

        for (int i = firstBrace; i < llmRaw.Length; i++)
        {
            if (llmRaw[i] != '{') continue;

            string candidate = llmRaw.Substring(i);

            try
            {
                using JsonDocument doc = JsonDocument.Parse(candidate);

                if (!doc.RootElement.TryGetProperty("choices", out JsonElement choices) || choices.GetArrayLength() == 0)
                {
                    note = "Parsed JSON but missing choices[0].";
                    return null;
                }

                JsonElement msg = choices[0].GetProperty("message");

                if (!msg.TryGetProperty("tool_calls", out JsonElement toolCalls) || toolCalls.GetArrayLength() == 0)
                {
                    note = "Parsed JSON but no tool_calls.";
                    return null;
                }

                JsonElement fn = toolCalls[0].GetProperty("function");

                if (!fn.TryGetProperty("arguments", out JsonElement args))
                {
                    note = "Parsed JSON but missing function.arguments.";
                    return null;
                }

                string? argsJson = args.GetString();
                if (string.IsNullOrWhiteSpace(argsJson))
                {
                    note = "function.arguments was null/empty.";
                    return null;
                }

                using JsonDocument _ = JsonDocument.Parse(argsJson);
                return argsJson;
            }
            catch
            {
                // keep scanning
            }
        }

        note = "Failed to parse any JSON object from llmRaw transcript.";
        return null;
    }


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

        // Repair loop controls
        int maxAttempts = 12;
        int attempt = 0;

        string? priorToolArgsJson = null;
        string? priorBoolApiError = null;

        PromptSearchDiagnostics diag = new PromptSearchDiagnostics
        {
            Prompt = request.Prompt,
            MaxAttempts = maxAttempts
        };

        string boolRawLast = string.Empty;

        PromptBooleanEnvelope? lastEnvelope = null;
        JsonElement? lastResults = null;

        while (attempt < maxAttempts)
        {
            attempt++;

            PromptSearchAttemptLog attemptLog = new PromptSearchAttemptLog
            {
                Attempt = attempt,
                PriorToolArgsJson = priorToolArgsJson,
                PriorBoolApiError = priorBoolApiError
            };

            diag.Attempts.Add(attemptLog);

            // 1) Call LLM
            (string? toolArgsJson, string llmRaw, string? llmErr) =
                await _llm.GenerateToolArgsJsonAsync(
                    request,
                    priorToolArgsJson,
                    priorBoolApiError,
                    cancellationToken);

            attemptLog.Llm.RawResponse = llmRaw;
            attemptLog.Llm.Error = llmErr;

            // Prefer toolArgsJson returned by service, but also attempt extraction from llmRaw for diagnostics
            string? extractedArgs = TryExtractToolArgumentsJsonFromLlmRaw(llmRaw, out string extractNote);

            attemptLog.Llm.ToolArgsExtractNote = extractNote;
            attemptLog.Llm.ToolArgsJson = toolArgsJson ?? extractedArgs;

            // Validate tool args are JSON (record error, don’t throw)
            if (!string.IsNullOrWhiteSpace(attemptLog.Llm.ToolArgsJson))
            {
                try
                {
                    using JsonDocument _ = JsonDocument.Parse(attemptLog.Llm.ToolArgsJson);
                    attemptLog.Llm.ToolArgsValidJson = true;
                }
                catch (Exception ex)
                {
                    attemptLog.Llm.ToolArgsValidJson = false;
                    attemptLog.Llm.ToolArgsJsonError = ex.Message;
                }
            }
            else
            {
                attemptLog.Llm.ToolArgsValidJson = false;
                attemptLog.Llm.ToolArgsJsonError = "No tool arguments JSON produced.";
            }

            // If no JSON tool args, stop and return (but diagnostics still contains attempt info)
            if (string.IsNullOrWhiteSpace(attemptLog.Llm.ToolArgsJson) || !attemptLog.Llm.ToolArgsValidJson)
            {
                string diagJson = JsonSerializer.Serialize(diag, new JsonSerializerOptions
                {
                    PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
                    WriteIndented = true
                });

                return Ok(new PromptSearchResponse
                {
                    Prompt = request.Prompt,
                    GeneratedQuery = null,
                    Results = null,
                    //LlmRawResponse = diagJson,
                    Error = llmErr ?? attemptLog.Llm.ToolArgsJsonError ?? "LLM failed to produce valid tool arguments JSON."
                });
            }

            // 2) Local validation: size must match request.Size without mutating JSON
            string? sizeMismatchError = ValidateSize(attemptLog.Llm.ToolArgsJson!, request.Size);
            attemptLog.LocalValidation.SizeValidation = sizeMismatchError ?? "OK";

            if (sizeMismatchError != null)
            {
                priorToolArgsJson = attemptLog.Llm.ToolArgsJson;
                priorBoolApiError = sizeMismatchError;
                continue;
            }

            // 3) Optional: try deserialize envelope for returning generatedQuery (does not affect POST)
            try
            {
                lastEnvelope = TryDeserializeEnvelope(attemptLog.Llm.ToolArgsJson!);
                attemptLog.LocalValidation.EnvelopeDeserialize = lastEnvelope == null ? "Failed (non-fatal)" : "OK";
            }
            catch (Exception ex)
            {
                attemptLog.LocalValidation.EnvelopeDeserialize = "Exception: " + ex.Message;
            }

            // 4) Call Boolean API with exact JSON
            attemptLog.BooleanApi.Called = true;

            (JsonElement? results, string boolRaw, string? boolErr) =
                await _boolApi.ExecuteRawJsonAsync(attemptLog.Llm.ToolArgsJson!, cancellationToken);

            attemptLog.BooleanApi.RawResponse = boolRaw;
            attemptLog.BooleanApi.Error = boolErr;
            attemptLog.BooleanApi.Accepted = (boolErr == null);

            if (boolErr == null)
            {
                lastResults = results;

                string diagJson = JsonSerializer.Serialize(diag, new JsonSerializerOptions
                {
                    PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
                    WriteIndented = true
                });

                // Return generated query as JSON if your model supports it; otherwise return the string
                JsonElement? generatedQueryElement = TryParseJsonElement(attemptLog.Llm.ToolArgsJson!);

                return Ok(new PromptSearchResponse
                {
                    Prompt = request.Prompt,
                    GeneratedQuery = JsonSerializer.Serialize(generatedQueryElement), // or attemptLog.Llm.ToolArgsJson if your type is string
                    Results = lastResults,
                    //LlmRawResponse = diagJson,
                    Error = null
                });
            }

            // 5) Feed back error for repair; use the raw body (the model needs details)
            priorToolArgsJson = attemptLog.Llm.ToolArgsJson!;
            priorBoolApiError = boolRaw;

            if (IsLikelyUnrecoverable(boolErr))
            {
                break;
            }
        }

        // If we exit loop without success, return diagnostics anyway
        {
            string diagJson = JsonSerializer.Serialize(diag, new JsonSerializerOptions
            {
                PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
                WriteIndented = true
            });

            return Ok(new PromptSearchResponse
            {
                Prompt = request.Prompt,
                GeneratedQuery = JsonSerializer.Serialize(lastEnvelope),
                Results = lastResults,
                //LlmRawResponse = diagJson,
                Error = "Max attempts reached without an accepted Boolean API request."
            });
        }
    }

    private static bool IsLikelyUnrecoverable(string err)
    {
        string e = err.ToLowerInvariant();

        // Tune these to your API behavior:
        // - if your Boolean API returns consistent messages for unrecoverable issues,
        //   add them here to stop the loop early.
        if (e.Contains("request body too large")) return true;
        if (e.Contains("out of memory")) return true;

        return false;
    }

    private static PromptBooleanEnvelope? TryDeserializeEnvelope(string toolArgsJson)
    {
        try
        {
            JsonSerializerOptions opts = new JsonSerializerOptions
            {
                PropertyNamingPolicy = JsonNamingPolicy.CamelCase
            };

            PromptBooleanEnvelope? env = JsonSerializer.Deserialize<PromptBooleanEnvelope>(toolArgsJson, opts);
            return env;
        }
        catch
        {
            return null;
        }
    }

    private static string? ValidateSize(string toolArgsJson, int requestedSize)
    {
        try
        {
            using JsonDocument doc = JsonDocument.Parse(toolArgsJson);
            JsonElement root = doc.RootElement;

            if (!root.TryGetProperty("query", out JsonElement queryObj))
            {
                return "Tool JSON must include top-level property 'query'.";
            }

            if (!queryObj.TryGetProperty("size", out JsonElement sizeEl))
            {
                return "Tool JSON must include 'query.size'.";
            }

            if (sizeEl.ValueKind != JsonValueKind.Number)
            {
                return "Tool JSON 'query.size' must be a number.";
            }

            int modelSize = sizeEl.GetInt32();
            if (modelSize != requestedSize)
            {
                return "Tool JSON 'query.size' must equal the caller-requested size of " + requestedSize.ToString() + ".";
            }

            return null;
        }
        catch (Exception ex)
        {
            return "Tool JSON was not parseable for size validation: " + ex.Message;
        }
    }
}
