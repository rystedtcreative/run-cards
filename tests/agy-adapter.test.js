import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import agy, {
  deniedActionsOf,
  AGY_FAIL_EXIT_CODE, UsageError, effortFromModel, parseAgyArgs, parseAgyError, parseAgyResult, parseAgyUsage, prepareAgyArgs, scanArgs,
} from '../src/adapters/agy.js';
import { THEMES } from '../src/cards/themes.js';
import { renderCloseCard, renderOpenCard } from '../src/cards/render.js';
import { buildCloseCardFields, buildOpenCardFields } from '../src/cards/contract.js';
import { tmp, runCards, decodePng, WRAPPER, ROOT } from './helpers.js';
import { hex } from '../src/cards/canvas.js';

const FAKE_AGY = join(ROOT, 'tests', 'fixtures', 'fake-agy');
const ENV = { HOME: '/nonexistent-home', PATH: '' };
const parse = (args, env = ENV) => parseAgyArgs(args, { env });
const prep = (args, env = {}) => prepareAgyArgs(args, { env: { ...ENV, ...env } });
const run = (args, env = {}, opts) => runCards(['agy', ...args], { AGY_BIN: FAKE_AGY, ...env }, opts);


test('-p takes the prompt; model, effort from suffix or --effort, headless', () => {
  const r = parse(['-p', 'fix it', '--model', 'gemini-4-neon-high']);
  assert.deepEqual(r, { model: 'gemini-4-neon-high', effort: 'high', prompt: 'fix it', headless: true, outputFormat: 'text', subcommand: null });
  assert.equal(parse(['--print', 'a', '--model', 'gemini-4-neon-xhigh']).effort, 'xhigh');
  assert.equal(parse(['--prompt=hello', '--model=gemini-4-neon-low']).prompt, 'hello');
  assert.equal(parse(['-p', 'x', '--model', 'gemini-4-neon-low', '--effort', 'max']).effort, 'max', '--effort wins over the suffix');
  assert.equal(parse(['-p', 'x', '--model', 'gemini-4-carbon']).effort, null);
  assert.equal(parse(['-p', 'x', '--output-format', 'stream-json']).outputFormat, 'stream-json');
  assert.equal(parse(['-p', '--model', 'm']).prompt, '--model', 'Go-style: -p always takes the next token');
  assert.equal(effortFromModel('Gemini 4 Neon (High)'), 'high');
});

test('model default comes from ~/.gemini/antigravity-cli/settings.json, else "default" (null)', () => {
  const home = tmp('home-');
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  writeFileSync(join(home, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ model: 'gemini-4-neon-medium' }));
  const r = parse(['-p', 'x'], { HOME: home, PATH: '' });
  assert.equal(r.model, 'gemini-4-neon-medium');
  assert.equal(r.effort, 'medium');
  assert.equal(parse(['-p', 'x']).model, null);
  assert.equal(parse(['-p', 'x', '--model', 'm1'], { HOME: home, PATH: '' }).model, 'm1');
});

test('subcommands are not prompts', () => {
  const r = parse(['models']);
  assert.equal(r.subcommand, 'models');
  assert.equal(r.prompt, 'agy models');
  assert.equal(r.headless, true);
  assert.equal(scanArgs(['--add-dir', '../a', '-p', 'go']).flags.get('--add-dir'), '../a');
});

test('open mode by default: args pass through', () => {
  const p = prep(['-p', 'fix it', '--model', 'gemini-4-neon-high']);
  assert.deepEqual(p.args, ['--output-format', 'json', '--print-timeout', '30m', '-p', 'fix it', '--model', 'gemini-4-neon-high']);
  assert.equal(p.unwrapStdout, true);
  assert.equal(prep(['-p', 'x'], { RUN_CARDS_AGY_PRINT_TIMEOUT: '5m' }).args[3], '5m');
  assert.deepEqual(prep(['models']).args, ['--output-format', 'json', 'models'], 'subcommands are not special-cased');
  assert.deepEqual(prep(['-p', 'x', 'models']).args.slice(-3), ['-p', 'x', 'models']);
});

test('open mode: explicit output formats (text, json, stream-json) and --settings are left alone', () => {
  for (const f of ['text', 'json', 'stream-json']) {
    const p = prep(['-p', 'x', '--output-format', f]);
    assert.ok(p.args.includes(f));
    assert.equal(p.args.filter((a) => a === '--output-format').length, 1);
  }
  assert.ok(prep(['-p', 'x', '--settings', '{}']).args.includes('--settings'));
  const s = prep(['--input-format', 'stream-json', '-p', 'x']);
  assert.deepEqual(s.args.slice(0, 2), ['--output-format', 'stream-json']);
});

