// Configuration/OpenSearchSettings.cs
namespace prototype3.Models
{
    public class OpenSearchSettings
    {
        public string BaseUrl { get; set; } = string.Empty;
        public string SearchIndex { get; set; } = string.Empty;
        public string GeoIndex { get; set; } = string.Empty;
    }
}
