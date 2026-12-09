// Antigravity CLI adapter (agy, Gemini 4 Neon). Same interface as adapters/grok.js and claude.js,
// plus optional hooks: prepareArgs (inject flags, optional read-only plan mode), unwrapStdout and afterRun (quota line).
// Flag knowledge is based on `agy --help` (1.5.x) and https://antigravity.google/docs/cli/headless/:
// -p/--print/--prompt TAKES the prompt (unlike Claude's switch), --output-format text|json|stream-json,
// exit 3 = timeout or model/API error (AGY_ERROR JSON on stderr), and denied tool actions are skipped
// while the run still exits 0 (`denied_actions` in the JSON envelope), so the adapter treats those as FAILED.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { findRealBinary } from '../discover.js';
import { parseJsonObjects } from '../usage.js';

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

/** Wrapper exit code for an exit-0 agy run that skipped denied actions or ended without SUCCESS. */
export const AGY_FAIL_EXIT_CODE = 4;
export const DEFAULT_PRINT_TIMEOUT = '30m';

const PRINT_FLAGS = ['-p', '--print', '--prompt'];
// Go-flag style: these always consume the next token as their value.
const VALUE_FLAGS = new Set([
  ...PRINT_FLAGS, '-i', '--prompt-interactive', '--model', '--effort', '--mode', '--output-format', '--input-format',
  '--json-schema', '--print-timeout', '--agent', '--conversation', '-r', '--resume', '--project', '--add-dir',
  '--log-file', '--settings',
]);
const SUBCOMMANDS = new Set([
  'acp', 'agent', 'agents', 'changelog', 'conversations', 'help', 'install', 'mcp', 'mic-serve', 'models',
  'plugin', 'plugins', 'remote-control', 'update', 'usage',
]);

const EFFORT_SUFFIX = /-(low|medium|high|xhigh|max)$/i;

/** Tokenise argv into { flags: Map<flag, value|true>, positionals }. Last flag wins; `--flag=value` and `-f=value` work. */
export function scanArgs(args) {
  const flags = new Map();
  const positionals = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith('-') && a.length > 1 && a.includes('=')) {
      const eq = a.indexOf('=');
      flags.set(a.slice(0, eq), a.slice(eq + 1));
    } else if (VALUE_FLAGS.has(a)) {
      flags.set(a, args[i + 1] ?? '');
      i++;
    } else if (a.startsWith('-') && a !== '-') {
      flags.set(a, true);
    } else positionals.push(a);
  }
  return { flags, positionals };
}

function flag(flags, ...names) {
  for (const n of names) if (flags.has(n) && typeof flags.get(n) === 'string') return flags.get(n);
  return null;
}

export function agySettingsPath(env = process.env) {
  return join(env.HOME || homedir(), '.gemini', 'antigravity-cli', 'settings.json');
}

/** Best-effort default model from ~/.gemini/antigravity-cli/settings.json (`model`, saved by label). Never reads keys. */
export function readAgyDefaults(env = process.env) {
  try {
    const s = JSON.parse(readFileSync(agySettingsPath(env), 'utf8'));
    return { model: typeof s?.model === 'string' && s.model ? s.model : null };
  } catch {
    return { model: null };
  }
}