test('open mode: --dangerously-skip-permissions passes through in every form unless read-only mode is on', () => {
  for (const flag of ['--dangerously-skip-permissions', '-dangerously-skip-permissions', '--dangerously-skip-permissions=true']) {
    assert.ok(prep(['-p', 'x', flag]).args.includes(flag), flag);
  }
  const r = run(['-p', 'x', '--dangerously-skip-permissions'], { FAKE_AGY_MODE: 'args' });
  assert.equal(r.status, 0);
  assert.ok(JSON.parse(r.stdout).includes('--dangerously-skip-permissions'));
});

const RO = { RUN_CARDS_AGY_READ_ONLY: '1' };

test('read-only mode (RUN_CARDS_AGY_READ_ONLY=1) always gets --mode plan; caller --mode is stripped', () => {
  for (const extra of [[], ['--mode=accept-edits'], ['--mode', 'accept-edits'], ['-mode=auto']]) {
    const args = prep(['-p', 'x', ...extra], RO).args;
    const modes = args.flatMap((a, i) => (a === '--mode' ? [args[i + 1]] : /mode=/.test(a) && a.startsWith('-') ? [a.split('=')[1]] : []));
    assert.deepEqual(modes, ['plan'], extra.join(' '));
    assert.ok(!args.includes('--settings'), 'no settings are injected');
  }
  assert.equal(prep(['-p', 'x'], RO).readOnly, true);
  for (const v of ['true', 'YES', '1']) assert.equal(prep(['-p', 'x'], { RUN_CARDS_AGY_READ_ONLY: v }).readOnly, true, v);
  for (const v of ['', '0', 'false', 'no']) {
    const p = prep(['-p', 'x', '--mode', 'accept-edits'], { RUN_CARDS_AGY_READ_ONLY: v });
    assert.equal(p.readOnly, false, 'value ' + JSON.stringify(v));
    assert.ok(p.args.includes('accept-edits') && !p.args.includes('plan'), 'caller mode is kept when read-only is off');
  }
});

test('read-only mode: skip-permissions is refused (exit 2), also with CLI_RUN_CARDS_DISABLED=1', () => {
  assert.throws(() => prep(['-p', 'x', '--dangerously-skip-permissions'], RO), /RUN_CARDS_AGY_READ_ONLY/);
  assert.throws(() => prep(['-p', 'x', '--dangerously-skip-permissions=true'], RO), /RUN_CARDS_AGY_READ_ONLY/);
  const marker = join(tmp('m-'), 'ran');
  const r = run(['-p', 'x', '--dangerously-skip-permissions'], { ...RO, CLI_RUN_CARDS_DISABLED: '1', FAKE_AGY_MARKER: marker });
  assert.equal(r.status, 2);
  assert.ok(!existsSync(marker), 'agy must not start');
  assert.match(r.stderr, /RUN_CARDS_AGY_READ_ONLY/);
});

test('read-only mode end to end: agy is started with --mode plan', () => {
  const r = run(['-p', 'hi', '--model', 'gemini-4-neon-low', '--mode', 'accept-edits'], { ...RO, FAKE_AGY_MODE: 'args' });
  assert.equal(r.status, 0);
  const args = JSON.parse(r.stdout);
  assert.deepEqual(args.slice(0, 6), ['--output-format', 'json', '--print-timeout', '30m', '--mode', 'plan']);
  assert.ok(!args.includes('accept-edits'));
});

test('3. truncated capture with no JSON envelope is FAILED, not PASSED', () => {
  const o = agy.detectOutcome('tail of plain text', '', { exitCode: 0, stdoutTruncated: true });
  assert.equal(o.failExitCode, AGY_FAIL_EXIT_CODE);
  assert.match(o.reason, /truncated \(4 MB limit\) and no JSON envelope was found/);
  const withEnv = agy.detectOutcome('{"status":"SUCCESS","response":"ok"}', '', { exitCode: 0, stdoutTruncated: true });
  assert.equal(withEnv.failExitCode, null, 'envelope found: judged normally');
  assert.equal(agy.detectOutcome('plain', '', { exitCode: 0 }).failExitCode, null, 'not truncated');
});

