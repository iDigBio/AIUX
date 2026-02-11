using System.Text.Json.Serialization;
using PromptToBoolMvc.Models.BoolAst;

namespace PromptToBoolMvc.Models.BooleanApi;

public sealed class PromptBooleanEnvelope
{
    // NOTE: PascalCase property name will serialize to "query" under camelCase,
    // but you explicitly want "Query" (capital Q). Use JsonPropertyName.
    [JsonPropertyName("query")]
    public BooleanApiQueryBody query { get; set; } = new BooleanApiQueryBody();
}

public sealed class BooleanApiQueryBody
{
    [JsonPropertyName("geohex_agg")]
    public GeoHexAggRequest? GeohexAgg { get; set; }

    [JsonPropertyName("bounding_box")]
    public BoundingBoxRequest? BoundingBox { get; set; }

    [JsonPropertyName("size")]
    public int Size { get; set; } = 250;

    // This is your boolean AST
    [JsonPropertyName("query")]
    public AstNode query { get; set; } = new AndNode();
}

public sealed class GeoHexAggRequest
{
    [JsonPropertyName("field")]
    public string Field { get; set; } = "geopoint";

    [JsonPropertyName("only")]
    public bool Only { get; set; } = false;

    [JsonPropertyName("precision")]
    public int Precision { get; set; } = 2;

    [JsonPropertyName("shardSize")]
    public int? ShardSize { get; set; }

    [JsonPropertyName("size")]
    public int? Size { get; set; }
}

public sealed class BoundingBoxRequest
{
    [JsonPropertyName("top_left")]
    public LatLon TopLeft { get; set; } = new LatLon();

    [JsonPropertyName("bottom_right")]
    public LatLon BottomRight { get; set; } = new LatLon();
}

public sealed class LatLon
{
    [JsonPropertyName("lat")]
    public double Lat { get; set; }

    [JsonPropertyName("lon")]
    public double Lon { get; set; }
}
