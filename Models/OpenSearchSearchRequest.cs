// Models/OpenSearchSearchRequest.cs
namespace prototype3.Models
{
    public class OpenSearchSearchRequest
    {
        // Index to search (e.g. "logs-2025.12.03")
        //public string Index { get; set; } = string.Empty;

        // User's search query string
        public string Query { get; set; } = string.Empty;

        // Pagination
        //public int From { get; set; } = 0;
        //public int Size { get; set; } = 10;
    }
}
