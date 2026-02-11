namespace PromptToBoolMvc.Models.BoolAst;


public sealed class GeoHexGridRequest
{
    public string Field { get; set; } = "geopoint";
    public int Precision { get; set; } = 2;
    public string AggName { get; set; } = "geohex";

    // Optional controls
    public int? Size { get; set; }
    public int? ShardSize { get; set; }

    // Whether to request aggregations only (Boolean API: geohexOnly=true)
    public bool Only { get; set; } = false;
}


public sealed class BooleanSearchRequest
{
    public int Size { get; set; } = 250;
    public AstNode Query { get; set; } = new AndNode();

    public GeoHexGridRequest? Geohex { get; set; }    // NEW
}
