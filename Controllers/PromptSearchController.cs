using Microsoft.AspNetCore.Mvc;
using PromptToBoolMvc.Models;
using PromptToBoolMvc.Models.BoolAst;
using PromptToBoolMvc.Services;

namespace PromptToBoolMvc.Controllers;

[ApiController]
[Route("api/prompt-search")]
public sealed class PromptSearchController : ControllerBase
{
    private readonly LlmBoolService _llmBoolService;
    private readonly BooleanSearchService _booleanSearchService;
    private readonly IConfiguration _configuration;

    public PromptSearchController(LlmBoolService llmBoolService, BooleanSearchService booleanSearchService, IConfiguration configuration)
    {
        _llmBoolService = llmBoolService;
        _booleanSearchService = booleanSearchService;
        _configuration = configuration;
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

        //bool geoEnabled = _configuration.GetValue<bool>("GeoHex:Enabled");
        bool geoEnabled = true;
        if (geoEnabled && LocationAstDetector.ContainsLocationConstraint(query.Query))
        {
            query.Geohex = new GeoHexGridRequest
            {
                Field = _configuration["GeoHex:Field"] ?? "location",
                Precision = _configuration.GetValue<int>("GeoHex:Precision"),
                AggName = _configuration["GeoHex:AggName"] ?? "geohex"
            };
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
