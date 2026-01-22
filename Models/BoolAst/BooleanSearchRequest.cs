namespace PromptToBoolMvc.Models.BoolAst;


public sealed class GeoHexGridRequest
{
    public string Field { get; set; } = "geopoint";
    public int Precision { get; set; } = 2;      // 0..15
    public string AggName { get; set; } = "geohex";
}


public sealed class BooleanSearchRequest
{
    public int Size { get; set; } = 25;
    public AstNode Query { get; set; } = new AndNode();

    public GeoHexGridRequest? Geohex { get; set; }    // NEW
}
