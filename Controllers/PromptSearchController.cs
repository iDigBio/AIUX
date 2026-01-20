using Microsoft.AspNetCore.Mvc;
using PromptToBoolMvc.Models;
using PromptToBoolMvc.Services;

namespace PromptToBoolMvc.Controllers;

[ApiController]
[Route("api/prompt-search")]
public sealed class PromptSearchController : ControllerBase
{
    private readonly LlmBoolService _llmBoolService;
    private readonly BooleanSearchService _booleanSearchService;

    public PromptSearchController(LlmBoolService llmBoolService, BooleanSearchService booleanSearchService)
    {
        _llmBoolService = llmBoolService;
        _booleanSearchService = booleanSearchService;
    }

    [HttpPost]
    public async Task<ActionResult<PromptSearchResponse>> Post([FromBody] PromptSearchRequest request, CancellationToken cancellationToken)
    {
        if (request == null || string.IsNullOrWhiteSpace(request.Prompt))
        {
            return BadRequest(new PromptSearchResponse
            {
                Error = "Prompt is required."
            });
        }

        (PromptToBoolMvc.Models.BoolAst.BooleanSearchRequest? query, string llmRaw, string? llmError)
            = await _llmBoolService.GenerateBooleanQueryAsync(request, cancellationToken);

        if (query == null)
        {
            return Ok(new PromptSearchResponse
            {
                Prompt = request.Prompt,
                GeneratedQuery = null,
                Results = null,
                LlmRawResponse = llmRaw,
                Error = llmError ?? "Unknown error generating query."
            });
        }

        (System.Text.Json.JsonElement? results, string boolRaw, string? boolError)
            = await _booleanSearchService.ExecuteAsync(query, cancellationToken);

        string combinedRaw = "=== LLM RAW ===\n" + llmRaw + "\n\n=== BOOLEAN API RAW ===\n" + boolRaw;

        return Ok(new PromptSearchResponse
        {
            Prompt = request.Prompt,
            GeneratedQuery = query,
            Results = results,
            LlmRawResponse = combinedRaw,
            Error = boolError
        });
    }
}
