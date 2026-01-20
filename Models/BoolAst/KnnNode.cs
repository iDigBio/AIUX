namespace PromptToBoolMvc.Models.BoolAst;

public sealed class KnnNode : AstNode
{
    public int K { get; set; } = 200;

    public int NumCandidates { get; set; } = 1000;

    public float[] Vector { get; set; } = Array.Empty<float>();
}
