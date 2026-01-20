namespace PromptToBoolMvc.Models.BoolAst;

public sealed class BooleanSearchRequest
{
    public int Size { get; set; } = 25;

    public AstNode Query { get; set; } = new AndNode();
}