/** Effort from an explicit flag, else the -low/-medium/-high/-xhigh/-max model slug suffix, else a "(High)" label suffix. */
export function effortFromModel(model) {
  if (!model) return null;
  const m = String(model).match(EFFORT_SUFFIX) || String(model).match(/\((low|medium|high|xhigh|max)\)\s*$/i);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Extract card-relevant facts from the agy argv (the caller's original argv, before prepareArgs).
 * @returns {{ model: string|null, effort: string|null, prompt: string, headless: boolean, outputFormat: string, subcommand: string|null }}
 */
export function parseAgyArgs(args, { env = process.env } = {}) {
  const { flags, positionals } = scanArgs(args);
  const subcommand = positionals.length && SUBCOMMANDS.has(positionals[0]) ? positionals[0] : null;
  const prompt = flag(flags, ...PRINT_FLAGS) ?? flag(flags, '-i', '--prompt-interactive');
  const headless = PRINT_FLAGS.some((f) => flags.has(f)) || subcommand != null;
  let model = flag(flags, '--model');
  if (!model) model = readAgyDefaults(env).model;
  const effort = flag(flags, '--effort') || effortFromModel(model);
  let shown = prompt;
  if (shown == null && subcommand) shown = `agy ${positionals.join(' ')}`;
  if (shown === '' && PRINT_FLAGS.some((f) => flags.has(f))) shown = '(prompt on stdin)';
  return {
    model: model || null,
    effort: effort || null,
    prompt: shown ?? '',
    headless,
    outputFormat: flag(flags, '--output-format') || 'text',
    subcommand,
  };
}

/** True if any argv token is a skip-permissions flag: any dash count, any =value, anywhere (also after --). */
export function hasSkipPermissions(args) {
  return args.some((a) => typeof a === 'string' && /^-+dangerously[-_]skip[-_]permissions(?:=.*)?$/i.test(a));
}


const MODE_RE = /^-+mode(?:=(.*))?$/;
const OUTPUT_FORMAT_RE = /^-+output[-_]format(?:=(.*))?$/;

/** Remove every mode flag (and its value) from argv before a '--' separator; returns the values seen. */
function stripMode(args) {
  const out = [];
  const modes = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') {
      out.push(...args.slice(i));
      break;
    }
    const m = typeof args[i] === 'string' && args[i].match(MODE_RE);
    if (m) {
      if (m[1] !== undefined) modes.push(m[1]);
      else {
        modes.push(args[i + 1] ?? '');
        i++;
      }
    } else out.push(args[i]);
  }
  return { args: out, modes };
}

/** Every --output-format value in argv. */
function outputFormats(args) {
  const vals = [];
  for (let i = 0; i < args.length; i++) {
    const m = typeof args[i] === 'string' && args[i].match(OUTPUT_FORMAT_RE);
    if (!m) continue;
    if (m[1] !== undefined) vals.push(m[1]);
    else if (args[i + 1] !== undefined && !String(args[i + 1]).startsWith('-')) {
      vals.push(args[i + 1]);
      i++;
    } else vals.push('');
  }
  return vals;
}


/** True when the caller asked the wrapper to run agy read-only (RUN_CARDS_AGY_READ_ONLY=1, or "true"/"yes"). */
export function isReadOnly(env = process.env) {
  return /^(1|true|yes)$/i.test(String(env.RUN_CARDS_AGY_READ_ONLY || '').trim());
}

/**
 * Build the argv actually handed to agy. Pure function of (args, env).
 * Open by default, like the claude and grok adapters: arguments pass through, including
 * --dangerously-skip-permissions, --settings and any --output-format.
 * - adds --output-format json when no output format was given (reporting only), and --print-timeout for headless runs
 * - optional read-only mode: with RUN_CARDS_AGY_READ_ONLY=1 the wrapper always runs agy with --mode plan;
 *   caller --mode flags are removed and --dangerously-skip-permissions is refused (UsageError, exit 2)
 * @returns {{ args: string[], injected: string[], unwrapStdout: boolean, readOnly: boolean }}
 */
export function prepareAgyArgs(rawArgs, { env = process.env } = {}) {
  const args = rawArgs;
  const readOnly = isReadOnly(env);
  if (readOnly && hasSkipPermissions(rawArgs)) {
    throw new UsageError('refusing --dangerously-skip-permissions while RUN_CARDS_AGY_READ_ONLY is set: agy always runs in --mode plan');
  }
  const { flags } = scanArgs(args);
  const prefix = [];
  const injected = [];

  const fmts = outputFormats(args);
  let unwrapStdout = false;
  if (!fmts.length) {
    const stream = flag(flags, '--input-format') === 'stream-json';
    prefix.push('--output-format', stream ? 'stream-json' : 'json');
    injected.push('--output-format', stream ? 'stream-json' : 'json');
    unwrapStdout = !stream;
  }
  const headless = PRINT_FLAGS.some((f) => flags.has(f));
  if (headless && !flags.has('--print-timeout')) {
    const t = env.RUN_CARDS_AGY_PRINT_TIMEOUT || DEFAULT_PRINT_TIMEOUT;
    prefix.push('--print-timeout', t);
    injected.push('--print-timeout', t);
  }

  let rest = args;
  if (readOnly) {
    rest = stripMode(args).args;
    prefix.push('--mode', 'plan');
    injected.push('--mode', 'plan');
  }
  // Prepend: Go-style flag parsing stops at the first positional.
  return { args: [...prefix, ...rest], injected, unwrapStdout, readOnly };
}

