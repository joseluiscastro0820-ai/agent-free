import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// send-message.ts is reachable from client bundles (deal-form.tsx ->
// dispatch-terms.ts -> send-message.ts). Turbopack follows dynamic import()
// too, so a server-only module (firebase-admin via push, token-health) must
// not be imported from it, statically or dynamically. Regression guard for
// the `Can't resolve 'child_process'` build failure.
describe('send-message.ts stays client-safe', () => {
  const src = readFileSync(join(__dirname, 'send-message.ts'), 'utf8')

  it.each(['token-health', 'push/send-push', 'firebase-admin'])(
    'does not reference %s',
    (needle) => {
      // Real import statements only (static `from '...'` or `import('...')`).
      expect(src).not.toMatch(new RegExp(`from\\s+['"][^'"]*${needle}`))
      expect(src).not.toMatch(new RegExp(`import\\(\\s*['"][^'"]*${needle}`))
    }
  )
})
