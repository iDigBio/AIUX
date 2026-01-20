namespace PromptToBoolMvc.Models.BoolAst;

public sealed class OrNode : AstNode
{
    public List<AstNode> Children { get; set; } = new List<AstNode>();
}
