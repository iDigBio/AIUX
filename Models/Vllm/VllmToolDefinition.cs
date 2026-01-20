using System.Text.Json.Serialization;

namespace PromptToBoolMvc.Models.Vllm;

public sealed class VllmToolDefinition
{
    public string Type { get; set; } = "function";

    public VllmToolFunction Function { get; set; } = new VllmToolFunction();
}

public sealed class VllmToolFunction
{
    public string Name { get; set; } = string.Empty;

    public string Description { get; set; } = string.Empty;

    // IMPORTANT: raw JSON schema object
    public object Parameters { get; set; } = new { };
}

/*
public sealed class VllmJsonSchema
{
    public string Type { get; set; } = "object";

    public Dictionary<string, object> Properties { get; set; } = new Dictionary<string, object>();

    public List<string> Required { get; set; } = new List<string>();
}
*/