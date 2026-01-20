using System.Text.Json.Serialization;

namespace PromptToBoolMvc.Models.Vllm;

public sealed class VllmChatResponse
{
    public string Id { get; set; } = string.Empty;

    public List<VllmChoice> Choices { get; set; } = new List<VllmChoice>();
}

public sealed class VllmChoice
{
    public int Index { get; set; }

    public VllmAssistantMessage Message { get; set; } = new VllmAssistantMessage();
}

public sealed class VllmAssistantMessage
{
    public string Role { get; set; } = "assistant";

    public string? Content { get; set; }

    [JsonPropertyName("tool_calls")]
    public List<VllmToolCall>? ToolCalls { get; set; }
}

public sealed class VllmToolCall
{
    public string Id { get; set; } = string.Empty;

    public string Type { get; set; } = "function";

    public VllmFunctionCall Function { get; set; } = new VllmFunctionCall();
}

public sealed class VllmFunctionCall
{
    public string Name { get; set; } = string.Empty;

    /// <summary>
    /// OpenAI-style: tool call args are a JSON string.
    /// </summary>
    public string Arguments { get; set; } = "{}";
}
