using System.Text.Json.Serialization;

namespace prototype3.Models.OpenSearchDsl
{
    public sealed class OpenSearchGeoHexSearchRequest
    {
        [JsonPropertyName("size")]
        public int Size { get; set; }

        [JsonPropertyName("query")]
        public QueryContainer Query { get; set; } = new QueryContainer();

        [JsonPropertyName("aggs")]
        public Dictionary<string, AggregationContainer> Aggs { get; set; } = new();
    }

    public sealed class QueryContainer
    {
        [JsonPropertyName("bool")]
        public BoolQuery Bool { get; set; } = new BoolQuery();
    }

    public sealed class BoolQuery
    {
        [JsonPropertyName("must")]
        public List<object> Must { get; set; } = new();

        [JsonPropertyName("filter")]
        public List<object>? Filter { get; set; }
    }

    public sealed class QueryStringClause
    {
        [JsonPropertyName("query_string")]
        public QueryStringQuery QueryString { get; set; } = new QueryStringQuery();
    }

    public sealed class QueryStringQuery
    {
        [JsonPropertyName("query")]
        public string Query { get; set; } = "*";

        [JsonPropertyName("default_operator")]
        public string DefaultOperator { get; set; } = "and";
    }

    public sealed class GeoBoundingBoxClause
    {
        // Dynamic field name key: { "geo_bounding_box": { "<field>": { top_left..., bottom_right... } } }
        [JsonPropertyName("geo_bounding_box")]
        public Dictionary<string, GeoBoundingBoxCoords> GeoBoundingBox { get; set; } = new();
    }

    public sealed class GeoBoundingBoxCoords
    {
        [JsonPropertyName("top_left")]
        public GeoPoint TopLeft { get; set; } = new GeoPoint();

        [JsonPropertyName("bottom_right")]
        public GeoPoint BottomRight { get; set; } = new GeoPoint();
    }

    public sealed class AggregationContainer
    {
        [JsonPropertyName("geohex_grid")]
        public GeoHexGridAggregation GeoHexGrid { get; set; } = new GeoHexGridAggregation();
    }

    public sealed class GeoHexGridAggregation
    {
        [JsonPropertyName("field")]
        public string Field { get; set; } = "geopoint";

        [JsonPropertyName("precision")]
        public int Precision { get; set; } = 2;
    }
}
