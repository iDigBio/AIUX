// Models/OpenSearchSearchResponse.cs
using System.Text.Json.Serialization;

namespace prototype3.Models
{
    public class OpenSearchSearchResponse<TDocument>
    {
        [JsonPropertyName("took")]
        public int Took { get; set; }

        [JsonPropertyName("timed_out")]
        public bool TimedOut { get; set; }

        [JsonPropertyName("_shards")]
        public ShardInfo Shards { get; set; } = new();

        [JsonPropertyName("hits")]
        public HitsContainer<TDocument> Hits { get; set; } = new();
    }

    public class ShardInfo
    {
        [JsonPropertyName("total")]
        public int Total { get; set; }

        [JsonPropertyName("successful")]
        public int Successful { get; set; }

        [JsonPropertyName("skipped")]
        public int Skipped { get; set; }

        [JsonPropertyName("failed")]
        public int Failed { get; set; }
    }

    public class HitsContainer<TDocument>
    {
        [JsonPropertyName("total")]
        public TotalHits Total { get; set; } = new();

        [JsonPropertyName("max_score")]
        public double? MaxScore { get; set; }

        [JsonPropertyName("hits")]
        public List<SearchHit<TDocument>> Hits { get; set; } = new();
    }

    public class TotalHits
    {
        [JsonPropertyName("value")]
        public long Value { get; set; }

        [JsonPropertyName("relation")]
        public string Relation { get; set; } = string.Empty;
    }

    public class SearchHit<TDocument>
    {
        [JsonPropertyName("_index")]
        public string Index { get; set; } = string.Empty;

        [JsonPropertyName("_id")]
        public string Id { get; set; } = string.Empty;

        [JsonPropertyName("_score")]
        public double? Score { get; set; }

        [JsonPropertyName("_source")]
        public TDocument Source { get; set; } = default!;
    }
}
