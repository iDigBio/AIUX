namespace PromptToBoolMvc.Models.Vllm;

public sealed class VllmChatMessage
{
    public string Role { get; set; } = "user";

    public string Content { get; set; } = string.Empty;
}
