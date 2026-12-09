# Antigravity CLI (agy)

[← Back to the README](../README.md)

`run-cards agy …` wraps Google's Antigravity CLI (Gemini 4 Neon: `--model gemini-4-neon-low|medium|high|xhigh`; `agy models` lists what your account can use). Install agy from [antigravity.google](https://antigravity.google/product/antigravity-cli/); run-cards needs agy 1.5.12 or newer. Real binary: `$AGY_BIN`, else the first `agy` on PATH that isn't this wrapper.

```bash
run-cards agy -p "fix the failing test in tests/api" --model gemini-4-neon-high
run-cards agy -p "Reply with the single word OK" --model gemini-4-neon-high   # prints OK; the card shows tokens + quota
git diff | run-cards agy -p "review this diff"                                # prompt + stdin context
```

![Antigravity open card](screenshots/agy-open.png)
![Antigravity close card (PASSED)](screenshots/agy-close-pass.png)

**Auth is Google sign-in only.** Sign in once by running `agy` interactively; the cached login lives under `~/.gemini/antigravity-cli/`. run-cards never reads, copies or logs it, and there is no API-key path. If the login is gone, runs fail with *authentication required* and the card says **agy is not signed in … Re-sign in with Google OAuth**. Without a login, headless agy waits about 60 s and exits non-zero.

## What differs from the other adapters

- **`-p` takes the prompt** (`agy -p "fix it"`), unlike Claude's switch. Stdin is passed through.
- **Model and effort on the cards** come from `--model` (effort from `--effort` or the `-low|-medium|-high|-xhigh` suffix), else the `model` in `~/.gemini/antigravity-cli/settings.json`, else "default".
- **Flags the wrapper adds** when you didn't give them: `--output-format json` so tokens show on the closing card, and (headless only) `--print-timeout 30m` (override with the flag or `RUN_CARDS_AGY_PRINT_TIMEOUT`). When run-cards added the json itself, it prints just the model's response on stdout, so `run-cards agy -p …` behaves like plain `agy -p …`. An `--output-format` you pass (text, json, stream-json) is left unchanged; with a non-JSON format the card can't read tokens or denied actions.
- **Outcome.** Exit 0 with an empty or absent `denied_actions` is **PASSED**. Exit 0 with a non-empty `denied_actions` (a tool needed a permission headless mode can't prompt for, so agy skipped it) is **FAILED**: the card shows the count and the first denied action, and the wrapper exits **4**. Exit 0 with a status other than `SUCCESS` is **FAILED** (exit 4) too. If the 4 MB output capture was truncated and no JSON envelope was found, the run is **FAILED** (exit 4), because denied actions can't be checked. Exit 3 (timeout or model/API error) keeps its code, and the card shows the `AGY_ERROR` message from stderr.
- **Quota line.** After the run, `agy usage` is called (8 s timeout, every failure ignored) and the closing card shows e.g. `Quota left: 5h 99% · weekly 88%`. `RUN_CARDS_AGY_USAGE=0` turns it off.
- **Capture.** The wrapper keeps the first and last 4 MB of output, so a JSON envelope printed before a large body is still found.

## Permissions: open by default, optional read-only mode

By default the wrapper passes your arguments through unchanged, including `--dangerously-skip-permissions` (any dash form, with or without `=value`), `--settings` and `--mode`. Subcommands such as `agy models` are not special-cased.

**Read-only mode** is opt-in. Set `RUN_CARDS_AGY_READ_ONLY=1` (or `true` / `yes`) and the wrapper always starts agy with `--mode plan`: it removes every `--mode` flag you passed and adds `--mode plan`, and it refuses `--dangerously-skip-permissions` (exit 2, agy is not started, also when `CLI_RUN_CARDS_DISABLED=1`).

A permission the model runs into but headless mode can't answer shows up in `denied_actions`; those runs end as FAILED.

## Environment variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `AGY_BIN` | discovered | Path to the real `agy` |
| `RUN_CARDS_AGY_PRINT_TIMEOUT` | `30m` | `--print-timeout` added to headless runs that don't set one |
| `RUN_CARDS_AGY_USAGE` | on | `0` skips the `agy usage` call for the closing card's quota line |
| `RUN_CARDS_AGY_READ_ONLY` | unset | `1` = always `--mode plan`, refuse `--dangerously-skip-permissions` |

## Logo

The Antigravity card uses Google's official icon. It's a trademark of Google LLC, used only to show which tool ran, and it doesn't imply endorsement. See [`assets/logos/README.md`](../assets/logos/README.md) and [`assets/logos/NOTICE`](../assets/logos/NOTICE).
