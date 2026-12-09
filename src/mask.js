// Secret masking for anything that lands on a card, in the sidecar JSON, or in logs.
// Best-effort and deliberately aggressive: a false positive costs a few characters
// on a card; a false negative leaks a credential into a PNG.

export const MASK = '[REDACTED]';

/** Keep a short prefix so humans can tell which kind of key was masked. */
function keepPrefix(match, prefixLen) {
  return match.slice(0, prefixLen) + '…' + MASK;
}

// Order matters: specific token formats first, generic heuristics last.
const PATTERNS = [
  // PEM private key blocks (multi-line)
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, replace: () => '[REDACTED PRIVATE KEY]' },
  // Anthropic / OpenAI / xAI style keys
  { re: /\bsk-ant-[A-Za-z0-9_-]{8,}/g, replace: (m) => keepPrefix(m, 7) },
  { re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}/g, replace: (m) => keepPrefix(m, 3) },
  { re: /\bxai-[A-Za-z0-9_-]{16,}/g, replace: (m) => keepPrefix(m, 4) },
  // GitHub tokens
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}/g, replace: (m) => keepPrefix(m, 4) },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, replace: (m) => keepPrefix(m, 11) },
  // GitLab, Slack, Stripe, Google, AWS, npm, HF
  { re: /\bglpat-[A-Za-z0-9_-]{16,}/g, replace: (m) => keepPrefix(m, 6) },
  { re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, replace: (m) => keepPrefix(m, 5) },
  { re: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g, replace: (m) => keepPrefix(m, 8) },
  { re: /\bAIza[0-9A-Za-z_-]{30,}/g, replace: (m) => keepPrefix(m, 4) },
  // Google OAuth client secrets
  { re: /\bGOCSPX-[A-Za-z0-9_-]{8,}/g, replace: (m) => keepPrefix(m, 7) },
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: (m) => keepPrefix(m, 4) },
  { re: /\bnpm_[A-Za-z0-9]{30,}/g, replace: (m) => keepPrefix(m, 4) },
  { re: /\bhf_[A-Za-z0-9]{30,}/g, replace: (m) => keepPrefix(m, 3) },
  // JWTs
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, replace: () => '[REDACTED JWT]' },
  // Authorization headers
  { re: /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{12,}/gi, replace: (_m, kind) => `${kind} ${MASK}` },
  // URLs with embedded credentials: scheme://user:pass@host
  { re: /\b([a-z][a-z0-9+.-]*:\/\/)([^\s:@/]+):([^\s@/]+)@/gi, replace: (_m, scheme, user) => `${scheme}${user}:${MASK}@` },
  // key=value / key: value / "key": "value" where the key name smells secret.
  // Handled by maskKeyValues() below instead of one regex: a leading [A-Za-z0-9_.-]* before the keyword made the
  // regex quadratic on long runs of identifier characters (4 MB took minutes).
];

function looksHighEntropy(s) {
  if (/^[0-9a-f]+$/i.test(s)) return false; // hashes/SHAs are fine to show
  if (/^[a-z_/-]+$/i.test(s)) return false; // long identifiers / paths
  const count = (re) => (s.match(re) || []).length;
  // Random keys mix all three classes; identifiers rarely carry 4+ digits and 4+ capitals.
  return count(/[A-Z]/g) >= 4 && count(/[a-z]/g) >= 4 && count(/[0-9]/g) >= 4;
}


