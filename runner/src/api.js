/**
 * The calls to Tuff: hello, claim, steps, finish, and bye on the way out.
 * JSON both ways, the agent's token on every one; `docs/api.md` is the contract.
 */

export class AuthError extends Error {
  constructor(status) {
    super(
      'Tuff refused the token. Either it is wrong, or this agent is not set to be reached by a runner — ' +
        'on the agent’s page in Tuff, under “How it’s reached”, choose Runner.',
    )
    this.name = 'AuthError'
    this.status = status
  }
}

/** A signal that fires on any of these, or after `ms`. */
function within(ms, ...signals) {
  const c = new AbortController()
  const t = setTimeout(() => c.abort(new Error('timed out')), ms)
  for (const s of signals) {
    if (!s) continue
    if (s.aborted) c.abort(s.reason)
    else s.addEventListener('abort', () => c.abort(s.reason), { once: true })
  }
  return { signal: c.signal, done: () => clearTimeout(t) }
}

export function client({ server, token, version, fetch = globalThis.fetch }) {
  /**
   * `{ status, body }` for any answer; 401 and 403 throw `AuthError`, since
   * nothing the runner does after either can work. A network failure
   * throws as `fetch` does.
   */
  return async function call(path, body, { signal, timeoutMs = 30000 } = {}) {
    const w = within(timeoutMs, signal)
    try {
      const res = await fetch(`${server}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json',
          'user-agent': `tuff-runner/${version}`,
        },
        body: JSON.stringify(body),
        signal: w.signal,
        redirect: 'error',
      })
      if (res.status === 401 || res.status === 403) throw new AuthError(res.status)
      const text = await res.text()
      let json = null
      if (text) {
        try {
          json = JSON.parse(text)
        } catch {}
      }
      const after = Number(res.headers.get('retry-after'))
      return { status: res.status, body: json, retryAfter: Number.isFinite(after) && after > 0 ? Math.min(after, 300) : null }
    } finally {
      w.done()
    }
  }
}
