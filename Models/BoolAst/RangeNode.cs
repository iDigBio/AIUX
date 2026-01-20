namespace PromptToBoolMvc.Models.BoolAst;

public sealed class RangeNode : AstNode
{
    public string Field { get; set; } = string.Empty;

    public double? Gte { get; set; }

    public double? Lte { get; set; }

    public double? Gt { get; set; }

    public double? Lt { get; set; }
}
