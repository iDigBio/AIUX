// Models/GeoHexSearchRequest.cs
namespace prototype3.Models
{
    public class GeoHexSearchRequest
    {
        // Index to search (required)
        public string Index { get; set; } = string.Empty;

        // query_string query text (optional, defaults to "*")
        public string? Query { get; set; }

        // Geo field used for H3 aggregation and optional bbox
        public string GeoField { get; set; } = "geopoint";

        // H3 / geohex precision (0–15, default 2)
        public int? Precision { get; set; }

        // Optional bounding box: two lat/lon pairs
        public double? Lat1 { get; set; }
        public double? Lon1 { get; set; }
        public double? Lat2 { get; set; }
        public double? Lon2 { get; set; }
    }
}
