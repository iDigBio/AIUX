using System.Text.Json.Serialization;

namespace PromptToBoolMvc.Models.BoolAst;

[JsonPolymorphic(TypeDiscriminatorPropertyName = "type")]
[JsonDerivedType(typeof(AndNode), "and")]
[JsonDerivedType(typeof(OrNode), "or")]
[JsonDerivedType(typeof(NotNode), "not")]
[JsonDerivedType(typeof(TermNode), "term")]
[JsonDerivedType(typeof(RangeNode), "range")]
[JsonDerivedType(typeof(KnnNode), "knn")]
public abstract class AstNode
{
    // The discriminator is "type" in JSON, handled by JsonPolymorphic.
}