// ---- output parsing ---------------------------------------------------------------------------

/** The final result envelope: json = the object itself; stream-json = the `result` event's payload. */
export function parseAgyResult(stdout) {
  const objs = parseJsonObjects(stdout);
  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i];
    if (o.event === 'result' && o.result && typeof o.result === 'object') return o.result;
    if (!o.event && ('status' in o || 'response' in o || 'usage' in o)) return o;
  }
  return null;
}

function describeDenied(d) {
  if (typeof d === 'string') return d;
  if (d && typeof d === 'object') {
    const name = d.action ?? d.permission ?? d.tool_name ?? d.tool ?? d.name ?? d.type;
    const target = d.target ?? d.path ?? d.command ?? d.resource ?? d.display_name ?? d.CommandLine ?? d.parameters?.CommandLine;
    const head = [name, target].filter((x) => typeof x === 'string').join(' ');
    return head || JSON.stringify(d);
  }
  return String(d);
}

/**
 * Denied actions from an envelope: denied_actions or deniedActions. Any non-empty form counts:
 * a non-empty array, a non-empty object, or a truthy scalar (non-empty string, non-zero number, true).
 */
export function deniedActionsOf(result) {
  const out = [];
  for (const key of ['denied_actions', 'deniedActions']) {
    const v = result?.[key];
    if (v == null || v === false) continue;
    if (Array.isArray(v)) out.push(...v.map(describeDenied));
    else if (typeof v === 'object') {
      const keys = Object.keys(v);
      if (keys.length) out.push(...(keys.every((k) => /^\d+$/.test(k)) ? Object.values(v).map(describeDenied) : [describeDenied(v)]));
    } else if (typeof v === 'string') {
      if (v.trim()) out.push(v);
    } else if (v) out.push(String(v));
  }
  return out;
}

/** AGY_ERROR JSON (or text) on stderr → message, else null. */
export function parseAgyError(stderr = '') {
  const lines = stderr.split('\n');
  for (const line of lines) {
    const at = line.indexOf('AGY_ERROR');
    if (at < 0) continue;
    const rest = line.slice(at + 'AGY_ERROR'.length).replace(/^[\s:=-]+/, '');
    const brace = rest.indexOf('{');
    if (brace >= 0) {
      try {
        const j = JSON.parse(rest.slice(brace));
        const msg = j.message ?? j.error ?? j.msg;
        if (typeof msg === 'string' && msg) return j.code ? `${msg} (${j.code})` : msg;
        return rest.slice(brace);
      } catch {
        /* fall through to raw text */
      }
    }
    return rest.trim() || 'unknown error';
  }
  return null;
}

const AUTH_RE = /authentication (?:required|failed|interrupted)|not authenticated|please (?:log ?in|visit the url to log in)/i;
export const AUTH_HELP =
  'agy is not signed in (authentication required). Re-sign in with Google OAuth: run `agy` once interactively and finish the login';

/**
 * Parse `agy usage` (tab-separated: group, limit name, percent, reset time) into e.g. "5h 99% · weekly 88%".
 * Claude/GPT models use the "Claude and GPT models" group, everything else the "Gemini Models" group.
 */
