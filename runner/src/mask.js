/**
 * Strings that look like secrets, masked in everything a run sends to Tuff:
 * a step's title and its detail. A model narrates what it reads — a `.env`
 * it opened, a key it found in a config — and whatever reaches a step is
 * read by everybody who can see the task. This is a net under the rule
 * that a tool's output stays on the machine, not a replacement for it: a
 * secret with no recognisable shape goes through.
 */

export const MASK = '•••'

/** What a step's detail says in place of a secrets file's contents (`secretsFile`). */
export const NOT_SENT = 'Not sent: a secrets file'

/* A private key, a certificate — anything PEM-armoured, to its end line or
   to the end of the text when the end line was cut off. */
const PEM = /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g

/* Keys by their prefix: Anthropic and OpenAI, GitHub's tokens, Slack's,
   AWS's access key ids, Tuff's own, GitLab's, Stripe's keys and webhook
   secrets, Google's API keys, npm's, Hugging Face's, SendGrid's, and
   anything JWT-shaped. Each with enough after the prefix that a word like
   `sk-learn`, `tuff_agent` or `hf_hub` is left alone. */
const PREFIXED = new RegExp(
  [
    'sk-ant-[A-Za-z0-9_-]{8,}',
    'sk-[A-Za-z0-9_-]{16,}',
    'gh[opsur]_[A-Za-z0-9]{16,}',
    'github_pat_[A-Za-z0-9_]{16,}',
    'xox[abposr]-[A-Za-z0-9-]{8,}',
    'xapp-[A-Za-z0-9-]{16,}',
    'AKIA[0-9A-Z]{16}',
    'tuff_[A-Za-z0-9_-]{16,}',
    'tok_[A-Za-z0-9_-]{16,}',
    'glpat-[A-Za-z0-9_-]{16,}',
    '[sr]k_(?:live|test)_[A-Za-z0-9]{16,}',
    'whsec_[A-Za-z0-9+/=_-]{16,}',
    'AIza[0-9A-Za-z_-]{35}',
    'npm_[A-Za-z0-9]{36}',
    'hf_[A-Za-z0-9]{20,}',
    'SG\\.[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{16,}',
    'eyJ[A-Za-z0-9_-]{6,}\\.[A-Za-z0-9_-]{6,}\\.[A-Za-z0-9_-]{6,}',
  ]
    .map((p) => `(?<![A-Za-z0-9_-])${p}`)
    .join('|'),
  'g',
)

/* The words a secret's name has in it. The long ones anywhere in the name
   (`DB_PASSWORD`, `stripeSecretKey`); the short ones only as a word of it
   (`DB_PASS`, `auth`, `PRIVATE_X`, `credentials`), so `author`, `compass`
   and `bypass` name nothing secret. */
const NAMED = `KEY|SECRET|TOKEN|PASSWORD|PASSWD|(?<![A-Za-z])(?:PASS|PWD|AUTH|PRIVATE|CREDENTIALS?)(?![A-Za-z])`
const NAME = `[A-Za-z0-9_.-]{0,64}(?:${NAMED})[A-Za-z0-9_.-]{0,64}`

/* A value that says nothing — a switch, an empty word, a small count, a
   type in code — is left as it is: `private=true`, `"max_tokens": 4096`
   and `password: string;` hide nothing. */
const PLAIN =
  /^(?:true|false|null|nil|none|yes|no|on|off|undefined|\d{1,5}|string|number|boolean|bigint|any|unknown|object|never|void|str|int|bool|bytes)$/i
const hidden = (v) => (PLAIN.test(v) ? v : MASK)

/* `NAME=value`, `export NAME=value`, `?api_key=value`: a name with one of
   the words in it, an equals sign, and the value up to a space, a quote or
   a separator. */
const ASSIGNED = new RegExp(`(\\b${NAME}[ \\t]*=[ \\t]*)(["']?)([^\\s"'&,;]+)`, 'gi')

/* `"name": "value"`, as JSON and most config files write it. */
const QUOTED = new RegExp(`("[^"\\n]{0,64}(?:${NAMED})[^"\\n]{0,64}"[ \\t]*:[ \\t]*")([^"\\n]*)(")`, 'gi')

/* `password: hunter2`, `db_pass: 'x y'`, `'secret': abc,` — YAML, a
   header, a dict: the value quoted, or one word that ends its line or is
   followed by a separator. Prose with a colon in it — *the key: it opens
   the door* — goes on past its first word, and is left alone. */
const COLON = new RegExp(
  `(\\b${NAME}["']?[ \\t]*:[ \\t]*)(?:(["'])([^"'\\n]+)\\2|(?![:/])([^\\s"',;{}\\[\\]]+)(?=[ \\t]*(?:[,;}\\]#"']|$)))`,
  'gim',
)

