using System.Text.Json.Serialization;

namespace PromptToBoolMvc.Models.Vllm;

public sealed class VllmChatRequest
{
    public string Model { get; set; } = string.Empty;

    public List<VllmChatMessage> Messages { get; set; } = new List<VllmChatMessage>();

    [JsonPropertyName("max_tokens")]
    public int MaxTokens { get; set; } = 600;

    public double Temperature { get; set; } = 0.1;

    public List<VllmToolDefinition> Tools { get; set; } = new List<VllmToolDefinition>();

    [JsonPropertyName("tool_choice")]
    public object? ToolChoice { get; set; }
}
