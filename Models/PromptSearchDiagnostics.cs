public sealed class PromptSearchDiagnostics
{
    public string Prompt { get; set; } = string.Empty;
    public int MaxAttempts { get; set; }
    public List<PromptSearchAttemptLog> Attempts { get; set; } = new List<PromptSearchAttemptLog>();
}

public sealed class PromptSearchAttemptLog
{
    public int Attempt { get; set; }

    public string? PriorToolArgsJson { get; set; }
    public string? PriorBoolApiError { get; set; }

    public PromptSearchLlmLog Llm { get; set; } = new PromptSearchLlmLog();

    public PromptSearchLocalValidationLog LocalValidation { get; set; } = new PromptSearchLocalValidationLog();

    public PromptSearchBooleanApiLog BooleanApi { get; set; } = new PromptSearchBooleanApiLog();
}

public sealed class PromptSearchLlmLog
{
    public string? Error { get; set; }

    // The raw vLLM response body (JSON text). Keep as string for fidelity.
    public string RawResponse { get; set; } = string.Empty;

    // Extracted tool arguments JSON (string) and parse status
    public string? ToolArgsJson { get; set; }
    public string? ToolArgsExtractNote { get; set; }

    public bool ToolArgsValidJson { get; set; }
    public string? ToolArgsJsonError { get; set; }
}

public sealed class PromptSearchLocalValidationLog
{
    public string? SizeValidation { get; set; }          // "OK" or message
    public string? EnvelopeDeserialize { get; set; }     // "OK" or message
}

public sealed class PromptSearchBooleanApiLog
{
    public bool Called { get; set; }

    public bool Accepted { get; set; }

    // Raw Boolean API response body (JSON text or error text)
    public string? RawResponse { get; set; }

    // If your _boolApi returns a separate "boolErr", capture it too
    public string? Error { get; set; }
}
