using System.Text.Json.Serialization;

namespace prototype3.Models
{
    public sealed class GeoPoint
    {
        [JsonPropertyName("lat")]
        public double Lat { get; set; }

        [JsonPropertyName("lon")]
        public double Lon { get; set; }
    }

    public sealed class GeoHexSearchRequest
    {
        [JsonPropertyName("query")]
        public string? Query { get; set; }

        [JsonPropertyName("geoField")]
        public string GeoField { get; set; } = "geopoint";

        [JsonPropertyName("precision")]
        public int? Precision { get; set; }

        // IMPORTANT: keep these two corners as-is (do NOT min/max lon)
        [JsonPropertyName("top_left")]
        public GeoPoint? TopLeft { get; set; }

        [JsonPropertyName("bottom_right")]
        public GeoPoint? BottomRight { get; set; }
    }
}
