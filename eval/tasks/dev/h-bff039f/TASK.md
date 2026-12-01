Bash output compression in the PostToolUse hook (`postToolUse` in src/cli/hooks.ts) loses data on very large outputs. When Bash output reaches Claude Code's read-back cap, the hook only receives the head of the output, while Claude Code itself saves the full output to a file and points the model at it. The hook then replaces that with a compressed summary of the head, and the tail is lost.

Expected behaviour: when the combined output length is at or above the cap, the hook must leave the output untouched (return no stdout). For example, 30,000 characters of output with default settings must not be replaced. Output below the cap and above `compressThresholdChars` is still compressed as before.

The cap comes from the `BASH_MAX_OUTPUT_LENGTH` environment variable. Please add and export from src/cli/hooks.ts:

`bashOutputCap(env: NodeJS.ProcessEnv = process.env): number`

It returns the value of `env.BASH_MAX_OUTPUT_LENGTH` when it is a positive integer, clamped to at most 150,000, and 30,000 when the variable is unset or not a positive integer. For example, `{}` gives 30000, `'80000'` gives 80000, `'999999'` gives 150000 and `'abc'` gives 30000.
