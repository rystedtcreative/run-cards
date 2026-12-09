# Adapters (adding another CLI)

[← Back to the README](../README.md)

The adapters export the same interface (`src/adapters/grok.js`, `src/adapters/claude.js`, `src/adapters/agy.js`):

```js
{
  id, displayName, implemented, binName, binEnv,
  findBinary({ env, selfPaths }) → '/abs/path/to/real/binary',
  parseArgs(args, { env })       → { model, effort, prompt, headless, outputFormat, subcommand },
  extractTokens(stdout, stderr)  → { input, output, total } | null,
  summaryText(stdout, stderr, { failed }) → string,
  detectOutcome(stdout, stderr)  → { status: 'cancelled'|'blocked'|null, reason, stopReason, edits, permissionDenials },
  workDir?(args)                 → dir the CLI works in, or null (Grok: --cwd); used for repo / branch / commit,
  // optional (used by agy):
  prepareArgs?(args, { env })    → { args, injected, unwrapStdout, readOnly }  argv actually handed to the CLI; may throw UsageError (exit 2),
  unwrapStdout?(stdout)          → what to print when prepareArgs asked the CLI for json only for the cards,
  afterRun?({ bin, env, model }) → short quota line for the close card (never throws, failures ignored),
  // detectOutcome may also return failExitCode (an exit-0 run becomes FAILED and the wrapper exits with that code) and showReason,
}
```

`detectOutcome` shares `src/outcome.js` (see [Cancelled and blocked runs](outcomes.md)). `extractTokens` / `summaryText` share `src/usage.js`, which understands Grok's `json` / `streaming-json` shapes and Claude's `json` / `stream-json` `result` line. To add another CLI, write an adapter with this shape, register it in `src/adapters/index.js`, add a theme in `src/cards/themes.js` and a logo in `assets/logos/`.