/* `Authorization: Bearer …` and `Basic …`, wherever a header was printed.
   A bare `Basic` takes only what looks like base64 — a digit, a sign, or
   a capital after a small letter in it — so *Basic instructions* stays. */
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/g
const BASIC_HEADER = /(\bauthorization["']?[ \t]*[:=][ \t]*["']?basic[ \t]+)[A-Za-z0-9+/]+={0,2}/gi
const BASIC = /\b(Basic[ \t]+)(?=[A-Za-z0-9+/]*(?:[0-9+/=]|[a-z][A-Z]))[A-Za-z0-9+/]{8,}={0,2}/g

/* `x-api-key: …`, `api-key: …`, as a header, quoted or not. */
const API_KEY_HEADER = /(\b(?:x-)?api-?key["']?[ \t]*:[ \t]*["']?)[^\s"',;]+/gi

/* `scheme://user:password@host` — a database's, a broker's, a git
   remote's: the password goes, the user and the host stay. */
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)[^@\s/]+@/gi

/* The names are bounded so that a long line with no `=` in it costs little
   to search, and the stream reader cuts a text to a few kilobytes before
   it is searched at all. */

/* A secret the runner knows by its value — the agent's own token — is
   masked wherever it appears whole, whatever its shape; and in a text cut
   short, so is the start of one left at its very end. Shorter than this a
   value is no secret worth the search, and masking it would eat words. */
const EXACT_MIN = 8
const TAIL_MIN = 4

function exactly(s, secrets, cut) {
  let out = s
  for (const x of secrets) {
    if (typeof x !== 'string' || x.length < EXACT_MIN) continue
    out = out.split(x).join(MASK)
    if (!cut) continue
    for (let k = Math.min(x.length - 1, out.length); k >= TAIL_MIN; k--) {
      if (out.endsWith(x.slice(0, k))) {
        out = out.slice(0, -k) + MASK
        break
      }
    }
  }
  return out
}

/**
 * The text without terminal escapes — a whole CSI sequence (a colour, the
 * cursor), an OSC one (a window title, a link) — and without any other
 * control character, a line's end and a tab kept. Done before masking: a
 * secret split by a colour code passes the mask in pieces, and would be
 * glued back together if the codes were taken out after it.
 */
export function plain(s) {
  if (typeof s !== 'string') return s
  return s
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
}

/**
 * The text with every secret-looking string in it replaced by `•••`, and
 * each of `secrets` — exact values, such as the agent's own token — too.
 * `cut` says the text was cut short of where it ended.
 */
export function mask(s, secrets = [], { cut = false } = {}) {
  if (typeof s !== 'string' || !s) return s
  return exactly(s, Array.isArray(secrets) ? secrets : [], cut)
    .replace(PEM, MASK)
    .replace(URL_CREDENTIALS, (_, a) => `${a}${MASK}@`)
    .replace(QUOTED, (_, a, v, z) => (v ? `${a}${hidden(v)}${z}` : `${a}${z}`))
    .replace(BASIC_HEADER, (_, a) => `${a}${MASK}`)
    .replace(API_KEY_HEADER, (_, a) => `${a}${MASK}`)
    .replace(ASSIGNED, (_, a, q, v) => `${a}${q}${hidden(v)}`)
    .replace(COLON, (_, a, q, v, w) => (q ? `${a}${q}${hidden(v)}${q}` : `${a}${hidden(w)}`))
    .replace(BEARER, (_, a) => `${a}${MASK}`)
    .replace(BASIC, (_, a) => `${a}${MASK}`)
    .replace(PREFIXED, MASK)
}

/* Files that hold secrets and little else, by their name: their contents
   are not sent at all, masked or not. */
const SECRET_NAMES = new Set(['.npmrc', '.netrc', '.pgpass', 'credentials', 'credentials.json'])

/**
 * Whether a path a tool was given — a Read's or an Edit's `file_path` —
 * names a secrets file: `.env` and `.env.*` but for `.env.example` and
 * `.env.sample`, which are written to be read; `*.pem`, `*.key`; an
 * `id_*` key under `.ssh` (not its `.pub`), and `id_rsa` or `id_ed25519`
 * wherever it is; `.npmrc`, `.netrc`, `.pgpass`, `credentials`,
 * `credentials.json`, `*.tfvars`. Only a path from a tool's own input: a
 * shell command is never read for one.
 */
export function secretsFile(path) {
  if (typeof path !== 'string' || !path) return false
  const parts = path.split(/[\\/]+/).filter(Boolean)
  const name = (parts.at(-1) ?? '').toLowerCase()
  if (!name) return false
  if (name === '.env') return true
  if (name.startsWith('.env.')) return name !== '.env.example' && name !== '.env.sample'
  if (SECRET_NAMES.has(name)) return true
  if (/\.(?:pem|key|tfvars|tfvars\.json)$/.test(name)) return true
  if (name === 'id_rsa' || name === 'id_ed25519') return true
  return name.startsWith('id_') && !name.endsWith('.pub') && parts.slice(0, -1).some((p) => p.toLowerCase() === '.ssh')
}
