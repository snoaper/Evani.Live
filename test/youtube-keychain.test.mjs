import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const xcrun = '/usr/bin/xcrun'
const supported =
  process.platform === 'darwin' &&
  existsSync(xcrun) &&
  spawnSync('/usr/bin/xcode-select', ['--print-path']).status === 0 &&
  spawnSync(xcrun, ['--find', 'swiftc']).status === 0

test(
  'YouTube grant survives fresh processes and locked storage in an isolated Mac keychain',
  {
    skip: !supported && 'Requires macOS with xcrun and Swift',
  },
  async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'evani-youtube-keychain-')))
    t.after(() => rmSync(dir, { recursive: true }))

    // No test switches in the shipped helper. Compile a private fixture instead,
    // replacing both the lookup and the identity. Fail closed if the source changes.
    const source = readFileSync(new URL('../preview/YouTubeKeychain.swift', import.meta.url), 'utf8')
    const fixture = readFileSync(new URL('./youtube-keychain-fixture.swift', import.meta.url), 'utf8')
    const isolated = source
      .replace('SecKeychainCopyDomainDefault(.user, &keychain)', 'isolatedKeychain(&keychain)')
      .replace('"live.evani.studio.youtube"', '"qa.' + basename(dir) + '"')
      .replace('"live.evani.studio.openai"', '"qa.producer.' + basename(dir) + '"')
      .replace('"desktop-v1"', '"fixture-only"')
    assert.doesNotMatch(isolated, /SecKeychainCopy|SecKeychainOpen|live\.evani\.studio\.youtube|desktop-v1/)
    assert.doesNotMatch(isolated, /live\.evani\.studio\.openai/)
    assert.ok(isolated.includes('service = "qa.' + basename(dir) + '"'))
    assert.ok(isolated.includes('service = "qa.producer.' + basename(dir) + '"'))
    assert.ok(isolated.includes('kSecAttrService as String: service'))
    assert.ok(isolated.includes('kSecAttrAccount as String: "fixture-only"'))
    assert.ok(isolated.includes('isolatedKeychain(&keychain)'))
    assert.ok(isolated.includes('kSecMatchSearchList as String] = [keychain]'))
    assert.ok(isolated.includes('kSecUseKeychain as String] = keychain'))
    assert.ok(isolated.includes('SecKeychainSetUserInteractionAllowed(false)'))
    assert.ok(isolated.includes('kSecAttrSynchronizable as String: false'))
    assert.ok(isolated.includes('kSecUseDataProtectionKeychain as String: false'))

    const script = join(dir, 'Fixture.swift')
    const helper = join(dir, 'evani-youtube-keychain')
    writeFileSync(script, fixture + '\n' + isolated)
    execFileSync(
      xcrun,
      ['swiftc', '-parse-as-library', '-O', '-suppress-warnings', '-framework', 'Security', script, '-o', helper],
      { timeout: 60000 },
    )

    // Only anonymous input/output pipes. Each request starts a new process.
    const check = (args, status, input = '', expected = '', locked = false) => {
      const result = spawnSync(helper, args, {
        env: locked ? { FIXTURE_LOCKED: '1' } : {},
        input,
        encoding: 'utf8',
        timeout: 5000,
      })
      assert.ifError(result.error)
      assert.equal(result.status, status, args[0])
      assert.equal(result.stderr.length, 0)
      assert.ok(result.stdout === expected, 'Unexpected helper output')
    }

    const original = JSON.stringify({ fixture: 'synthetic ♬ 試験' })
    const replacement = JSON.stringify({ fixture: 'rotated fixture' })
    const largest = JSON.stringify({ d: 'x'.repeat(32768 - 8) })
    assert.equal(Buffer.byteLength(largest), 32768)
    check([], 64)
    check(['unknown'], 64)
    check(['write', 'extra argument'], 64)
    check(['read'], 2)
    check(['write'], 0, original)
    check(['read'], 0, '', original)
    await t.test('the OpenAI helper stores a separate item in the isolated keychain', () => {
      const binary = join(dir, 'evani-openai-keychain')
      execFileSync(
        xcrun,
        [
          'swiftc',
          '-D',
          'OPENAI_KEY',
          '-parse-as-library',
          '-O',
          '-suppress-warnings',
          '-framework',
          'Security',
          script,
          '-o',
          binary,
        ],
        { timeout: 60000 },
      )
      const invoke = (op, input = '') => spawnSync(binary, [op], { input, env: {}, encoding: 'utf8', timeout: 5000 })
      assert.equal(invoke('read').status, 2)
      assert.equal(invoke('write', replacement).status, 0)
      assert.equal(invoke('read').stdout, replacement)
      check(['read'], 0, '', original)
      assert.equal(invoke('delete').status, 0)
      assert.equal(invoke('read').status, 2)
      check(['read'], 0, '', original)
    })
    check(['write'], 0, replacement)
    check(['read'], 0, '', replacement)
    for (const bad of ['', 'not-json', '[]', Buffer.from([0xff]), largest + ' ']) check(['write'], 64, bad)
    check(['read'], 0, '', replacement)
    check(['read'], 1, '', '', true)
    check(['write'], 1, original, '', true)
    check(['delete'], 1, '', '', true)
    check(['read'], 0, '', replacement)
    check(['write'], 0, largest)
    check(['read'], 0, '', largest)
    check(['delete'], 0)
    check(['delete'], 0)
    check(['read'], 2)

    await t.test('fresh Node processes restore client-only or verified records and reject malformed envelopes', () => {
      // __dirname resolves to this private directory, right beside the same
      // isolated executable. No production binary or fallback path is used.
      buildSync({
        entryPoints: [fileURLToPath(new URL('../preview/youtubeKeychain.ts', import.meta.url))],
        platform: 'node',
        format: 'cjs',
        bundle: true,
        outfile: join(dir, 'adapter.cjs'),
      })
      const request = (operation, record = null) => {
        const result = spawnSync(process.execPath, ['-e', adapterCheck, operation], {
          cwd: dir,
          env: {},
          input: JSON.stringify(record),
          timeout: 12000,
        })
        assert.ifError(result.error)
        // Even a failed comparison must not leak the envelope in test output.
        assert.equal(result.stdout.length + result.stderr.length, 0, 'The adapter must be silent')
        assert.equal(result.status, 0, operation)
      }

      const interrupted = {
        v: 1,
        key: { clientId: 'fixture.apps.googleusercontent.com', clientSecret: 'synthetic-desktop-secret' },
      }
      const verified = { ...interrupted, grant: { refreshToken: 'synthetic-refresh', channelId: 'UC_fixture' } }
      request('read')
      request('write', interrupted)
      request('read', interrupted)
      request('write', { ...verified, accessToken: 'synthetic-short-lived-token', ignored: 'untrusted' })
      // Validate what actually reached Keychain, before a fresh adapter can
      // sanitize it again on read. No short-lived token or extra data belongs here.
      check(['read'], 0, '', JSON.stringify(verified))
      request('read', verified)
      const malformed = { ...verified, grant: { refreshToken: 'missing-channel' } }
      request('reject-write', malformed)
      request('read', verified)
      const withCaptions = { ...verified, grant: { ...verified.grant, captions: true } }
      request('write', withCaptions)
      request('read', withCaptions)
      check(['read'], 0, '', JSON.stringify(withCaptions))
      request('delete')
      request('read')

      // Insert bad persisted data directly into the fixture's native store,
      // bypassing the adapter's write validation to exercise startup recovery.
      check(['write'], 0, JSON.stringify(malformed))
      request('reject-read')
      request('delete')
      request('read')
    })
  },
)

// Each operation sees a new Node runtime. Assertions run inside that process,
// returning only an exit code, never the record or a diagnostic containing it.
const adapterCheck = `
  const assert = require('node:assert/strict')
  const { macYouTubeStore } = require('./adapter.cjs')
  async function check() {
    const store = macYouTubeStore()
    assert.ok(store)
    const record = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
    switch (process.argv[1]) {
      case 'read': return assert.deepEqual(await store.read(), record)
      case 'write': return store.write(record)
      case 'delete': return store.delete()
      case 'reject-read': return assert.rejects(() => store.read())
      case 'reject-write': return assert.rejects(() => store.write(record))
      default: assert.fail()
    }
  }
  check().catch(() => { process.exitCode = 1 })
`
