namespace PromptToBoolMvc.Models.BoolAst;

public sealed class NotNode : AstNode
{
    public AstNode? Child { get; set; }
}