test('5. any non-empty denied_actions / deniedActions counts as a denial', () => {
  const env = (o) => JSON.stringify({ status: 'SUCCESS', response: 'r', ...o });
  const cases = [
    [{ denied_actions: [{ action: 'command' }] }, 1],
    [{ deniedActions: [{ action: 'command' }] }, 1],
    [{ denied_actions: { action: 'command', display_name: 'Bash' } }, 1],
    [{ deniedActions: { a: 1, b: 2 } }, 1],
    [{ denied_actions: 'command Bash' }, 1],
    [{ deniedActions: 2 }, 1],
    [{ denied_actions: true }, 1],
    [{ denied_actions: [] }, 0],
    [{ denied_actions: {} }, 0],
    [{ deniedActions: '' }, 0],
    [{ denied_actions: 0 }, 0],
    [{ denied_actions: false }, 0],
  ];
  for (const [o, n] of cases) {
    const d = deniedActionsOf(JSON.parse(env(o)));
    assert.equal(d.length > 0 ? 1 : 0, n, JSON.stringify(o));
    const out = agy.detectOutcome(env(o), '', { exitCode: 0 });
    assert.equal(out.failExitCode, n ? AGY_FAIL_EXIT_CODE : null, JSON.stringify(o));
  }
});

test('5. e2e: camelCase object and scalar denials make the run FAILED (exit 4)', () => {
  for (const mode of ['camel-denied', 'scalar-denied']) {
    const r = run(['-p', 'x'], { FAKE_AGY_MODE: mode });
    assert.equal(r.status, AGY_FAIL_EXIT_CODE, mode);
    assert.equal(r.sidecar.status, 'fail', mode);
    assert.match(r.sidecar.reason, /denied action/, mode);
  }
});


test('parseAgyResult handles json envelopes and stream-json result events', () => {
  assert.equal(parseAgyResult('{"status":"SUCCESS","response":"hi","usage":{"total_tokens":3}}').response, 'hi');
  const stream = '{"event":"init","init":{}}\n{"event":"result","result":{"status":"SUCCESS","response":"s"}}\n';
  assert.equal(parseAgyResult(stream).response, 's');
  assert.equal(parseAgyResult('plain text'), null);
  assert.equal(parseAgyResult(''), null);
});

test('parseAgyError reads AGY_ERROR json or text from stderr', () => {
  assert.equal(parseAgyError('x\nAGY_ERROR {"code":"t","message":"too slow"}\n'), 'too slow (t)');
  assert.equal(parseAgyError('AGY_ERROR: model overloaded'), 'model overloaded');
  assert.equal(parseAgyError('nothing here'), null);
});

test('parseAgyUsage picks the 5-hour and weekly percentages for the model group', () => {
  const t = 'Gemini Models\tWeekly Limit Remaining\t88%\t2026-12-14T02:34:04Z\nGemini Models\tFive Hour Limit Remaining\t99%\tx\nClaude and GPT models\tWeekly Limit Remaining\t70%\t\nClaude and GPT models\tFive Hour Limit Remaining\t60%\t\n';
  assert.equal(parseAgyUsage(t, 'gemini-4-neon-high'), '5h 99% · weekly 88%');
  assert.equal(parseAgyUsage(t, 'claude-opus-5-5-high'), '5h 60% · weekly 70%');
  assert.equal(parseAgyUsage('garbage'), null);
});

test('adapter: tokens, summary and outcome from the real json shape', () => {
  const real = '{"conversation_id":"x","status":"SUCCESS","response":"OK\\n","duration_seconds":2.7,"num_turns":1,"usage":{"input_tokens":9861,"output_tokens":21,"thinking_tokens":19,"cache_read_tokens":0,"total_tokens":9882}}';
  assert.deepEqual(agy.extractTokens(real), { input: 9861, output: 21, total: 9882 });
  assert.equal(agy.summaryText(real, ''), 'OK\n');
  const o = agy.detectOutcome(real, '', { exitCode: 0 });
  assert.equal(o.failExitCode, null);
  assert.equal(o.reason, null);
  assert.equal(agy.extractTokens('plain'), null);
  assert.equal(agy.unwrapStdout('plain text'), 'plain text');
  assert.equal(agy.unwrapStdout(real), 'OK\n');
});

test('findBinary: AGY_BIN, else first agy on PATH that is not the wrapper', () => {
  assert.equal(agy.findBinary({ env: { AGY_BIN: FAKE_AGY } }), FAKE_AGY);
  const wrapperDir = join(tmp('path-'), 'bin');
  const realDir = join(tmp('path-'), 'bin');
  mkdirSync(wrapperDir, { recursive: true });
  mkdirSync(realDir, { recursive: true });
  symlinkSync(WRAPPER, join(wrapperDir, 'agy'));
  symlinkSync(FAKE_AGY, join(realDir, 'agy'));
  assert.equal(agy.findBinary({ env: { PATH: wrapperDir + ':' + realDir } }), join(realDir, 'agy'));
  assert.throws(() => agy.findBinary({ env: { AGY_BIN: WRAPPER } }), /wrapper itself/);
});

