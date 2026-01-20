namespace PromptToBoolMvc.Models.BoolAst;

public sealed class AndNode : AstNode
{
    public List<AstNode> Children { get; set; } = new List<AstNode>();
}
