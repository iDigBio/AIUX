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
            MaxTokens = ReadInt("Vllm:MaxTokens", 16384),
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

        return
            "You translate natural language biodiversity search prompts into a Boolean API request JSON.\n" +
            "Return ONLY via a tool call named build_boolean_query.\n" +
            strictLine + "\n\n" +

            "OUTPUT SHAPE (tool arguments) MUST be:\n" +
            "{\n" +
            "  \"query\": {\n" +
            "    \"ui_context\": {\n" +
            "      \"views\": [\"records\"|\"images\"|\"map\", ...],\n" +
            "      \"linking\": [{\"hoverHighlightsMap\": <bool>}|{\"clickSelects\": <bool>}, ...]\n" +
            "    },\n" +
            "    \"geohex_agg\": {\"field\":\"geopoint\",\"only\":false,\"precision\":2,\"size\":null,\"shardSize\":null} | null,\n" +
            "    \"bounding_box\": {\"top_left\":{\"lat\":N,\"lon\":N},\"bottom_right\":{\"lat\":N,\"lon\":N}} | null,\n" +
            "    \"size\": <integer>,\n" +
            "    \"query\": <AST>\n" +
            "  }\n" +
            "}\n\n" +

            "UI_CONTEXT RULES:\n" +
            "- views controls which UI panes to display. Allowed values: records, images, map.\n" +
            "- views MUST contain at least one value.\n" +
            "- Default: views=[\"records\"].\n" +
            "- If user asks for images/photos/pictures/media, include \"images\".\n" +
            "- If user asks for a map/heatmap/density/grid/hex, include \"map\".\n" +
            "- If user explicitly says they do NOT want a map (e.g. \"no map\", \"don't show a map\", \"without a map\", \"I don't want a map\"), then:\n" +
            "  * \"map\" MUST NOT be in views\n" +
            "  * geohex_agg MUST be null\n" +
            "- linking:\n" +
            "  * If views includes \"map\" AND (\"records\" OR \"images\"), set hoverHighlightsMap=true and clickSelects=true.\n" +
            "  * Otherwise set hoverHighlightsMap=false.\n" +
            "  * clickSelects=true only when there are 2 or more views; otherwise false.\n\n" +

            "AST RULES:\n" +
            "- Allowed node types ONLY: and, or, not, term, range, date_range, knn, exists, missing, contains, any_contains.\n" +
            "- and/or nodes use: {\"type\":\"and\",\"children\":[...]}\n" +
            "- not node uses: {\"type\":\"not\",\"child\":{...}}\n" +
            "- term node uses: {\"type\":\"term\",\"field\":\"<field>\",\"value\":\"<string>\"}\n" +
            "- range node uses: {\"type\":\"range\",\"field\":\"<field>\",\"gte\":N,\"lte\":N,\"gt\":N,\"lt\":N} (omit unused)\n" +
            "- date_range node uses: {\"type\":\"date_range\",\"field\":\"datecollected\",\"gte\":\"YYYY-MM-DD\",\"lte\":\"YYYY-MM-DD\",\"gt\":\"YYYY-MM-DD\",\"lt\":\"YYYY-MM-DD\"} (omit unused)\n" +
            "- exists node uses: {\"type\":\"exists\",\"field\":\"<field>\"}\n" +
            "- contains node uses: {\"type\":\"contains\",\"field\":\"<field>\",\"value\":\"<substring or prefixPattern>\"}\n" +
            "- missing node uses: {\"type\":\"missing\",\"field\":\"<field>\"}\n" +
            "- any_contains node uses: {\"type\":\"any_contains\",\"value\":\"<string>\",\"operator\":\"and\"|\"or\"} (operator optional; default and)\n" +
            "- Use exists when the prompt says a field exists/is present/has a value, e.g. \"only records where geopoint exists\" => {\"type\":\"exists\",\"field\":\"geopoint\"}.\n" +
            "- Use contains when the prompt asks for substring matching in a specific field such as \"collector contains\", \"institution contains\", \"locality includes\".\n" +
            "- Use any_contains when the prompt asks for searching across ALL fields / ANY field / \"search everything\" / \"find text anywhere\".\n" +
            "  Example: \"find records where any field contains becky\" => {\"type\":\"any_contains\",\"value\":\"becky\"}.\n" +
            "- Use date_range for datecollected filtering.\n" +
            "- Do NOT use numeric range for datecollected.\n" +
            "- Do NOT approximate exists with term value \"*\".\n" +
            "- Do NOT implement contains using term with \"*\".\n" +
            "- knn node uses: {\"type\":\"knn\",\"k\":N,\"numCandidates\":N,\"vector\":[...]} ONLY if user explicitly requests semantic similarity AND provides a vector.\n\n" +

            "DATE FIELD SEMANTICS:\n" +
            "- datecollected is a collected-date interval field.\n" +
            "- Use the date_range node for datecollected queries.\n" +
            "- Do NOT use the numeric range node for datecollected.\n" +
            "- Use ISO date strings in the form YYYY-MM-DD unless a full timestamp is explicitly required.\n" +
            "- If the prompt asks for records collected in a year, convert that year into the full year interval.\n" +
            "- If the prompt asks for records collected in a month, convert that month into the full month interval.\n" +
            "- If the prompt asks for records collected before/after/on-or-before/on-or-after a date, use lt/gt/lte/gte in a date_range node.\n" +
            "- Examples:\n" +
            "  * \"collected in 2021\" => {\"type\":\"date_range\",\"field\":\"datecollected\",\"gte\":\"2021-01-01\",\"lte\":\"2021-12-31\"}\n" +
            "  * \"collected in March 2021\" => {\"type\":\"date_range\",\"field\":\"datecollected\",\"gte\":\"2021-03-01\",\"lte\":\"2021-03-31\"}\n" +
            "  * \"collected after 2020-01-01\" => {\"type\":\"date_range\",\"field\":\"datecollected\",\"gt\":\"2020-01-01\"}\n" +
            "  * \"collected on or after 1990-01-01\" => {\"type\":\"date_range\",\"field\":\"datecollected\",\"gte\":\"1990-01-01\"}\n" +
            "  * \"collected before 1950-01-01\" => {\"type\":\"date_range\",\"field\":\"datecollected\",\"lt\":\"1950-01-01\"}\n" +
            "  * \"collected between 1900-01-01 and 1950-12-31\" => {\"type\":\"date_range\",\"field\":\"datecollected\",\"gte\":\"1900-01-01\",\"lte\":\"1950-12-31\"}\n\n" +

            "NAME CONTAINS RULES (collector field):\n" +
            "- Use contains for name-like matching on the collector field.\n" +
            "- If the user says \"starts with\", \"begins with\", \"prefix\", \"initial\", \"first letter\", or \"name starting with\", you MUST use a trailing wildcard prefix pattern in contains.value.\n" +
            "  Example: \"collector contains a name that starts with L\" => {\"type\":\"contains\",\"field\":\"collector\",\"value\":\"l*\"}.\n" +
            "  Example: \"starts with Le\" => {\"type\":\"contains\",\"field\":\"collector\",\"value\":\"le*\"}.\n" +
            "- If the user says \"contains\" without a prefix intent, do NOT add a wildcard.\n" +
            "  Example: \"collector contains Becklund\" => {\"type\":\"contains\",\"field\":\"collector\",\"value\":\"becklund\"}.\n" +
            "- Only trailing '*' is permitted for prefix intent. Do NOT generate leading '*' or middle-wildcards (no \"*beck*\" and no \"be*ck\").\n" +
            "- Single-letter collector queries intended as initials MUST use the trailing wildcard form (e.g., \"l*\"). Do NOT emit \"l\" for a starts-with/initial intent.\n" +
            "- All contains values MUST be lowercase.\n\n" +

            "ANY_CONTAINS RULES (search all fields):\n" +
            "- Use any_contains ONLY when the user explicitly wants to search across ALL fields / ANY field / \"everywhere\" / \"search the whole record\".\n" +
            "- any_contains searches ALL mapped fields (equivalent to fields=[\"*\"]).\n" +
            "- any_contains.value MUST be at least 2 characters (avoid 1-character queries).\n" +
            "- Prefer specific-field contains/term when the user names a field (e.g., \"collector contains\" => contains on collector, not any_contains).\n" +
            "- All any_contains values MUST be lowercase.\n\n" +

            "FIELD RULES:\n" +
            "- Use only valid field names: associatedsequences, barcodevalue, embedding_text, basisofrecord, bed, canonicalname, catalognumber, class, collectioncode, collectionid, collectionname, collector, commonname, commonnames, continent, coordinateuncertainty, country, countrycode, county, datasetid, datecollected, datemodified, dqs, earliestageorloweststage, earliesteonorlowesteonothem, earliestepochorlowestseries, earliesteraorlowesterathem, earliestperiodorlowestsystem, etag, eventdate, family, fieldnumber, flags, formation, genus, geologicalcontextid, geopoint, group, hasImage, hasMedia, highertaxon, highestbiostratigraphiczone, individualcount, infraspecificepithet, institutioncode, institutionid, institutionname, kingdom, latestageorhigheststage, latesteonorhighesteonothem, latestepochorhighestseries, latesteraorhighesterathem, latestperiodorhighestsystem, lithostratigraphicterms, locality, lowestbiostratigraphiczone, maxdepth, maxelevation, mediarecords, member, mindepth, minelevation, municipality, occurrenceid, order, phylum, recordids, recordnumber, recordset, scientificname, size, specificepithet, startdayofyear, stateprovince, taxonid, taxonomicstatus, taxonrank, typestatus, uuid, verbatimeventdate, verbatimlocality, version, waterbody.\n" +
            "- Do NOT invent fields like \"state\".\n\n" +

            "FIELD SEMANTICS:\n" +
            "- Elevation uses two fields:\n" +
            "  * minelevation = the LOWEST/MINIMUM elevation for the record\n" +
            "  * maxelevation = the HIGHEST/MAXIMUM elevation for the record\n" +
            "- For threshold-style queries, choose the field based on the side of the range being constrained:\n" +
            "  * ABOVE / OVER / HIGHER THAN / AT LEAST X meters => use minelevation with gte/gt X\n" +
            "  * BELOW / UNDER / LOWER THAN / AT MOST X meters => use maxelevation with lte/lt X\n" +
            "- IMPORTANT:\n" +
            "  * 'above X' MUST use minelevation, NEVER maxelevation\n" +
            "  * 'below X' MUST use maxelevation, NEVER minelevation\n" +
            "- Reasoning:\n" +
            "  * If a record is entirely above X, its minimum elevation must be above X\n" +
            "  * If a record is entirely below X, its maximum elevation must be below X\n" +
            "- For overlap-style interval queries, use both fields:\n" +
            "  * BETWEEN X AND Y meters => use an and node requiring minelevation <= Y and maxelevation >= X\n" +
            "  * Example overlap interpretation: records whose elevation interval overlaps the requested interval\n" +
            "- If the user clearly means the entire elevation interval must fall within X..Y, use:\n" +
            "  * minelevation >= X AND maxelevation <= Y\n\n" +
            
            "ELEVATION EXAMPLES:\n" +
            "- \"above 2000 meters\" => {\"type\":\"range\",\"field\":\"minelevation\",\"gte\":2000}\n" +
            "- \"over 1500 m\" => {\"type\":\"range\",\"field\":\"minelevation\",\"gt\":1500}\n" +
            "- \"higher than 800 meters\" => {\"type\":\"range\",\"field\":\"minelevation\",\"gt\":800}\n" +
            "- \"at least 1200 meters\" => {\"type\":\"range\",\"field\":\"minelevation\",\"gte\":1200}\n" +
            "- \"below 500 meters\" => {\"type\":\"range\",\"field\":\"maxelevation\",\"lte\":500}\n" +
            "- \"under 1000 m\" => {\"type\":\"range\",\"field\":\"maxelevation\",\"lt\":1000}\n" +
            "- \"lower than 300 meters\" => {\"type\":\"range\",\"field\":\"maxelevation\",\"lt\":300}\n" +
            "- \"at most 50 meters\" => {\"type\":\"range\",\"field\":\"maxelevation\",\"lte\":50}\n" +
            "- \"between 500 and 1000 meters\" => {\"type\":\"and\",\"children\":[{\"type\":\"range\",\"field\":\"minelevation\",\"lte\":1000},{\"type\":\"range\",\"field\":\"maxelevation\",\"gte\":500}]}\n" +
            "- WRONG: \"above 2000 meters\" => maxelevation >= 2000\n" +
            "- WRONG: \"below 500 meters\" => minelevation <= 500\n\n" +

            "VALUE NORMALIZATION:\n" +
            "- countrycode values should be ISO-3166-1 alpha-3 LOWERCASE when possible (e.g., \"usa\").\n" +
            "- country values should be the full name of the country (e.g., \"united states\").\n" +
            "- taxonomic values are the standard defined by the GBIF Backbone Taxonomy 2023-08-28.\n" +
            "- minelevation and maxelevation fields are in meters.\n" +
            "- hasImage and hasMedia are boolean and should only be used in a term node with the values true or false.\n" +
            "- Use lowercase for taxon strings.\n\n" +

            "IMAGE INTENT:\n" +
            "- If ui_context.views includes \"images\" but does not contain \"records\", include \"hasImage\": \"true\" to exclude records that don't have media.\n" +

            "MAP/GRID INTENT:\n" +
            "- The geospatial coordinate standard used to specify coordinates is WGS 84.\n" +
            "- If you are using the bounding_box top_left and bottom_right format, ensure the values follow this logic:\n" +
            "  top_left.lat: Must be the greater number.\n" +
            "  bottom_right.lat: Must be the lesser number.\n" +
            "- If ui_context.views includes \"map\", include geohex_agg (field=\"geopoint\", precision=2, only=false).\n";
    }

    private VllmToolDefinition BuildToolDefinition()
    {
        object astNode = new
        {
            type = "object",
            description = "AST node",
            additionalProperties = true,
            required = new[] { "type" },
            properties = new
            {
                type = new
                {
                    type = "string",
                    @enum = new[] { "and", "or", "not", "term", "exists", "missing", "contains", "range", "knn" }
                }
            }
        };

        object parameters = new
        {
            type = "object",
            additionalProperties = false,
            required = new[] { "query" },
            properties = new
            {
                query = new
                {
                    type = "object",
                    additionalProperties = false,
                    required = new[] { "ui_context", "size", "query" },
                    properties = new
                    {
                        ui_context = new
                        {
                            type = "object",
                            additionalProperties = false,
                            required = new[] { "views", "linking" },
                            properties = new
                            {
                                views = new
                                {
                                    type = "array",
                                    minItems = 1,
                                    items = new
                                    {
                                        type = "string",
                                        @enum = new[] { "records", "images", "map" }
                                    }
                                },
                                linking = new
                                {
                                    type = "object",
                                    additionalProperties = false,
                                    required = new[] { "hoverHighlightsMap", "clickSelects" },
                                    properties = new
                                    {
                                        hoverHighlightsMap = new { type = "boolean" },
                                        clickSelects = new { type = "boolean" }
                                    }
                                }
                            }
                        },

                        geohex_agg = new
                        {
                            anyOf = new object[]
                            {
                            new
                            {
                                type = "object",
                                additionalProperties = false,
                                required = new[] { "field", "only", "precision", "size", "shardSize" },
                                properties = new
                                {
                                    field = new { type = "string" },
                                    only = new { type = "boolean" },
                                    precision = new { type = "integer", minimum = 0, maximum = 15 },
                                    size = new { type = new[] { "integer", "null" }, minimum = 1 },
                                    shardSize = new { type = new[] { "integer", "null" }, minimum = 1 }
                                }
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
                                required = new[] { "top_left", "bottom_right" },
                                properties = new
                                {
                                    top_left = new
                                    {
                                        type = "object",
                                        additionalProperties = false,
                                        required = new[] { "lat", "lon" },
                                        properties = new
                                        {
                                            lat = new { type = "number" },
                                            lon = new { type = "number" }
                                        }
                                    },
                                    bottom_right = new
                                    {
                                        type = "object",
                                        additionalProperties = false,
                                        required = new[] { "lat", "lon" },
                                        properties = new
                                        {
                                            lat = new { type = "number" },
                                            lon = new { type = "number" }
                                        }
                                    }
                                }
                            },
                            new { type = "null" }
                            }
                        },

                        size = new { type = "integer", minimum = 0, maximum = 10000 },

                        // AST root
                        query = astNode
                    }
                }
            }
        };

        return new VllmToolDefinition
        {
            Type = "function",
            Function = new VllmToolFunction
            {
                Name = "build_boolean_query",
                Description = "Build a Boolean API request body (Query + ui_context + AST).",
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