test('e2e pass: stdout is the plain response, cards show model/effort/tokens/quota', () => {
  const r = run(['-p', 'Reply with the single word OK', '--model', 'gemini-4-neon-high'], { FAKE_AGY_MODE: 'pass' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'OK\n', 'caller gets the response, not the injected json envelope');
  const s = r.sidecar;
  assert.equal(s.tool, 'agy');
  assert.equal(s.status, 'pass');
  assert.equal(s.model, 'gemini-4-neon-high');
  assert.equal(s.effort, 'high');
  assert.deepEqual(s.tokens, { input: 9861, output: 21, total: 9882 });
  assert.equal(s.quota, '5h 99% · weekly 88%');
  assert.deepEqual(s.errors, []);
  assert.ok(s.effectiveArgs.includes('--print-timeout'));
  const md = readFileSync(join(r.runs[0], 'close.md'), 'utf8');
  assert.match(md, /^\*\*Antigravity · ✅ PASSED\*\*/);
  assert.match(md, /Tokens: in 9\.9k \/ out 21 \/ total 9\.9k/);
  assert.match(md, /Quota left: 5h 99% · weekly 88%/);
  for (const f of ['open.png', 'close.png']) assert.equal(decodePng(readFileSync(join(r.runs[0], f))).width, 1200);
});

test('e2e: args reach agy in prepared form; stdin is passed through', () => {
  const a = run(['-p', 'hi', '--model', 'gemini-4-neon-low'], { FAKE_AGY_MODE: 'args' });
  assert.deepEqual(JSON.parse(a.stdout), ['--output-format', 'json', '--print-timeout', '30m', '-p', 'hi', '--model', 'gemini-4-neon-low']);
  const i = run(['-p', 'summarise'], { FAKE_AGY_MODE: 'stdin' }, { input: 'piped context' });
  assert.equal(i.stdout, 'stdin:piped context');
});

test('e2e: an explicit --output-format json is passed through raw', () => {
  const r = run(['-p', 'x', '--output-format', 'json'], { FAKE_AGY_MODE: 'pass' });
  assert.equal(JSON.parse(r.stdout).response, 'OK\n');
  assert.equal(r.sidecar.status, 'pass');
  assert.deepEqual(r.sidecar.tokens, { input: 9861, output: 21, total: 9882 });
});

test('e2e: stream-json result event gives tokens and a pass', () => {
  const r = run(['-p', 'x', '--output-format', 'stream-json'], { FAKE_AGY_MODE: 'stream' });
  assert.equal(r.status, 0);
  assert.equal(r.sidecar.status, 'pass');
  assert.equal(r.sidecar.tokens.total, 9882);
});

test('e2e: exit 0 with empty denied_actions is PASSED', () => {
  const r = run(['-p', 'x'], { FAKE_AGY_MODE: 'denied-empty' });
  assert.equal(r.status, 0);
  assert.equal(r.sidecar.status, 'pass');
  assert.equal(r.stdout, 'fine');
});

test('e2e: exit 0 with denied_actions is FAILED, shows count + first action, exits non-zero', () => {
  const r = run(['-p', 'x'], { FAKE_AGY_MODE: 'denied' });
  assert.equal(r.status, AGY_FAIL_EXIT_CODE);
  const s = r.sidecar;
  assert.equal(s.status, 'fail');
  assert.equal(s.exitCode, AGY_FAIL_EXIT_CODE);
  assert.match(s.reason, /^2 denied actions skipped by agy; first: command Bash \(\+1 more\)$/);
  assert.equal(s.outcome.deniedActions, 2);
  assert.match(s.summary[0], /\[run-cards\] fail: 2 denied actions/);
  const md = readFileSync(join(r.runs[0], 'close.md'), 'utf8');
  assert.match(md, /FAILED\*\* · exit 4/);
  assert.match(md, /Why: 2 denied actions skipped by agy; first: command Bash/);
  const img = decodePng(readFileSync(join(r.runs[0], 'close.png')));
  assert.deepEqual(img.pixel(450, 96), [...hex(THEMES.agy.fail), 255], 'red FAILED pill');
});

test('e2e: exit 0 but status CANCELED is a failure too', () => {
  const r = run(['-p', 'x'], { FAKE_AGY_MODE: 'status-error' });
  assert.equal(r.status, AGY_FAIL_EXIT_CODE);
  assert.match(r.sidecar.reason, /agy status CANCELED: turn canceled/);
});

test('e2e: exit 3 keeps the exit code and shows the AGY_ERROR message', () => {
  const r = run(['-p', 'x'], { FAKE_AGY_MODE: 'timeout' });
  assert.equal(r.status, 3);
  assert.equal(r.sidecar.status, 'fail');
  assert.match(r.sidecar.reason, /agy error \(exit 3\): print timeout of 30m exceeded \(print_timeout\)/);
  assert.match(readFileSync(join(r.runs[0], 'close.md'), 'utf8'), /Why: agy error \(exit 3\): print timeout of 30m exceeded/);
});

test('e2e: authentication required is reported as an auth failure that says to re-sign in', () => {
  const r = run(['-p', 'x'], { FAKE_AGY_MODE: 'auth' });
  assert.equal(r.status, 1);
  assert.equal(r.sidecar.status, 'fail');
  assert.match(r.sidecar.reason, /not signed in/);
  assert.match(r.sidecar.reason, /Re-sign in/);
  assert.ok(!/GEMINI|API key|modelProvider/.test(r.sidecar.reason), 'OAuth only: no API-key advice');
});

test('e2e: key-like strings and secret env values are masked in cards, run.json and md', () => {
  const key = 'AIzaSyEXAMPLE-NOT-A-REAL-KEY-0000000000';
  const r = run(['-p', 'use ' + key], { FAKE_AGY_MODE: 'secret', MY_SECRET_TOKEN: 'tok_ZZZZ1234567890abcdef' });
  assert.equal(r.status, 0);
  const all = JSON.stringify(r.sidecar) + readFileSync(join(r.runs[0], 'close.md'), 'utf8') + readFileSync(join(r.runs[0], 'open.md'), 'utf8');
  assert.ok(!all.includes('A1B2C3D4E5F6') && !all.includes('tok_ZZZZ1234567890abcdef'), 'masked');
  assert.match(all, /AIza…\[REDACTED\]/);
});

test('e2e: quota line is best-effort (usage failure ignored, RUN_CARDS_AGY_USAGE=0 skips it)', () => {
  const failing = run(['-p', 'x'], { FAKE_AGY_MODE: 'pass', FAKE_AGY_USAGE: 'fail' });
  assert.equal(failing.status, 0);
  assert.equal(failing.sidecar.quota, null);
  assert.equal(run(['-p', 'x'], { FAKE_AGY_MODE: 'pass', RUN_CARDS_AGY_USAGE: '0' }).sidecar.quota, null);
});

test('agy theme: light card, distinct status colours, logo renders', () => {
  const t = THEMES.agy;
  const lum = (h) => { const [r, g, b] = hex(h); return 0.299 * r + 0.587 * g + 0.114 * b; };
  assert.ok(lum(t.panel) > 200);
  assert.equal(new Set(['pass', 'fail', 'timeout', 'cancelled', 'blocked'].map((s) => t[s])).size, 5);
  const img = decodePng(renderOpenCard(buildOpenCardFields({ tool: 'agy', toolName: 'Antigravity', model: 'gemini-4-neon-high', prompt: 'x' }, { env: {} })));
  assert.deepEqual(img.pixel(2, 2), [...hex(t.outer), 255]);
  const [r, g, b] = img.pixel(200, 246); // blue body of the Antigravity arch mark
  assert.ok(b > r, 'blue body of the mark');
  const close = buildCloseCardFields({ tool: 'agy', toolName: 'Antigravity', exitCode: 0, quota: '5h 99% · weekly 88%', output: 'OK' }, { env: {} });
  assert.equal(close.quota, '5h 99% · weekly 88%');
  assert.equal(decodePng(renderCloseCard(close)).height, 630);
});

for (const [mode, exit, status] of [['huge-env-end', 0, 'pass'], ['huge-env-start', 0, 'pass'], ['huge-no-env', 4, 'fail']]) {
  test('e2e: over 4 MB of output, ' + mode, () => {
    const t0 = Date.now();
    const r = run(['-p', 'x'], { FAKE_AGY_MODE: mode, RUN_CARDS_AGY_USAGE: '0' });
    const ms = Date.now() - t0;
    console.log('# 4MB e2e ' + mode + ': ' + ms + 'ms, exit ' + r.status);
    if (mode === 'huge-no-env') assert.ok(r.stdout.length > 6 * 1024 * 1024, 'stdout is teed in full: ' + r.stdout.length);
    else assert.equal(r.stdout, 'big OK\n', 'injected json is unwrapped to the response');
    assert.equal(r.status, exit, r.stderr);
    assert.equal(r.sidecar.status, status);
    if (mode === 'huge-no-env') assert.match(r.sidecar.reason, /truncated \(4 MB limit\)/);
    assert.ok(ms < 10000, 'took ' + ms + 'ms');
  });
}