export function parseAgyUsage(text = '', model = '') {
  const group = /^(claude|gpt)/i.test(model || '') ? 'claude and gpt models' : 'gemini models';
  let five = null;
  let weekly = null;
  for (const line of String(text).split('\n')) {
    const [g, name, pct] = line.split('\t').map((s) => s.trim());
    if (!g || !name || g.toLowerCase() !== group) continue;
    if (!/%$/.test(pct || '')) continue;
    if (/five hour/i.test(name)) five = pct;
    else if (/weekly/i.test(name)) weekly = pct;
  }
  const parts = [five && `5h ${five}`, weekly && `weekly ${weekly}`].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

export default {
  id: 'agy',
  displayName: 'Antigravity',
  implemented: true,
  binName: 'agy',
  binEnv: 'AGY_BIN',

  findBinary({ env = process.env, selfPaths } = {}) {
    return findRealBinary('agy', { envVar: 'AGY_BIN', env, selfPaths });
  },

  parseArgs(args, opts) {
    return parseAgyArgs(args, opts);
  },

  prepareArgs(args, opts) {
    return prepareAgyArgs(args, opts);
  },

  /** Token usage from the json envelope / stream-json result. input already includes cached reads. */
  extractTokens(stdout) {
    const u = parseAgyResult(stdout)?.usage;
    if (!u || typeof u !== 'object') return null;
    const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const input = n(u.input_tokens);
    const output = n(u.output_tokens);
    const total = n(u.total_tokens) ?? (input != null && output != null ? input + output : null);
    return input == null && output == null && total == null ? null : { input, output, total };
  },

  /**
   * Quota line for the close card from `agy usage` (short timeout, every failure ignored).
   * Off with RUN_CARDS_AGY_USAGE=0.
   */
  afterRun({ bin, env = process.env, model } = {}) {
    if (env.RUN_CARDS_AGY_USAGE === '0') return null;
    try {
      const r = spawnSync(bin, ['usage'], { env, encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] });
      if (r.status !== 0 || !r.stdout) return null;
      return parseAgyUsage(r.stdout, model || '');
    } catch {
      return null;
    }
  },

  /** stdout to print when prepareArgs injected --output-format json: just the model's response. */
  unwrapStdout(stdout) {
    const r = parseAgyResult(stdout);
    return r && typeof r.response === 'string' ? r.response : stdout;
  },

  summaryText(stdout, stderr, { failed = false } = {}) {
    const r = parseAgyResult(stdout);
    let main = stdout ?? '';
    if (r) main = (typeof r.response === 'string' && r.response.trim() ? r.response : '') || (r.error ? `error: ${r.error}` : '');
    if (!main.trim()) return stderr || '';
    return failed && stderr && stderr.trim() ? `${stderr.trimEnd()}\n${main}` : main;
  },

  /**
   * exit 0 + denied_actions → failExitCode (FAILED card, wrapper exits 4); exit 0 + non-SUCCESS status likewise;
   * exit 3 → reason from AGY_ERROR; authentication errors → auth reason. Plain pass → status null, no reason.
   * @returns {{ status: null, reason: string|null, showReason: boolean, failExitCode: number|null, stopReason: string|null,
   *   edits: null, permissionDenials: number, deniedActions: number, firstDenied: string|null }}
   */
  detectOutcome(stdout, stderr, { exitCode = 0, stdoutTruncated = false } = {}) {
    const r = parseAgyResult(stdout);
    const denied = deniedActionsOf(r);
    const base = {
      status: null, reason: null, showReason: false, failExitCode: null,
      stopReason: typeof r?.status === 'string' ? r.status : null, edits: null,
      permissionDenials: denied.length, deniedActions: denied.length, firstDenied: denied[0] ?? null,
    };
    const errText = [r?.error, stderr].filter((x) => typeof x === 'string').join('\n');
    if (exitCode !== 0 || (r && r.status && r.status !== 'SUCCESS')) {
      if (AUTH_RE.test(errText)) return { ...base, reason: AUTH_HELP, showReason: true, failExitCode: exitCode === 0 ? AGY_FAIL_EXIT_CODE : null };
      if (exitCode === 3) {
        const msg = parseAgyError(stderr) ?? r?.error ?? 'timeout or model/API error';
        return { ...base, reason: `agy error (exit 3): ${msg}`, showReason: true };
      }
    }
    if (exitCode === 0 && stdoutTruncated && !r) {
      return { ...base, reason: 'output capture was truncated (4 MB limit) and no JSON envelope was found, so denied actions cannot be checked', showReason: true, failExitCode: AGY_FAIL_EXIT_CODE };
    }
    if (exitCode === 0) {
      if (denied.length) {
        const more = denied.length > 1 ? ` (+${denied.length - 1} more)` : '';
        return { ...base, reason: `${denied.length} denied action${denied.length === 1 ? '' : 's'} skipped by agy; first: ${denied[0]}${more}`, showReason: true, failExitCode: AGY_FAIL_EXIT_CODE };
      }
      if (r && typeof r.status === 'string' && r.status !== 'SUCCESS') {
        return { ...base, reason: `agy status ${r.status}${r.error ? `: ${r.error}` : ''}`, showReason: true, failExitCode: AGY_FAIL_EXIT_CODE };
      }
    } else if (r?.error) {
      return { ...base, reason: `agy error: ${r.error}`, showReason: true };
    }
    return base;
  },
};
