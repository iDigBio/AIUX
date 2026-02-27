namespace PromptToBoolMvc.Models;

public sealed class PromptSearchRequest
{
    public string Prompt { get; set; } = string.Empty;

    public int Size { get; set; } = 100;

    /// <summary>
    /// Optional: allow user to bias toward higher-quality structured output.
    /// </summary>
    public bool Strict { get; set; } = true;
}
