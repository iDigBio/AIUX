namespace PromptToBoolMvc.Models.BoolAst;

public sealed class TermNode : AstNode
{
    public string Field { get; set; } = string.Empty;

    public string Value { get; set; } = string.Empty;
}