const KEYWORD_RE = /api[_-]?key|apikey|secret|token|passw(?:or)?d|passwd|pwd|credential|private[_-]?key|access[_-]?key|authorization|auth[_-]?token/gi;
const KEY_NAME_WINDOW = 64; // identifier chars allowed before/after the keyword inside one key name
const isKeyChar = (c) => c !== undefined && /[A-Za-z0-9_.-]/.test(c);
const isQuote = (c) => c === '"' || c === "'";
const isValueChar = (c) => c !== undefined && !/[\s"',;}{]/.test(c);

/**
 * Linear replacement for the old key=value regex. Finds each secret-sounding keyword, widens it to the key name
 * (bounded), then checks for an optional quote, spaces, ':' or '=', spaces, optional quote and a value of 6+ chars.
 * Every scan is bounded by KEY_NAME_WINDOW or moves forward, so the cost is linear in the text length.
 */
export function maskKeyValues(text) {
  KEYWORD_RE.lastIndex = 0;
  let out = '';
  let copied = 0; // text[:copied] is already in out
  let m;
  while ((m = KEYWORD_RE.exec(text)) !== null) {
    const kwStart = m.index;
    const kwEnd = kwStart + m[0].length;
    if (kwStart < copied) continue;
    // widen left (bounded)
    let ls = kwStart;
    while (ls > copied && kwStart - ls < KEY_NAME_WINDOW && isKeyChar(text[ls - 1])) ls--;
    if (isQuote(text[ls - 1]) && ls - 1 >= copied) ls--;
    // widen right (bounded)
    let re_ = kwEnd;
    while (re_ - kwEnd < KEY_NAME_WINDOW && isKeyChar(text[re_])) re_++;
    if (isQuote(text[re_])) re_++;
    let i = re_;
    while (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r' || text[i] === '\f' || text[i] === '\v') i++;
    if (text[i] !== ':' && text[i] !== '=') continue;
    i++;
    while (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r' || text[i] === '\f' || text[i] === '\v') i++;
    let q = '';
    if (isQuote(text[i])) { q = text[i]; i++; }
    const vStart = i;
    while (isValueChar(text[i])) i++;
    const val = text.slice(vStart, i);
    if (val.length < 6) continue;
    if (q && text[i] !== q) continue;
    if (/^(\d+|Bearer|Basic|Token|\[REDACTED.*)$/i.test(val)) {
      // numeric token counts and already-masked headers stay as they are
      continue;
    }
    out += text.slice(copied, vStart) + MASK + (q ? q : '');
    copied = i + (q ? 1 : 0);
    KEYWORD_RE.lastIndex = copied;
  }
  return copied === 0 ? text : out + text.slice(copied);
}


const BLOB_CHAR = /[A-Za-z0-9+_/=-]/;
const WORD = /[A-Za-z0-9_]/;

/**
 * Linear scan for long high-entropy blobs (replaces the regex /\b[A-Za-z0-9+_-]{32,}={0,2}/g, which overflowed the
 * stack on multi-MB runs of identifier characters). A candidate is a maximal run of blob characters; leading/trailing
 * characters that are not word characters are trimmed for the \b check only when they are outside the class... here the
 * run is the candidate, and a \b exists at its edges because neighbours are outside [A-Za-z0-9_].
 */
export function maskHighEntropy(text) {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (!BLOB_CHAR.test(text[i])) { out += text[i]; i++; continue; }
    let j = i;
    while (j < n && BLOB_CHAR.test(text[j])) j++;
    // \b: boundary between a word char and a non-word char. The run may start with + / = - which are non-word.
    let a = i;
    while (a < j && !WORD.test(text[a])) a++;
    let b = j;
    while (b > a && !WORD.test(text[b - 1])) b--;
    // trailing = signs belong to the blob in the old regex (={0,2}) only right after the core; include up to 2
    let end = b;
    let eq = 0;
    while (end < j && text[end] === '=' && eq < 2) { end++; eq++; }
    const cand = text.slice(a, end);
    const before = a > 0 ? text[a - 1] : undefined;
    const boundaryOk = !(before !== undefined && WORD.test(before) && WORD.test(text[a]));
    if (cand.length >= 32 && boundaryOk && looksHighEntropy(cand.replace(/=+$/, '')) ) {
      out += text.slice(i, a) + MASK + text.slice(end, j);
    } else {
      out += text.slice(i, j);
    }
    i = j;
  }
  return out;
}

const SECRET_ENV_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i;

/** Collect values of secret-looking env vars so they can be masked verbatim. */
export function secretEnvValues(env = process.env) {
  const out = [];
  for (const [k, v] of Object.entries(env)) {
    if (!v || v.length < 8) continue;
    if (SECRET_ENV_NAME.test(k)) out.push(v);
  }
  // Longest first so overlapping values mask fully.
  return out.sort((a, b) => b.length - a.length);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Mask secrets in text.
 * @param {string} text
 * @param {{ extraSecrets?: string[], env?: object }} [opts]
 *   extraSecrets: literal values to always mask; env: env to harvest secret values from
 *   (defaults to process.env; pass {} to disable).
 */
export function maskSecrets(text, opts = {}) {
  if (text == null) return text;
  let out = String(text);
  const literals = [...(opts.extraSecrets || []), ...secretEnvValues(opts.env ?? process.env)];
  for (const lit of literals) {
    if (lit && lit.length >= 6) out = out.replace(new RegExp(escapeRe(lit), 'g'), MASK);
  }
  for (const { re, replace } of PATTERNS) {
    out = out.replace(re, replace);
  }
  out = maskKeyValues(out);
  out = maskHighEntropy(out);
  return out;
}

/** Deep-mask every string inside a JSON-able value. */
export function maskDeep(value, opts) {
  if (typeof value === 'string') return maskSecrets(value, opts);
  if (Array.isArray(value)) return value.map((v) => maskDeep(v, opts));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = maskDeep(v, opts);
    return out;
  }
  return value;
}
