// The formatting rules from .editorconfig, pinned so they can't drift back.
//
// .editorconfig states the style — LF, no trailing whitespace, a final newline,
// two-space indentation — but nothing enforces it: a file saved by an editor
// with the wrong settings, or a pasted block with a stray tab or a trailing
// space, slips through and only shows up as diff noise on the next change. CI
// runs this with the rest of the suite, on every platform, so a checkout with
// core.autocrlf=true is caught here too (a CR creeping back in is what
// .gitattributes's eol=lf exists to prevent; the one sure way to know it did
// its job is a test that would have noticed).
//
// Only the rules that are unambiguous from the tree itself are checked. Markdown
// is exempt from the trailing-whitespace rule (.editorconfig says so, and two
// spaces before a newline is a hard break there), and the check is line-based,
// not a parser, so it stays cheap and gives a line number a reader can open.
//
// The files are discovered from the tree rather than listed. A hardcoded list
// has two failures this file is meant to catch: a new file is quietly outside
// the rules, and the list is easy to write without the file that carries it.
// Walking the tree means a file is covered the moment it lands. Dot-directories
// are skipped: .git and .claude (worktrees of this repo, which would otherwise
// be scanned a second time under a different checkout) are not this tree's
// text; .github is scanned, because a workflow file that came back as CRLF is
// exactly what .gitattributes's eol=lf exists to prevent, and CI runs the suite
// on Windows.

import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = fileURLToPath(new URL(".", import.meta.url))
const root = join(here, "..")

const walk = (dir, ext, out = []) => {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    // The dot-directories that are scanned: CI's configuration is this
    // tree's text (a CRLF workflow file is a Windows problem the LF rule
    // exists for), while .git and .claude are not.
    if (entry.name === "node_modules") continue
    if (entry.name.startsWith(".") && entry.name !== ".github") continue
    const rel = dir ? `${dir}/${entry.name}` : entry.name
    if (entry.isDirectory()) walk(rel, ext, out)
    else if (entry.name.endsWith(ext)) out.push(rel)
  }
  return out
}

// text is every file a text rule in .editorconfig names: the JS and markdown
// the suite was the only place for, plus the JSON and YAML the metadata and CI
// configuration are written in. A CRLF workflow file is what .gitattributes's
// eol=lf exists to prevent, and it was outside every check.
const TEXT = [...walk("", ".mjs"), ...walk("", ".md"), ...walk("", ".json"), ...walk("", ".yml"), ...walk("", ".yaml")]
const JS = TEXT.filter((f) => f.endsWith(".mjs"))
const MD = TEXT.filter((f) => f.endsWith(".md"))

// The whole file set is read once. Every rule below looks at every file, so
// without this the tree is read four times over — and a run on a loaded
// machine spent 5.3 s on the JS pass alone, past Bun's five-second default and
// into a timeout that failed a test about newlines (2026-12-04).
const texts = new Map()
const read = (rel) => {
  if (!texts.has(rel)) texts.set(rel, readFileSync(join(root, rel), "utf8"))
  return texts.get(rel)
}
// A deadline that does not depend on the runner's default: Bun's is five
// seconds and Node's is none, and these ten tests wait on the disk, not on
// logic. Slack is for the machine, not for a slow rule.
const READING = { timeout: 30_000 }
// The suite is also reachable by the package's own aliases: `npm test` and
// `npm run test:tarball` run the same commands, and a guard that matched only
// the literal `node --test`/`scripts/tarball.mjs` text let a workflow run them
// without the offline flag or the tags (2026-12-20 review).
const PKG_SCRIPTS = (() => {
  try {
    return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts ?? {}
  } catch {
    return {}
  }
})()
const SUITE_SCRIPTS = Object.entries(PKG_SCRIPTS)
  .filter(([, cmd]) => /(?:^|\s)(?:node --test|bun test)(?:\s|$)|scripts\/tarball\.mjs/.test(cmd))
  .map(([name]) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
const SUITE_ALIAS = SUITE_SCRIPTS.length
  ? new RegExp(`(?:^|\\s)(?:npm(?:\\s+run)?|bun(?:\\s+run)?)\\s+(?:${SUITE_SCRIPTS.join("|")})(?=\\s|$)`)
  : null
const suiteCall = (body) =>
  /(?:^|\s)(?:node --test|bun test)(?:\s|$)|scripts\/tarball\.mjs/.test(body) || Boolean(SUITE_ALIAS && SUITE_ALIAS.test(body))

const sortedFiles = (files) => [...files].sort()

test("the tree walk finds the files it is meant to guard", READING, () => {
  // A discovery list that comes back empty or truncated makes every check
  // below pass without looking at anything — the same "denominator is zero,
  // call it ok" failure the runtime probes guard against. Pin the floor and
  // the files that must be in it, including this one.
  assert.ok(JS.length >= 6, `the walk found only ${JS.length} .mjs files`)
  for (const rel of ["index.mjs", "lib/internal.mjs", "lib/catalog.mjs", "scripts/catalog.mjs", "test/plugin.test.mjs", "test/style.test.mjs"]) {
    assert.ok(JS.includes(rel), `the walk missed ${rel}`)
  }
  assert.ok(MD.length >= 2, `the walk found only ${MD.length} .md files`)
  // The suite must pass from the npm tarball as much as from a checkout, so
  // the required set is only what ships: CONTRIBUTING.md stays out of the
  // package (it is developer-facing), and would make a tarball test red for no
  // reason even though the checkout walk still finds it.
  assert.ok(MD.includes("README.md") && MD.includes("CHANGELOG.md"), "the walk missed a documentation file")
  // JSON and YAML are covered where they exist: package.json ships, and the
  // tarball carries it. .github is a checkout's own (it is deliberately not
  // in `files`), so the CI configuration is required only where the
  // directory is there to walk — a tarball must not fail on a file it was
  // never meant to carry.
  assert.ok(TEXT.includes("package.json"), "the walk missed package.json")
  if (existsSync(join(root, ".github"))) {
    assert.ok(TEXT.some((f) => /^\.github\/workflows\/.+\.ya?ml$/.test(f)), "the walk missed the CI configuration")
  }
})

test("a test that lets a child run long allows itself more time", READING, () => {
  // Bun gives every test 5 s and Node gives none, so a test whose own budget is
  // missing does not get Node's patience on the runtime magpie actually runs:
  // the child is killed at the parent's limit and the failure names the child's
  // SIGTERM instead of the behaviour under test. That is exactly how the
  // release preflight test failed on a loaded machine, with a message that said
  // the opposite of what it asserts (2026-12-09 review).
  //
  // Line-based on purpose: the rule is about two numbers, and a parser for the
  // test files is more machinery than the rule is worth. A test's span runs
  // from its own `test(` line to the next one, so a neighbour's timeout cannot
  // be read as this one's.
  const num = (s) => Number(String(s).replace(/_/g, ""))
  const files = TEXT.filter((f) => f.startsWith("test/") && f.endsWith(".mjs"))
  const problems = []
  for (const f of files) {
    const source = readFileSync(join(root, f), "utf8")
    // `timeout: INSTALL_MS` is a real budget: resolve the numeric constants
    // the file defines so a named limit is held to the same rule as a literal.
    // An initializer is read as the expression it is, and one expression may
    // name another constant: the first cut captured only the leading number,
    // so `const KID_MS = 60 * 1000` read as 60 and a 30 s test that spawned a
    // 60 s child passed the rule that exists to fail it (2026-12-19 review).
    // A budget is a number, a name, or an expression over either: the first
    // cut accepted only digits and operators, so a legitimate
    // `const OWN_MS = KID_MS + 20_000` was filtered out and a test using it
    // was reported as stating an unreadable budget (2026-12-19 review).
    const NAME = /^[A-Za-z_$][\w$]*$/
    const TOKEN = /^[\d_]+$/
    const consts = new Map(
      [...source.matchAll(/(?:^|\s)const ([A-Za-z_$][\w$]*) = ([^;\n]+)/g)].map((m) => [m[1], m[2].trim()]),
    )
    const valueOf = (raw, seen = new Set()) => {
      const text = String(raw ?? "").trim()
      const parts = text.split(/\s*([-+*/])\s*/)
      if (parts.length % 2 === 0) return undefined
      const value = (part) => {
        const t = part.trim()
        if (TOKEN.test(t)) return num(t)
        if (NAME.test(t) && !seen.has(t) && consts.has(t)) {
          seen.add(t)
          const got = valueOf(consts.get(t), seen)
          seen.delete(t)
          return got
        }
        return undefined
      }
      let out = value(parts[0])
      if (out === undefined) return undefined
      for (let i = 1; i < parts.length - 1; i += 2) {
        const right = value(parts[i + 1])
        if (right === undefined) return undefined
        out = parts[i] === "*" ? out * right : parts[i] === "/" ? out / right : parts[i] === "-" ? out - right : out + right
      }
      return out
    }
    // A test spawns when its own body calls a spawner, and also when it calls
    // a helper whose body does: the browser tests call launch(), which starts
    // Chrome, and a guard that read only the literal spawn text skipped every
    // one of them (2026-12-20 review).
    const SPAWN = /\b(?:execFileSync|execFile|execSync|spawnSync|spawn)\s*\(/
    const fnBody = (at) => {
      const open = source.indexOf("{", at)
      if (open < 0) return ""
      let depth = 0
      for (let k = open; k < source.length; k++) {
        if (source[k] === "{") depth++
        else if (source[k] === "}" && --depth === 0) return source.slice(open, k + 1)
      }
      return source.slice(open)
    }
    const spawning = new Set()
    for (const m of source.matchAll(/(?:^|\s)(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
      const at = m.index + m[0].lastIndexOf("function")
      if (SPAWN.test(fnBody(at))) spawning.add(m[1])
    }
    for (const m of source.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\([^)]*\)\s*=>/g)) {
      if (SPAWN.test(fnBody(m.index + m[0].indexOf("=>")))) spawning.add(m[1])
    }
    const lines = source.split("\n")
    const starts = []
    lines.forEach((line, at) => {
      if (/^\s*test\(/.test(line)) starts.push(at)
    })
    for (let i = 0; i < starts.length; i++) {
      const from = starts[i]
      const to = i + 1 < starts.length ? starts[i + 1] : lines.length
      const span = lines.slice(from, to).join("\n")
      // Split at the callback start: what is before it is the declaration
      // (where this test's own budget lives), what is after it is the body
      // (where the child's does). A function-style test states no arrow, and
      // the first version skipped it entirely (2026-12-20 review).
      const bits = [span.indexOf("=>"), span.indexOf("function")].filter((n) => n >= 0)
      if (!bits.length) continue
      const at = Math.min(...bits)
      const heading = span.slice(0, at)
      const body = span.slice(at)
      const helper = [...spawning].find((name) => new RegExp(`\\b${name}\\s*\\(`).test(body))
      if (!SPAWN.test(body) && !helper) continue
      const own = /timeout:\s*([^\n,}]+)/.exec(heading)
      const kids = [...body.matchAll(/timeout:\s*([^\n,}]+)/g)].map((mm) => ({ raw: mm[1].trim(), value: valueOf(mm[1]) }))
      // Zero is "no limit" on Node, so it is not a budget that can speak — and
      // a child given no limit can outlast any test budget (2026-12-20
      // review).
      const unreadable = kids.filter((k) => k.value === undefined || Number.isNaN(k.value) || k.value <= 0)
      const readableKids = kids.filter((k) => k.value !== undefined && !Number.isNaN(k.value) && k.value > 0)
      // A spawn with no budget of its own is the worst case, not the exempt
      // one: the child may run until the platform's patience ends while the
      // test has already been given 5 s by Bun. So any test that spawns must
      // state its own budget, and if the child states a numeric one, the
      // test's must be larger still.
      const budget = own ? valueOf(own[1]) : null
      const child = readableKids.length ? Math.max(...readableKids.map((k) => k.value)) : null
      const unreadableOwn = own && (budget === undefined || Number.isNaN(budget))
      if (budget === null || budget <= 0 || unreadableOwn || (child !== null && budget <= child) || unreadable.length) {
        const why =
          budget === null
            ? `spawns a child with no readable budget of its own${own ? ` (${own[1].trim()})` : ""}`
            : budget <= 0
              ? `spawns a child and states a budget (${own[1].trim()}) that is no limit`
              : unreadableOwn
                ? `states a budget (${own[1].trim()}) this rule cannot read; a budget nobody can compare decides nothing`
                : unreadable.length
                  ? `states a child budget this rule cannot read (${unreadable.map((k) => k.raw).join(", ")})`
                  : `child ${child} vs test ${budget}`
        problems.push(`${f}:${from + 1} (${lines[from].slice(0, 48)}…) ${why}`)
      }
    }
  }
  assert.deepEqual(problems, [], "these tests can be killed by their own limit before the child answers")
})

test("every action a workflow uses is pinned to a commit", READING, (t) => {
  // A floating tag is a promise the upstream can rewrite: `@v4` moves when the
  // maintainer pushes a new commit to that tag, and a compromised action
  // repository is exactly how a workflow starts running someone else's code
  // with this repository's token. The workflows already pinned every action to
  // a full sha with the version in a trailing comment; the catalog check was
  // added with floating tags and broke that without anything noticing
  // (2026-12-08 review), which is why this is a test and not a habit.
  const files = [...walk("", ".yml"), ...walk("", ".yaml")].filter((f) => /^\.github\/workflows\//.test(f))
  if (files.length === 0) {
    t.skip("this tree ships no workflows (the packed package); the release machine is a checkout")
    return
  }
  let pinned = 0
  for (const f of files) {
    const text = readFileSync(join(root, f), "utf8")
    for (const [line] of text.matchAll(/^\s*-?\s*uses:\s*\S+.*$/gm)) {
      const ref = line.replace(/^\s*-?\s*uses:\s*/, "").split(/\s+/)[0]
      assert.match(ref, /^[^@\s]+@[0-9a-f]{40}$/, `${f}: ${ref} is not pinned to a commit (a tag can be moved under us)`)
      pinned++
    }
  }
  assert.ok(pinned > 0, "the workflows carry no `uses:` line; the parser or the files moved")
})

test("no workflow step is written in a form the guards cannot read", READING, (t) => {
  // The step parser reads one YAML spelling: a dash at six spaces, keys under
  // it. A flow-style step (`- { run: node --test }`) opens no step at all, so
  // its suite step escaped the offline, budget and fetch-depth rules. A
  // step-level `if:`/`continue-on-error:` can make a gate step not run while
  // the file still lists it. Reject both spellings instead of pretending to
  // read them (2026-12-20 review).
  const wfDir = join(root, ".github", "workflows")
  if (!existsSync(wfDir)) {
    t.skip("this is the packed package, not a checkout: the workflows live in the repository")
    return
  }
  const files = readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f))
  assert.ok(files.length > 0, "there are workflows to read")
  for (const f of files) {
    const text = readFileSync(join(wfDir, f), "utf8")
    assert.doesNotMatch(text, /^ {6}-\s*\{/m, `${f}: a flow-style step is not read by parseSteps`)
    assert.doesNotMatch(text, /^\s*steps:\s*\[/m, `${f}: a flow-style steps list is not read by parseSteps`)
    assert.doesNotMatch(text, /^ {8}(?:if|continue-on-error):/m, `${f}: a step-level condition is not read by parseSteps`)
  }
})

test("a tag is tested, and only the tag's digest job is conditional", READING, (t) => {
  // A tag is what a release publishes: the workflow has to run on it, and the
  // release-digest job has to be the one that is skipped everywhere else.
  // Losing either line leaves the release commit untested, or runs the digest
  // on a branch push with no artifact to read (2026-12-20 review).
  const wfDir = join(root, ".github", "workflows")
  if (!existsSync(wfDir)) {
    t.skip("this is the packed package, not a checkout: the workflows live in the repository")
    return
  }
  const file = readdirSync(wfDir).find((f) => /^test\.ya?ml$/.test(f))
  assert.ok(file, "test.yml is where the tag trigger lives")
  const text = readFileSync(join(wfDir, file), "utf8")
  const on = text.slice(0, text.indexOf("\njobs:"))
  assert.match(on, /\n {2}push:[\s\S]*?\n {4}tags:\s*\[[^\]]*["']?v\*["']?[^\]]*\]/, `${file}: push does not run on a release tag`)
  const at = text.indexOf("\n  release-digest:")
  assert.ok(at > 0, `${file}: the release-digest job moved`)
  const rest = text.slice(at + 1)
  const next = /\n  [A-Za-z_][A-Za-z0-9_-]*:/.exec(rest)
  const block = rest.slice(0, next ? next.index : undefined)
  assert.match(block, /\n {4}if:\s*startsWith\(github\.ref,\s*['"]refs\/tags\/v['"]\)/, `${file}: release-digest is not limited to a tag`)
})

test("the macOS job unpacks the darwin build before its suite", READING, (t) => {
  // The nine build-dependent tests skip without native/bin. Running the suite
  // before download-artifact left them skipped on the only runner that can
  // execute the darwin build; this pins the order that makes them run
  // (2026-12-20 review).
  const wfDir = join(root, ".github", "workflows")
  if (!existsSync(wfDir)) {
    t.skip("this is the packed package, not a checkout: the workflows live in the repository")
    return
  }
  const file = readdirSync(wfDir).find((f) => /^test\.ya?ml$/.test(f))
  assert.ok(file, "test.yml is where the macOS job lives")
  const text = readFileSync(join(wfDir, file), "utf8")
  const at = text.indexOf("\n  macos:")
  assert.ok(at > 0, `${file}: the macOS job moved`)
  const rest = text.slice(at + 1)
  const next = /\n  [A-Za-z_][A-Za-z0-9_-]*:/.exec(rest)
  const block = rest.slice(0, next ? next.index : undefined)
  const download = block.indexOf("actions/download-artifact@")
  const suite = block.search(/run: node --test/)
  assert.ok(download > 0, "the macOS job downloads no native build")
  assert.ok(suite > download, "the macOS job runs its suite before the darwin build is unpacked")
})

test("a job that unpacks a build restores its modes before a gate reads it", READING, (t) => {
  // upload-artifact and download-artifact carry bytes, not modes: a build that
  // was executable in the job that built it comes back read-only, and every
  // step that runs it then says something different from the machine that made
  // it — release-digest refuses the package, an install check cannot start the
  // proxy, and the suite silently skips the build-dependent tests again. The
  // tag's digest job went red on exactly that (2026-12-23 review), so the order
  // is pinned here rather than rediscovered on a runner.
  const wfDir = join(root, ".github", "workflows")
  if (!existsSync(wfDir)) {
    t.skip("this is the packed package, not a checkout: the workflows live in the repository")
    return
  }
  const file = readdirSync(wfDir).find((f) => /^test\.ya?ml$/.test(f))
  assert.ok(file, "test.yml is where the jobs live")
  const text = readFileSync(join(wfDir, file), "utf8")
  // Steps are read whole, in document order: the gate step that first went red
  // is written as `- name: sums` with `run: |` under it, which a line-level
  // search of the file misses — and a guard that misses the step it was written
  // for guards nothing.
  const stepsOf = (block) => {
    const out = []
    let cur = null
    for (const line of block.split("\n")) {
      // A comment is not part of the step it follows: the note about modes sits
      // between two steps, and read as the step's own text it would hide the
      // line the check is about.
      if (/^ *#/.test(line)) continue
      if (/^ {6}- /.test(line)) {
        cur = line
        out.push(cur)
        continue
      }
      if (cur === null) continue
      if (/^ {2}[A-Za-z_][A-Za-z0-9_-]*:$/.test(line)) {
        cur = null
        continue
      }
      out[out.length - 1] = cur + "\n" + line
      cur = out[out.length - 1]
    }
    return out
  }
  const gateRe = /run:[\s\S]*(?:node scripts\/(?:build-native|native-packages|release-digest|tarball|check-packed-install)\.mjs|node --test|bun test)/
  const jobRe = /^ {2}([A-Za-z_][A-Za-z0-9_-]*):$/gm
  let m
  let unpacked = 0
  while ((m = jobRe.exec(text))) {
    const rest = text.slice(m.index)
    const next = /\n {2}[A-Za-z_][A-Za-z0-9_-]*:/.exec(rest)
    const block = rest.slice(0, next ? next.index : undefined)
    const steps = stepsOf(block)
    const download = steps.findIndex((x) => /uses: actions\/download-artifact@/.test(x) && /name: native-bin/.test(x) && /^ {10}path: native\/bin[ \t]*$/m.test(x))
    if (download < 0) continue
    unpacked += 1
    const asked = steps.findIndex((x, i) => i > download && gateRe.test(x))
    if (asked < 0) continue
    const modes = steps.findIndex((x, i) => i > download && /run:[\s\S]*chmod \+x native\/bin/.test(x))
    assert.ok(modes >= 0, `${file}: the ${m[1]} job unpacks native/bin and runs a gate over it without restoring the exec modes first`)
    assert.ok(modes < asked, `${file}: the ${m[1]} job restores the modes only after a gate has read the build`)
  }
  assert.ok(unpacked >= 3, `${file}: only ${unpacked} job(s) unpack native/bin; this guard's anchors moved with the workflow`)
})

test("every JSON and YAML text file is LF, with no CR anywhere", READING, () => {
  const config = TEXT.filter((f) => /\.(json|ya?ml)$/.test(f))
  assert.ok(config.length > 0, "the walk found no JSON or YAML files")
  for (const rel of sortedFiles(config)) {
    const cr = read(rel).indexOf("\r")
    assert.equal(cr, -1, `${rel} has a CR; the repo is LF-only`)
  }
})

test("every JS file is LF, with no CR anywhere", READING, () => {
  for (const rel of sortedFiles(JS)) {
    const text = read(rel)
    const cr = text.indexOf("\r")
    assert.equal(cr, -1, `${rel} has a CR at byte ${cr} (line ${text.slice(0, cr).split("\n").length}); the repo is LF-only`)
  }
})

test("every JS file ends with a single newline", READING, () => {
  for (const rel of sortedFiles(JS)) {
    const text = read(rel)
    assert.ok(text.endsWith("\n"), `${rel} does not end with a newline`)
    assert.ok(!text.endsWith("\n\n"), `${rel} ends with more than one newline`)
  }
})

test("no JS file has trailing whitespace on a line", READING, () => {
  for (const rel of sortedFiles(JS)) {
    const lines = read(rel).split("\n")
    lines.forEach((line, i) => {
      assert.ok(!/[ \t]+$/.test(line), `${rel}:${i + 1} has trailing whitespace`)
    })
  }
})

test("no JS file indents with a tab", READING, () => {
  for (const rel of sortedFiles(JS)) {
    const lines = read(rel).split("\n")
    lines.forEach((line, i) => {
      assert.ok(!/^\t/.test(line), `${rel}:${i + 1} indents with a tab; the style is spaces`)
    })
  }
})

test("every indented JS line is a multiple of two spaces", READING, () => {
  // The floor is the style .editorconfig declares. A line that opens with an
  // odd number of spaces is a mis-indent an editor made, not a deliberate
  // alignment (continuations still land on an even column).
  for (const rel of sortedFiles(JS)) {
    const lines = read(rel).split("\n")
    lines.forEach((line, i) => {
      const m = /^( +)/.exec(line)
      if (!m) return
      assert.equal(m[1].length % 2, 0, `${rel}:${i + 1} indents by ${m[1].length} spaces, not a multiple of two`)
    })
  }
})

test("a dated CHANGELOG heading names a version that has a git tag", READING, (t) => {
  // 0.3.5 carried `## [0.3.5] - 2026-11-28` while no `v0.3.5` tag, release or
  // npm version existed: the file said a version shipped that nobody could
  // install. CONTRIBUTING states one direction of this rule ("a release that
  // ships a package with no CHANGELOG entry for its own version is a mistake
  // nobody catches later"); this is the mirror, and it is what would have
  // caught the heading a day before anyone noticed.
  //
  // The check is against git tags rather than a date format, because a wrong
  // date looks exactly like a right one. A shallow clone or a checkout without
  // tags cannot answer, and says so rather than passing silently.
  const text = read("CHANGELOG.md")
  // Every `## [version]` line must carry ` - <date|unreleased>`: an undated
  // one escaped both this check and the tag comparison below (2026-12-18
  // review).
  for (const line of text.split("\n").filter((l) => l.startsWith("## ["))) {
    if (line === "## [Unreleased]") continue
    assert.match(line, /^## \[[^\]]+\] - \S+$/, `CHANGELOG heading has no " - date": ${line}`)
  }
  const headings = [...text.matchAll(/^## \[([^\]]+)\] - (.+)$/gm)].map((m) => ({ version: m[1], date: m[2].trim() }))
  assert.ok(headings.length > 0, "the CHANGELOG has version headings")
  for (const h of headings) {
    assert.ok(
      /^\d{4}-\d{2}-\d{2}$/.test(h.date) || h.date === "unreleased",
      `[${h.version}] says "${h.date}", which is neither a date nor "unreleased"`,
    )
  }
  // package.json's version is the only one that may be marked unreleased
  const version = JSON.parse(read("package.json")).version
  for (const h of headings.filter((x) => x.date === "unreleased")) {
    assert.equal(h.version, version, `[${h.version}] is marked unreleased but package.json says ${version}`)
  }
  // Every dated heading has a tag. The tags are read from .git itself rather
  // than through `git tag`: a subprocess per suite run is a second of wall
  // clock, and Bun's own runner gave it a 5 s budget it blew through before the
  // test could even see the answer. A repo stores tags in one of two places —
  // packed-refs once they are packed, a file per tag until then — and both are
  // read here. A checkout that is a worktree has `.git` as a pointer file, so
  // the pointer is followed; a tarball has no `.git` at all and is skipped.
  const gitDir = (() => {
    const local = join(here, "..", ".git")
    // .git is a directory in a normal checkout and a pointer FILE in a
    // worktree. Reading a directory throws EISDIR, and treating that as "not a
    // repo" made this whole check a no-op the first time it was written — the
    // mutation that should have failed passed.
    try {
      if (statSync(local).isDirectory()) return local
      const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(local, "utf8"))
      // An absolute gitdir (git's default for a worktree) must not be joined
      // onto the checkout: that built /repo/private/tmp/... and the existsSync
      // below failed, turning the whole check into a silent no-op (2026-12-18
      // review). The tags themselves live in the common dir either way, so a
      // resolved pointer only helps when it actually holds them.
      if (!pointer) return null
      const raw = pointer[1].trim()
      const absolute = raw.startsWith("/") || /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith("\\\\")
      return absolute ? raw : join(here, "..", raw)
    } catch {
      return null
    }
  })()
  if (!gitDir || !existsSync(gitDir)) {
    t.skip("no readable .git here (a tarball or a bare worktree link); the release machine is a checkout")
    return
  }
  // A linked worktree's gitdir holds no tags of its own: the refs live in the
  // common dir its `commondir` file names, so read that too (2026-12-18 review).
  const common = (() => {
    try {
      const rel = readFileSync(join(gitDir, "commondir"), "utf8").trim()
      return rel ? resolve(gitDir, rel) : gitDir
    } catch {
      return gitDir
    }
  })()
  const named = []
  for (const dir of new Set([common, gitDir])) {
    try {
      for (const line of readFileSync(join(dir, "packed-refs"), "utf8").split("\n")) {
        const m = /^[0-9a-f]{40}\s+refs\/tags\/(.+)$/.exec(line.trim())
        if (m) named.push(m[1])
      }
    } catch {}
    try {
      for (const f of readdirSync(join(dir, "refs", "tags"))) named.push(f)
    } catch {}
  }
  const tagged = new Set(named.map((t) => t.replace(/^v/, "")))
  // A shallow clone carries no tags: `actions/checkout` fetches depth 1 unless
  // told otherwise, and this file cannot demand that of every checkout it runs
  // in. With no tags there is nothing to compare, and inventing a failure from
  // missing input would be the same mistake as passing on it — so the test
  // reports itself skipped, by name, and the release machine (a full clone)
  // still runs it. CI asks for tags explicitly (fetch-depth: 0 in every job
  // that runs the suite), so it runs there too.
  if (tagged.size === 0) {
    t.skip("this clone has no tags (shallow checkout); the release machine is a full clone")
    return
  }
  for (const h of headings.filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.date))) {
    assert.ok(tagged.has(h.version), `CHANGELOG says [${h.version}] was released on ${h.date}, but there is no v${h.version} tag`)
  }
  // ...and the other way: a version with a tag has a section of its own. One
  // exception is allowed and must be stated where the tag is: 0.2.2 shipped
  // before a README change landed, its release was deleted, and its section is
  // 0.2.3's (with a blockquote saying so). A tag nobody can find a section for
  // is the version CONTRIBUTING calls out as unrecoverable.
  const titled = new Set(headings.map((h) => h.version))
  // A blockquote is where this file records a version that shipped and then had
  // to be replaced: 0.2.2's tarball went out before a README change landed, its
  // GitHub release was deleted, and 0.2.3 carries the change. That version gets
  // no section of its own, which is only acceptable while the note saying so is
  // still there — the exemption is the note, not a list in this file.
  // The exemption is per note, not global: the blockquotes are read as
  // paragraphs, and a version is excused only when the SAME paragraph that
  // names it also says the release was deleted or superseded. A global join
  // let v0.2.2's note excuse v0.2.3 too, so deleting 0.2.3's whole section
  // left the check green (2026-12-18 review).
  const quotes = []
  for (const raw of text.split(/\n\s*\n/)) {
    const para = raw.trim()
    if (!para) continue
    if (!para.split("\n").every((line) => line.startsWith(">"))) continue
    quotes.push(para.split("\n").join(" "))
  }
  // ...and it is the version the note OPENS with that it excuses: the 0.2.2
  // note also names v0.2.3 as where the change ships, so matching any mention
  // let that same note excuse 0.2.3 as well (2026-12-18 review).
  const excusedSet = new Set()
  for (const q of quotes) {
    if (!/deleted|supersed|pulled/i.test(q)) continue
    const first = /\bv?(\d+\.\d+\.\d+)\b/.exec(q)
    if (first) excusedSet.add(first[1])
  }
  const excused = (v) => excusedSet.has(v)
  for (const v of tagged) {
    if (titled.has(v) || excused(v)) continue
    assert.fail(`v${v} has a tag but no CHANGELOG section; a version that shipped needs one, and a replaced one needs a blockquote saying so`)
  }
})

test("the markdown files are LF and end with one newline", READING, () => {
  for (const rel of sortedFiles(MD)) {
    const text = read(rel)
    assert.equal(text.indexOf("\r"), -1, `${rel} has a CR; the repo is LF-only`)
    assert.ok(text.endsWith("\n") && !text.endsWith("\n\n"), `${rel} must end with exactly one newline`)
  }
})

test("every script is wired into something that runs it", READING, (t) => {
  // A script nothing calls is a check nobody runs: `catalog.mjs --check` sat
  // in this tree, correct and answering honestly, while the catalog it guards
  // fell four records behind the vendor — including a context window at twice
  // its real size (2026-12-02 review). This asks the question for every script
  // at once: package.json, a workflow, or CONTRIBUTING has to name it.
  //
  // CONTRIBUTING counts because one check cannot be automated — the vendor
  // token it needs is a person's — and the release sequence is where it lives.
  // The whole file is read: the sequence blocks are prose-adjacent enough
  // that scoping to one fence would reject a real call written beside them.
  const root = join(here, "..")
  // The repository, not the published package: `files` ships four of these
  // scripts and no CONTRIBUTING or workflows, so the question cannot be asked
  // of the tarball — and the tarball gate runs this same file.
  if (!existsSync(join(root, "CONTRIBUTING.md")) || !existsSync(join(root, ".github", "workflows"))) {
    t.skip("this is the packed package, not a checkout: the wiring lives in the repository")
    return
  }
  const scripts = readdirSync(join(root, "scripts")).filter((f) => f.endsWith(".mjs"))
  assert.ok(scripts.length > 0, "there are scripts to check")
  const pkgJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const pkgScripts = Object.values(pkgJson.scripts ?? {}).join("\n")
  // Workflow `run:` lines are where a job actually calls a script; scanning
  // whole files counted a comment or prose mention as wiring, which is how a
  // script nobody runs could stay green (2026-12-18 review). CONTRIBUTING is
  // still read whole: one check cannot be automated — the vendor token it
  // needs is a person's — and its release block is the documented wiring.
  // Collect whole steps that contain a `run:` key (inline or block), so a
  // comment or prose mention of a script is not read as wiring. A named step
  // has `- name:` at six spaces and its `run:` lower down.
  // What a job *runs* is where wiring lives. A step's title, a YAML comment
  // and a sentence of prose are descriptions of a command, not calls: a step
  // named `run scripts/orphan-probe.mjs someday` whose body was `echo hi`
  // passed this guard, and so did the same script named only in a sentence
  // (2026-12-19 review; the comment case was 2026-12-18's).
  const executed = (body) =>
    body
      .split("\n")
      .map((line) => line.replace(/#.*$/, ""))
      .filter((line) => !/^\s*(?:echo|printf)\b/.test(line))
      .join("\n")
  const workflows = readdirSync(join(root, ".github", "workflows"))
    .flatMap((f) => parseSteps(readFileSync(join(root, ".github", "workflows", f), "utf8")))
    .map((step) => executed(runBody(step)))
    .join("\n")
  // CONTRIBUTING still counts — one check cannot be automated, the vendor
  // token it needs is a person's, and the release sequence is where it lives —
  // but only its fenced blocks: those are the commands a person pastes, while
  // a mention in running prose describes rather than runs.
  const contributing = (readFileSync(join(root, "CONTRIBUTING.md"), "utf8").match(/^```[^\n]*\n[\s\S]*?^```/gm) ?? [])
    .map(executed)
    .join("\n")
  const unwired = scripts.filter((name) => {
    // a path, so `catalog.mjs` in a sentence about the file does not count as
    // running it: the call site is what has to name it
    const call = `scripts/${name}`
    return !pkgScripts.includes(call) && !workflows.includes(call) && !contributing.includes(call)
  })
  assert.deepEqual(unwired, [], `these scripts are referenced nowhere: ${unwired.join(", ")}`)
})

// parseSteps splits a job block into its steps: a dash at six spaces opens
// one, and the lines under it belong to it. Comments are dropped — a
// commented-out call is not a call — and a step "runs" when it has a `run:`
// key, inline (`- run: cmd`) or as a block (`- name: …` + `run: |`). The
// budget test, the suite-step rules and the script-wiring test all ask the
// same question of the same shape, so they read it through here.
//
// YAML lets that dash carry the key (`- run: cmd`), carry nothing (`-` alone,
// with the keys indented under it), or be followed by more than one space.
// The first cut matched only `- ` with exactly one space, so `-  run: node
// --test` opened no step at all and every rule that reads a step (its budget,
// its offline flag, the script it runs) was skipped for it; a named step with
// a block body escaped the same way, because only `- run:` on the step's own
// line counted (2026-12-19 review, measured by rewriting the `test` job's
// step to `- name: …` + `run: |` with its CODAR_OFFLINE deleted and
// fetch-depth: 1: 16/16 still passed).
const STEP_START = /^ {6}-(?:\s|$)/
const STEP_RUN = /^ {6}-\s+run:|^ {8}run:/
const parseSteps = (block) => {
  const lines = block.split("\n")
  const starts = []
  lines.forEach((l, i) => { if (STEP_START.test(l)) starts.push(i) })
  return starts.map((from, k) => {
    const to = k + 1 < starts.length ? starts[k + 1] : lines.length
    const raw = lines.slice(from, to).filter((l) => !/^\s*#/.test(l))
    // The title is the step's own name, or its inline command. A step that
    // opens with a bare dash names itself on the next line.
    const key = raw.map((l) => /^ {6}-\s*(?:run|name):\s*(.*)$/.exec(l) ?? /^ {8}(?:run|name):\s*(.*)$/.exec(l)).find(Boolean)
    const title = (key?.[1] ?? raw[0]?.replace(/^ {6}-\s*/, "") ?? "?").trim() || "?"
    return {
      title,
      lines: raw,
      text: raw.join("\n"),
      runs: raw.some((l) => STEP_RUN.test(l)),
    }
  })
}

// runBody is the command text of one step — the inline argument or the block
// under `run: |`, up to the next key at the step's own indent. A step's title
// and a YAML comment are prose about a command, and counting them as wiring
// is how a script nothing calls stayed green (2026-12-19 review: a step named
// `run scripts/orphan-probe.mjs someday` whose run body was `echo hi` passed
// the wiring guard).
const runBody = (step) => {
  const at = step.lines.findIndex((l) => STEP_RUN.test(l))
  if (at < 0) return ""
  const head = /^ {6}-\s+run:(.*)$/.exec(step.lines[at]) ?? /^ {8}run:(.*)$/.exec(step.lines[at])
  const said = (head?.[1] ?? "").trim()
  if (!/^[|>][-+]?\s*$/.test(said)) return said
  const body = []
  for (const line of step.lines.slice(at + 1)) {
    if (/^\s*$/.test(line)) continue
    // the block's lines are indented past the `run:` key itself
    if (!/^ {10,}\S/.test(line)) break
    body.push(line.trim())
  }
  return body.join("\n")
}

test("every CI job has a budget, and the step's is the one that speaks", async (t) => {
  // A `bun (macos-latest)` job here has twice been cancelled with **zero
  // steps** and no log (runs 50034871748 and 50263533166, 2026-12-17 and
  // 2026-12-18), and the annotations name the cause: "The job was not
  // acquired by Runner of type hosted even after multiple attempts". That is
  // GitHub giving up on the runner about 15 minutes after the job is queued,
  // and it is not something a budget here can prevent — the same file
  // cancelled at 15m02s with a 15-minute budget and at 15m01s with a
  // 45-minute one. The answer is `gh run rerun --failed`.
  //
  // What this does pin is the relation between the numbers that bound the
  // work: every job carries a budget above the sum of its steps', and every
  // step that runs a process carries one of its own, because a step that
  // times out *fails* and keeps its log, where a cancelled job has nothing
  // to read. The suite steps are not the only ones that can hang — the gate
  // and build steps can too — so every `run:` step is checked, not only the
  // ones matching a test command. An earlier version required 30 minutes of
  // room on a macOS job on the theory that the budget covered the queue; the
  // A/B above falsified that, so the rule went rather than staying as a
  // number nothing supports.
  const wfDir = join(root, ".github", "workflows")
  if (!existsSync(wfDir)) {
    t.skip("this is the packed package, not a checkout: the workflows live in the repository")
    return
  }
  const wfFiles = readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f))
  assert.ok(wfFiles.length >= 2, `expected the workflow files, found ${wfFiles.join(", ") || "none"}`)
  let seenJobs = 0
  for (const wfFile of wfFiles) {
    const text = readFileSync(join(wfDir, wfFile), "utf8")
    const scope = text.slice(text.indexOf("\njobs:"))
    const blocks = scope.split(/^ {2}(?=[A-Za-z_][A-Za-z0-9_-]*:$)/m).slice(1)
    assert.ok(blocks.length >= 1, `${wfFile} parsed into no jobs`)
    for (const block of blocks) {
      seenJobs++
      const name = `${wfFile}:${/^([A-Za-z_][A-Za-z0-9_-]*):/m.exec(block)?.[1] ?? "?"}`
      const job = / {4}timeout-minutes: (\d+)/.exec(block)?.[1]
      assert.ok(job, `${name} has no timeout-minutes: a job with no budget hangs to the platform default`)
      const jobSteps = parseSteps(block)
      const steps = [...block.matchAll(/ {6,}timeout-minutes: (\d+)/g)].map((m) => Number(m[1]))
      // A step that runs a process (`run:` inline or as a block, named or not)
      // must carry its own budget: without one it burns the whole job and dies
      // as a cancellation instead of a failure with a log. `uses:` steps are
      // the actions themselves and are not this rule's subject.
      for (const step of jobSteps) {
        if (!step.runs) continue
        assert.ok(step.lines.some((l) => /^ {8}timeout-minutes: \d+$/.test(l)), `the step \`${step.title.slice(0, 48)}\` runs a process with no timeout-minutes of its own`)
      }
      for (const step of steps) {
        assert.ok(Number(job) > step, `${name}'s job budget (${job}) is not above its step budget (${step}): the step's limit could never speak`)
      }
      // Two timed steps in one job can together outlast a job budget that is
      // larger than either: windows had 12 + 12 inside 15, so the second
      // suite step died as a cancellation before its own limit could speak
      // (2026-12-18 review). The job must outlast the sum of its budgets.
      assert.ok(Number(job) > steps.reduce((a, b) => a + b, 0), `${name}'s job budget (${job}) is not above the sum of its step budgets (${steps.reduce((a, b) => a + b, 0)}): a slow first step can leave the second cancelled`)
      // A job that runs the suite also runs the CHANGELOG's tag check, which
      // silently skips when the checkout has no tags. actions/checkout
      // defaults to depth 1, and only the node and bun jobs used to ask for
      // the tags: windows and macos ran the same suite with the check off
      // (2026-12-18 review). Both the checkout and the run live in this
      // block, so ask here.
      // The suite run *in the checkout* (`node --test`, `bun test`) is the one
      // the tag check needs: `scripts/tarball.mjs` runs its suite inside the
      // unpacked package, which has no `.git` at all, so fetching tags there
      // would change nothing (the wording in CONTRIBUTING says which is which).
      // The tarball's suite runs inside the unpacked package, which has no
      // .git: fetching tags there changes nothing, so only a checkout suite
      // needs them. `npm test` is a checkout suite; `test:tarball` is not.
      const checkoutSuite = jobSteps.filter(
        (step) => step.runs && suiteCall(runBody(step)) && !/scripts\/tarball\.mjs|test:tarball/.test(runBody(step)),
      )
      if (checkoutSuite.length) {
        // The setting on the checkout step itself, not anywhere in the job:
        // the guard used to search the whole block for the spelling, so a
        // commented-out `# fetch-depth: 0` beside a depth-1 checkout satisfied
        // it and the CHANGELOG's tag check skipped in CI (2026-12-19 review).
        // parseSteps drops comment lines, so what is left is what runs.
        const checkouts = jobSteps.filter((step) => step.lines.some((l) => /uses:\s*actions\/checkout@/.test(l)))
        assert.ok(checkouts.length, `${name} runs the suite but has no checkout step to ask for the tags`)
        for (const checkout of checkouts) {
          assert.ok(checkout.lines.some((l) => /^\s*fetch-depth:\s*["']?0["']?\s*(#.*)?$/.test(l)), `${name} runs the suite but its checkout does not fetch tags, so the CHANGELOG check skips there`)
        }
      }
      for (const step of jobSteps) {
        if (!step.runs) continue
        if (!suiteCall(runBody(step))) continue
        // the step's own lines, not a window that can reach into the next one
        assert.ok(/CODAR_OFFLINE:\s*["']?1/.test(step.text), `${name}'s step \`${step.title.slice(0, 48)}\` does not set CODAR_OFFLINE=1; a live registry test runs in CI`)
      }
    }
  }
  assert.ok(seenJobs >= 6, `the workflows parsed into ${seenJobs} jobs in total`)
})

test("the release chain's own suite runs are offline", READING, () => {
  // `prepublishOnly` is the last gate before `npm publish`, and it runs the packed
  // suite through `scripts/tarball.mjs`. Unprefixed, that run asks the npm registry
  // whether the platform packages are taken: measured 2026-12-25, an online run on a
  // loaded machine failed the publish chain on a registry socket error, and 2026-12-25
  // saw the same reads time out against a listening-but-deaf registry. The suite's
  // answer about a third party is a skip, not a red, so the release should never hang
  // on it — which needs the environment variable, not just the skip list. CI sets it
  // per step (the guard above); nothing pinned the local chain until now.
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const scripts = pkg.scripts ?? {}
  // Only the packed runs: `npm test` is the developer's own command, and the suite
  // decides per test whether a read may go out (AGENTS.md tells people to pass the
  // variable). A packed run is different — it is a *step of the release*, and its inner
  // suite is not the thing under test there.
  const runsSuite = (cmd) => /scripts[\/]tarball\.mjs/.test(cmd)
  const seen = []
  for (const [name, cmd] of Object.entries(scripts)) {
    for (const part of String(cmd).split("&&")) {
      if (!runsSuite(part)) continue
      seen.push(name)
      assert.ok(/CODAR_OFFLINE=1(\s|$)/.test(part.trim()), `package.json's \`${name}\` runs the suite without CODAR_OFFLINE=1: ${part.trim().slice(0, 90)}`)
    }
  }
  for (const must of ["prepublishOnly", "test:tarball"]) {
    assert.ok(seen.includes(must), `\`${must}\` no longer runs the packed suite, so this guard is looking at the wrong thing`)
  }
})

test("the CI suite steps name every suite file", READING, (t) => {
  // A suite command with no files discovers the suite, and discovering nothing
  // is green: measured, `node --test` on a tree with no test files prints
  // `tests 0` and exits 0, and a glob that matches nothing does the same
  // (2026-12-23 review). One suite file renamed is the same hole from the other
  // side: both runtimes quietly run five of six. So every checkout suite step
  // names every file, and this guard is what keeps the lists from drifting
  // behind the directory.
  const wfDir = join(root, ".github", "workflows")
  const onDisk = readdirSync(join(root, "test")).filter((f) => f.endsWith(".test.mjs")).sort()
  assert.ok(onDisk.length >= 6, `the suite directory holds only ${onDisk.length} test files; the discovery moved`)
  const named = (text) => [...text.matchAll(/test\/([\w.-]+\.test\.mjs)/g)].map((m) => m[1]).sort()
  if (!existsSync(wfDir)) {
    // Bun's t.skip ends the body where node's only announces it, so a guard
    // that skips has to return: the packed run of the suite reaches here with
    // no workflows to read and would otherwise fail on its own skip (2026-12-23
    // review, the same shape the conclusion guard a few tests below keeps).
    t.skip("this is the packed package, not a checkout: the CI steps live in the repository")
    return
  }
  const rows = [["package.json's test script", read("package.json").match(/"test":\s*"([^"]*)"/)?.[1] ?? ""]]
  for (const file of readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f))) {
    for (const line of read(join(".github/workflows", file)).split("\n")) {
      const at = /(?:^|\s)-\s+run:\s*(node --test|bun test)(.*)$/.exec(line)
      if (!at) continue
      rows.push([`${file}: ${at[1].trim()}`, at[2]])
    }
  }
  assert.ok(rows.length >= 2, `found no suite step to read (${rows.map((r) => r[0]).join("; ")})`)
  for (const [where, text] of rows) {
    assert.ok(text.trim().length > 0, `${where} runs the suite with no files: a discovery that finds nothing exits 0`)
    assert.deepEqual(named(text), onDisk, `${where} does not name every suite file`)
  }
  // and the packed gate runs the same list it copies in
  const packed = /export const suiteFiles = \[([\s\S]*?)\n\]/.exec(read("scripts/tarball.mjs"))
  assert.ok(packed, "scripts/tarball.mjs no longer exports the suite list this guard compares")
  assert.deepEqual([...packed[1].matchAll(/test\/([\w.-]+\.test\.mjs)/g)].map((m) => m[1]).sort(), onDisk, "the packed suite is not the checkout suite")
})

test("the one required check reads every job, and lets only the tag job be skipped", { timeout: 30000 }, async (t) => {
  // The conclusion job is the single status a branch rule can require, so a job
  // it does not list is a gate nobody requires (2026-12-13 review). Parsed out
  // of the workflow text rather than a YAML library: this repository has no
  // runtime dependencies, and the shape here is two lines deep.
  // A packed tarball ships no .github/, and the gate runs this file inside one:
  // the same guard the script-wiring test uses a few tests above.
  const wfDir = join(root, ".github", "workflows")
  if (!existsSync(wfDir)) {
    t.skip("this is the packed package, not a checkout: the workflows live in the repository")
    return
  }
  const text = readdirSync(wfDir)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => readFileSync(join(wfDir, f), "utf8"))
    .find((t) => /^ {2}conclusion:$/m.test(t))
  assert.ok(text, "a workflow has the conclusion job this is about")
  // Only the jobs block: `on:` also has two-space keys (push, schedule), and
  // the first version of this counted them as jobs.
  // `jobs:` is the last top-level key in this file, so slicing from it keeps
  // the `on:` block's two-space keys (push, schedule) out of the list.
  const scope = text.slice(text.indexOf("\njobs:"))
  const jobs = [...scope.matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_-]*):$/gm)].map((m) => m[1])
  assert.ok(jobs.includes("conclusion"), "the workflow has the job this is about")
  const at = text.indexOf("\n  conclusion:")
  assert.ok(at > 0, "and it is where this reads it")
  const needs = /needs: \[([^\]]+)\]/.exec(text.slice(at))?.[1] ?? ""
  const listed = needs.split(",").map((x) => x.trim())
  for (const job of jobs) {
    if (job === "conclusion") continue
    assert.ok(listed.includes(job), `${job} is not in conclusion.needs, so nothing requires it`)
  }
  // and "skipped" is green only for the job that is meant to skip
  const step = text.slice(text.indexOf("every job that was asked to run"))
  // and "skipped" is green only for the job that is meant to skip — asked of
  // the step itself, not of its text: this check is the one status a branch
  // rule can require, and inverting its filter or dropping the guard left the
  // words in place and the test green (2026-12-15 review).
  const script = /node -e '([\s\S]*?)\n {10}'/.exec(step)?.[1]
  assert.ok(script && script.includes("process.env.RESULTS") && script.includes("JSON.parse("), "the step carries the program this test runs")
  // The env binding is the one thing the script text cannot prove: a renamed
  // `RESULTS:` key left the program reading nothing and exiting green (2026-12-18
  // review), and `if: always()` is what makes the check run at all when a
  // needed job fails. Both are asserted, and an empty input must fail.
  // conclusion is the last job in the file, so its block runs to the end.
  const jobText = text.slice(text.indexOf("\n  conclusion:"))
  assert.ok(/\bif: always\(\)/.test(jobText), "conclusion does not run when a needed job fails without `if: always()`")
  assert.ok(/\n\s*RESULTS:\s*\$\{\{\s*toJSON\(needs\)\s*\}\}/.test(jobText), "conclusion's step does not bind RESULTS; the script would read nothing")
  const runs = (results, ref) => {
    const env = results === "" ? { ...process.env, RESULTS: "" } : { ...process.env, RESULTS: JSON.stringify(results) }
    // GITHUB_REF is what tells the step whether a digest job was asked to run
    // at all: on a tag its absence is a refusal, on a branch it is the skip the
    // job's `if:` means (2026-12-22 review)
    if (ref !== undefined) env.GITHUB_REF = ref
    const out = spawnSync(process.execPath, ["-e", script], { env, encoding: "utf8" })
    return { status: out.status, said: `${out.stdout}${out.stderr}` }
  }
  assert.notEqual(runs("").status, 0, "an empty needs result was read as green")
  assert.notEqual(runs({}).status, 0, "an empty needs object was read as green")
  const green = Object.fromEntries(jobs.filter((j) => j !== "conclusion").map((j) => [j, { result: j === "release-digest" ? "skipped" : "success" }]))
  assert.equal(runs(green, "refs/heads/main").status, 0, "an all-green branch run with the tag job skipped was refused")
  // the same table on a tag: the digest job runs there, and a `skipped` is the
  // condition having stopped matching — the release would go out with no
  // digests and a green check beside it (2026-12-22 review)
  const tagged = runs({ ...green, test: { result: "success" } }, "refs/tags/v0.3.5")
  assert.notEqual(tagged.status, 0, "a tag run whose digest job was skipped read as green")
  assert.match(tagged.said, /release-digest skipped/, "and it names the job that did not run")
  const complete = runs({ ...green, "release-digest": { result: "success" } }, "refs/tags/v0.3.5")
  assert.equal(complete.status, 0, "a tag run with the digest job green is green")
  const failed = runs({ ...green, test: { result: "failure" } })
  assert.notEqual(failed.status, 0, "a failed job was not caught")
  assert.match(failed.said, /test failure/, "and the step names it")
  assert.notEqual(runs({ ...green, macos: { result: "cancelled" } }).status, 0, "a cancelled job was not caught")
  assert.notEqual(runs({ ...green, windows: { result: "skipped" } }).status, 0, "a job that did not run was read as green")
  // A ref the program cannot place is not a branch: only refs/heads/ and
  // refs/pull/ name a branch run, and anything else — an empty value, an
  // unexpected ref shape — is held to the tag's stricter rule rather than the
  // branch's looser one (2026-12-22 re-review).
  assert.notEqual(runs(green, "refs/unknown/whatever").status, 0, "an unrecognised ref was read as a branch")
  assert.notEqual(runs(green, "").status, 0, "a missing ref was read as a branch")
  // The cases that depend on the ref name their own (the branch and tag cases
  // above); the rest fail on a job's result whatever the ref is, and the local
  // environment's own GITHUB_REF cannot turn them green (2026-12-22 review).
})

test("the CHANGELOG is one unreleased section, not two", READING, () => {
  // CONTRIBUTING's rule with a test behind it: this tree reached 0.3.5 twice,
  // because a release commit decided the version without tagging it and left a
  // dated-looking section beside a filling [Unreleased] one. Following the
  // rename-the-heading step then produces two `## [0.3.5]` sections, or dates
  // one and drops the other half while its code ships. One section may hold
  // undated entries; the other must be empty.
  const lines = read("CHANGELOG.md").split("\n")
  const sections = []
  lines.forEach((l, i) => {
    const m = /^## \[(.+?)\](?:\s+-\s+(.+))?$/.exec(l)
    if (m) sections.push({ version: m[1], date: (m[2] ?? "").trim(), line: i })
  })
  for (let k = 0; k < sections.length; k++) {
    const next = k + 1 < sections.length ? sections[k + 1].line : lines.length
    sections[k].entries = lines.slice(sections[k].line + 1, next).filter((l) => /^- /.test(l)).length
  }
  const filled = sections.filter((h) => !/^\d{4}-\d{2}-\d{2}$/.test(h.date) && h.entries > 0)
  assert.ok(filled.length <= 1, `CHANGELOG.md holds ${filled.length} undated sections with entries (${filled.map((h) => `[${h.version}]`).join(", ")}); merge them into one before a release`)
})

test("a link from one document to another lands on a real heading", READING, (t) => {
  // These files cross-reference each other by anchor (the README points at
  // CONTRIBUTING's proxy section, CONTRIBUTING back at the README's Notes).
  // A renamed heading leaves the sentence intact and the link pointing at
  // nothing, which is the failure this tree already met once with a compare
  // link that 404ed. Anchors are computed the way GitHub computes them.
  // The packed package ships README as the npm landing page but not
  // CONTRIBUTING, so the links it carries have no target here: this is a
  // repository check, like the script-wiring one above.
  if (!existsSync(join(root, "CONTRIBUTING.md"))) {
    t.skip("this is the packed package, not a checkout: the cross-document links live in the repository")
    return
  }
  // Every markdown file this tree carries: a link into a document outside the
  // five the front page names is still a link that can rot (2026-12-19
  // review: the old file group was `[\w.-]+\.md`, so `docs/probe.md#title`
  // matched nothing and was skipped unexamined).
  const files = MD
  // GitHub's anchor: lowercase, punctuation drops out (a `&` leaves the two
  // spaces around it, and each space becomes its own hyphen — `A & B` is
  // `a--b`), spaces to hyphens, and a repeated heading gains -1, -2. The
  // earlier version collapsed runs of spaces and dropped `&` outright, so it
  // computed `a-b` for a heading whose real anchor is `a--b`, and it had no
  // repeated-heading case at all: a link to the duplicate heading was refused
  // (2026-12-19 review). Close enough to GitHub's slugger that a renamed
  // heading cannot hide behind an anchor the parser would never compute.
  const anchor = (heading) =>
    heading
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, "")
      .replace(/ /g, "-")
  // Every heading level a page can have (h1 through h6), and a repeated slug
  // counted the way GitHub counts it.
  const targets = {}
  for (const rel of files) {
    if (!existsSync(join(root, rel))) continue
    const counts = new Map()
    const set = new Set()
    // A `## Heading` inside a fenced block is code, not a heading: counted as
    // one it invented an anchor GitHub never makes, and a link to that
    // invented `#collision-1` passed (2026-12-19 review).
    let fence = null
    for (const line of read(rel).split("\n")) {
      const mark = /^\s*(```|~~~)/.exec(line)
      if (mark) {
        if (!fence) fence = mark[1]
        else if (fence === mark[1]) fence = null
        continue
      }
      if (fence) continue
      const head = /^#{1,6} (.*)$/.exec(line)
      if (!head) continue
      const base = anchor(head[1])
      const seen = counts.get(base) ?? 0
      counts.set(base, seen + 1)
      set.add(seen === 0 ? base : `${base}-${seen}`)
    }
    targets[rel] = set
  }
  let checked = 0
  for (const rel of Object.keys(targets)) {
    // An optional title after the url is part of the link: the first pattern
    // stopped at the space before it, so `[p](docs/probe.md#nope "title")`
    // never matched and the broken anchor went unexamined (2026-12-19 review).
    for (const m of read(rel).matchAll(/\[([^\]]*)\]\(([^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g)) {
      const href = m[2]
      const hashAt = href.indexOf("#")
      if (hashAt < 0) continue
      let file = href.slice(0, hashAt)
      // The cross-references in this tree are written as absolute GitHub URLs
      // (`…/blob/main/CONTRIBUTING.md#heading`) because they are read on npm
      // too, where CONTRIBUTING is not shipped. Those point into this same
      // repository, so their fragment is checked against the local copy; a
      // link to another host's page is not this tree's anchor to check.
      if (/^[a-z][a-z0-9+.-]*:/i.test(file) || file.startsWith("//")) {
        const own = /^https:\/\/github\.com\/MisonL\/magpie-plugin-codar\/blob\/[^/]+\/(.+)$/.exec(file)
        if (!own) continue
        file = own[1]
      }
      const where = (file || rel).replace(/^\.\//, "")
      const target = targets[where]
      if (!target) {
        // A link into a markdown document this tree does not carry is a dead
        // link, not an untested one: it used to be skipped in silence, so
        // `[gone](docs/missing.md#no-such-heading)` passed (2026-12-19 review).
        assert.ok(!/\.md$/i.test(where), `${rel} links to ${where}, a markdown file this tree does not carry`)
        continue
      }
      checked++
      const hash = href.slice(hashAt + 1)
      assert.ok(target.has(hash), `${rel} links to ${file ? `${file}#` : ""}${hash}, which is not a heading there`)
    }
  }
  assert.ok(checked > 0, "no cross-document link was checked; the parser or the files moved")
})

test("the catalog drift gate runs on a weekly schedule", { timeout: 30000 }, async (t) => {
  // Nothing read this workflow's trigger: the cron could be deleted, turned
  // into every minute, or left pointing at a day that never comes, and every
  // test stayed green — while the schedule is the only thing that notices the
  // bundled catalog drifting from the vendor's (2026-12-19 review). The
  // pending measurement in AGENTS.md is about whether the trigger fires at
  // all; this test holds the file's own shape, which no run can prove.
  //
  // The trigger is the `on:` mapping and nothing else. The file cannot be
  // grepped for the words "schedule" and "cron": a job's env may carry them,
  // and a workflow with no schedule trigger at all would pass such a gate
  // (2026-12-20 review). The mapping may be a block or a flow style, and the
  // key may be quoted.
  const file = join(root, ".github", "workflows", "catalog.yml")
  if (!existsSync(file)) {
    t.skip("this is the packed package, not a checkout: the workflows live in the repository")
    return
  }
  const text = readFileSync(file, "utf8")
  // Comments are not triggers.
  const lines = text.split("\n").filter((l) => !/^\s*#/.test(l))
  const triggerOf = () => {
    const at = lines.findIndex((l) => /^["']?on["']?:/.test(l))
    if (at < 0) return ""
    const head = lines[at]
    const value = head.slice(head.indexOf(":") + 1).trim()
    if (value.startsWith("{") || value.startsWith("[")) {
      // a flow mapping, over one line or several
      let depth = 0
      let said = ""
      for (let i = at; i < lines.length; i++) {
        for (const ch of i === at ? value : lines[i]) {
          if (ch === "{" || ch === "[") depth++
          else if (ch === "}" || ch === "]") depth--
          said += ch
          if (depth <= 0) break
        }
        if (depth <= 0) break
      }
      return said
    }
    const block = []
    for (const line of lines.slice(at + 1)) {
      if (/^[A-Za-z_][A-Za-z0-9_-]*:/.test(line)) break
      block.push(line)
    }
    return block.join("\n")
  }
  const trigger = triggerOf()
  assert.match(trigger, /schedule\s*:/, "catalog.yml schedules nothing: the weekly drift gate never fires")
  // Every cron the schedule states, not the first: GitHub fires the workflow
  // on every entry of the list, so a second, daily entry beside a weekly one
  // ran the check every day while the gate read only the first (2026-12-20
  // review).
  const crons = []
  const cronAt = /cron:\s*/g
  for (let hit = cronAt.exec(trigger); hit; hit = cronAt.exec(trigger)) {
    const rest = trigger.slice(hit.index + hit[0].length)
    if (rest.startsWith("\"") || rest.startsWith("'")) {
      const end = rest.indexOf(rest[0], 1)
      if (end > 0) {
        crons.push(rest.slice(1, end))
        cronAt.lastIndex = hit.index + hit[0].length + end + 1
        continue
      }
    }
    // an unquoted value runs to the end of its line (a plain YAML scalar)
    const said = rest.split("\n")[0].split("#")[0].replace(/[}\]].*$/, "").trim()
    if (said) {
      crons.push(said)
      cronAt.lastIndex = hit.index + hit[0].length + said.length
    }
  }
  assert.ok(crons.length > 0, "the schedule states no cron")
  for (const cron of crons) {
    const fields = cron.trim().split(/\s+/)
    assert.equal(fields.length, 5, `cron "${cron}" is a five-field expression`)
    // One slot a week: a plain minute and hour, every month, one day of the
    // week. A range or a step in the first two fields fires the check many
    // times a day, and a day of the month fires it every month as well
    // (2026-12-20 review).
    assert.match(fields[0], /^\d{1,2}$/, `cron "${cron}" fires on one minute, not a range or a step`)
    assert.match(fields[1], /^\d{1,2}$/, `cron "${cron}" fires on one hour, not a range or a step`)
    assert.equal(fields[2], "*", `cron "${cron}" fires on one day of the month, not every month`)
    assert.equal(fields[3], "*", `cron "${cron}" fires in every month`)
    // One day of the week: 0-6 are GitHub's documented days (Sunday is 0), 7
    // is Sunday in the Vixie cron GitHub runs, and the names are legal too.
    // A range ("1-5", "1-7") or a list fires it five times a week or every
    // day (2026-12-20 review).
    assert.match(fields[4], /^(?:[0-7]|mon|tue|wed|thu|fri|sat|sun)$/i, `cron "${cron}" names one day of the week, not a range or a list`)
  }
  // The scheduled run has to run the check, and it may not be gated away from
  // the schedule: a schedule event triggers every job, so what must not
  // happen is the check being gated to another event (2026-12-20 review).
  // Both spellings of `run:` count (this file's own parseSteps reads them),
  // a trailing comment is prose about the command, and the repo's own
  // `npm run catalog:check` script is the same command.
  const scope = text.slice(text.indexOf("\njobs:"))
  const blocks = scope.split(/^ {2}(?=[A-Za-z_][A-Za-z0-9_-]*:$)/m).slice(1)
  const runs = []
  for (const block of blocks) {
    const jobGate = block.split("\n").filter((l) => /^ {4}if:/.test(l)).join(" ")
    const jobNeeds = block.split("\n").some((l) => /^ {4}needs:/.test(l))
    for (const step of parseSteps(block)) {
      const said = runBody(step).split("#")[0].trim()
      const isCheck = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*node\s+scripts\/catalog\.mjs\s+--check$/.test(said)
      const isScript = /^npm\s+run\s+catalog:check$/.test(said)
      if (!isCheck && !isScript) continue
      runs.push({ jobGate, jobNeeds, stepGate: step.lines.filter((l) => /^\s*if:/.test(l)).join(" ") })
    }
  }
  assert.ok(runs.length > 0, "no job runs the catalog check")
  // A gate the schedule cannot pass is a dead check, and a gate that can
  // exclude a schedule event is one: only an expression a schedule event
  // satisfies may stand, so `github.event_name == 'schedule' && false` — a
  // positive test and-ed with anything — is refused as well (2026-12-20
  // review).
  const keepsSchedule = (gate) => {
    const said = gate
      .replace(/^\s*if:\s*/, "")
      .trim()
      .replace(/^\$\{\{\s*/, "")
      .replace(/\s*\}\}\s*$/, "")
      .trim()
    if (!said) return true
    if (/^(?:always|success)\(\)$/.test(said)) return true
    if (/^!cancelled\(\)$/.test(said)) return true
    return /^(?:github\.event_name\s*==\s*['"]schedule['"]|contains\(github\.event_name,\s*['"]schedule['"]\))$/.test(said)
  }
  for (const { jobGate, jobNeeds, stepGate } of runs) {
    assert.ok(!jobNeeds, "the job that runs the catalog check waits for another job, and GitHub skips it when that job is skipped")
    assert.ok(keepsSchedule(jobGate), `the job is gated away from the schedule: ${jobGate.trim()}`)
    assert.ok(keepsSchedule(stepGate), `the catalog check is gated away from the schedule: ${stepGate.trim()}`)
  }
})
// scanRegexLiterals walks a source file with its own state over strings, templates, comments and
// character classes, and returns the literals whose body carries syntax a literal cannot
// interpolate: `" + `, `+ "` or `${`. A `/…/` literal does not interpolate — `/(?:" + X + ")/`
// is the text `" + X + "` — and such an arm can never match and never fails a behaviour test: one
// stood in stateDeniedAfter for a whole round with the documentation written around it
// (2026-12-28 re-review; the first cut of this scan read lines with a regex and missed the shape
// it named, and a later cut classified every slash after an identifier as a division, which lost
// `return /…/`, 2026-12-28 re-review).
const scanRegexLiterals = (src) => {
  const SLASH = "/"
  const STAR = "*"
  const BACKTICK = "`"
  const DOLLAR = "$"
  const KEYWORDS =
    /^(?:return|case|typeof|instanceof|in|of|else|do|yield|await|throw|void|delete|new|default|extends)$/
  const found = []
  let state = "code"
  let prev = ""
  let lastWord = ""
  let line = 1
  for (let k = 0; k < src.length; k++) {
    const ch = src[k]
    const next = src[k + 1]
    if (ch === "\n") {
      line++
      if (state === "line") state = "code"
      continue
    }
    if (state === "line") continue
    if (state === "block") {
      if (ch === STAR && next === SLASH) {
        state = "code"
        k++
      }
      continue
    }
    if (state === "'" || state === '"') {
      if (ch === "\\") k++
      else if (ch === state) state = "code"
      continue
    }
    if (state === "template") {
      if (ch === "\\") k++
      else if (ch === BACKTICK) state = "code"
      continue
    }
    if (ch === SLASH && next === SLASH) {
      state = "line"
      k++
      continue
    }
    if (ch === SLASH && next === STAR) {
      state = "block"
      k++
      continue
    }
    if (ch === "'" || ch === '"' || ch === BACKTICK) {
      state = ch === BACKTICK ? "template" : ch
      prev = ch
      lastWord = ""
      continue
    }
    if (ch === SLASH) {
      let end = -1
      {
        let inClass = false
        for (let n = k + 1; n < src.length; n++) {
          const c = src[n]
          if (c === "\n") break
          if (c === "\\") {
            n++
            continue
          }
          if (c === "[") inClass = true
          else if (c === "]") inClass = false
          else if (c === SLASH && !inClass) {
            end = n
            break
          }
        }
      }
      const afterMatch = end > 0 ? src.slice(end + 1) : ""
      // a slash after `return`, `case`, `typeof` and their kin opens a literal; one after `)`
      // opens a literal when what follows the closing slash is a method a regex answers to,
      // which is how `if (a) /x/.test(b)` reads
      const valuePosition =
        KEYWORDS.test(lastWord) ||
        (prev === ")" && /^(?:[gimsuy]*)\.(?:test|exec|match|replace|split|search)\b/.test(afterMatch)) ||
        // a slash opening a line after a closing brace starts a statement, not a division:
        // `if (a) { b() }` then a line of `/(?:" + X + ")/` is a literal (2026-12-28 re-review)
        (prev === "}" && /^[ \t　]*$/.test(src.slice(src.lastIndexOf("\n", k) + 1, k))) ||
        !/[A-Za-z0-9_$)\]}]/.test(prev)
      {
        if (end > 0 && valuePosition) {
          const raw = src.slice(k + 1, end)
          if (heldSyntax(raw)) {
            const text = src.slice(0, k).split("\n").pop() + raw
            found.push(`${line}: ${text.trim().slice(0, 90)}`)
          }
          k = end + (/[gimsuy]/.test(src[end + 1]) ? 1 : 0)
          prev = SLASH
          lastWord = ""
          continue
        }
      }
      prev = ch
      continue
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      lastWord = (lastWord + ch).slice(-12)
      prev = ch
      continue
    }
    if (!/\s/.test(ch)) {
      prev = ch
      lastWord = ""
    }
  }
  return found
}
// a character class holds its metacharacters literally, so /[.*+?^${}()|[\]\\]/ is an escape of
// the punctuation and not an interpolation; outside a class `${` interpolates in a template and
// nothing in a regex, which is the bug
const heldSyntax = (raw) => {
  const CLASS_ON = "["
  const CLASS_OFF = "]"
  const DOLLAR = "$"
  let inClass = false
  for (let n = 0; n < raw.length; n++) {
    const c = raw[n]
    if (c === "\\") {
      n++
      continue
    }
    if (c === CLASS_ON) inClass = true
    else if (c === CLASS_OFF) inClass = false
    else if (!inClass && c === DOLLAR && raw[n + 1] === "{") return true
    else if (!inClass && c === '"' && /^"\s*\+|^\+\s*"/.test(raw.slice(n))) return true
  }
  return /(?:"\s*\+|\+\s*")/.test(raw.replace(/\[[^\]]*\]/g, ""))
}

test("no regex literal holds concatenation or interpolation syntax", () => {
  const hits = []
  for (const rel of JS) {
    for (const hit of scanRegexLiterals(read(rel))) hits.push(`${rel}:${hit}`)
  }
  assert.deepEqual(hits, [], `regex literals holding concatenation or interpolation syntax:\n${hits.join("\n")}`)
})

test("the regex-literal scan names the shapes it exists for and stays quiet on the rest", () => {
  // the scan is the only thing standing between a dead arm and a green suite, so it is pinned
  // against shapes rather than against the tree as it happens to stand (2026-12-28 re-review)
  const bad = [
    'const a = /(?:" + WORDS + ")/',
    'const b = /^(?:（|${WORDS})/',
    'const u = "https://example.com"; const c = /^(?:x(?:" + WORDS + ")/',
    'const d = /(" + WORDS + ")/ // a note',
    'function e() { return /^(?:" + WORDS + ")/.test(x) }',
    'const f = /a\\/b" + WORDS/',
    'if (a) /^(?:" + WORDS + ")/.test(b)',
    'if (a) { b() }\n/^(?:" + WORDS + ")/.test(s)',
  ]
  const good = [
    'const cls = /[.*+?^${}()|[\\]\\]/g',
    'const fence = /^\\s*(```|~~~)/',
    'const url = "https://example.com/a/b"',
    '// a note about /(?:" + WORDS + ")/ in prose',
    'const div = (a, b) => a / b + 1',
    'const tpl = `see /(?:" + WORDS + ")/ in a template`',
    'const re = new RegExp("(?:" + WORDS + ")")',
  ]
  const missed = bad.filter((src) => scanRegexLiterals(src).length === 0)
  const falsely = good.filter((src) => scanRegexLiterals(src).length > 0)
  assert.deepEqual(missed, [], `shapes the scan lets through:\n${missed.join("\n")}`)
  assert.deepEqual(falsely, [], `shapes the scan reports as defects:\n${falsely.join("\n")}`)
})

test("the release recipe halts, seals, and tags only after its digest", READING, (t) => {
  // A recipe a person pastes is a program with two owners: the prose and the block. The
  // prose has said "Seal before you tag" since the same day's earlier commit (`de95544`,
  // 2027-01-01 — the re-review read the blame and corrected a "since 2026-11-29" this loop had
  // written from memory), while the block below it never
  // ran `native:seal` and had no `set -e` — so a build-touching release passed every gate
  // that reads the gitignored manifest, tagged a commit whose committed seal was the previous
  // release's, exited 2 at the digest, and then went on to publish five platform packages and
  // the plugin anyway (2027-01-01 review, measured on a copy after touching `main.go`).
  // The wiring row above cannot see this: it matches the *file path* `scripts/build-native.mjs`,
  // which the block already names through `--check` and `--buildinfo`, and says nothing about
  // which sub-command is present or in what order.
  if (!existsSync(join(here, "..", "CONTRIBUTING.md"))) {
    t.skip("this is the packed package, not a checkout: the recipe lives in the repository")
    return
  }
  const text = read("CONTRIBUTING.md")
  const blocks = [...text.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])
  const recipe = blocks.filter((b) => b.includes("npm publish"))
  assert.equal(recipe.length, 1, `exactly one release recipe is expected, found ${recipe.length}`)
  const lines = recipe[0].split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
  const at = (needle) => lines.findIndex((l) => l.includes(needle))
  assert.ok(lines[0].startsWith("set -euo pipefail"), `the recipe must stop on a red gate, starts with: ${lines[0]}`)
  const order = ["npm run native:all", "npm run native:seal", "release-digest.mjs", "git tag -a", "--publish", "npm publish"]
  const seen = order.map((needle) => [needle, at(needle)])
  for (const [needle, i] of seen) assert.ok(i >= 0, `the recipe no longer runs ${needle}`)
  for (let i = 1; i < seen.length; i += 1) {
    assert.ok(seen[i - 1][1] < seen[i][1], `${seen[i][0]} runs before ${seen[i - 1][0]} in the recipe; the seal must precede the digest, the digest must precede the tag, and the tag must precede anything published`)
  }
  assert.ok(at("git push origin main") > at("npm publish"), "the branch goes up after the package does, not before")
  // …and *every* tag push, not the first push that happens to name a branch: the re-review
  // inserted `git push origin v<version>` above `npm publish` and the row stayed green,
  // because it compared the one line that pushes `main` (2027-01-01). A tag that is already
  // public is the thing this repository cannot take back.
  const pushed = lines.map((l, i) => (/git push origin v/.test(l) && !/^\s*#/.test(l) ? i : -1)).filter((i) => i >= 0)
  assert.ok(pushed.length > 0, "the recipe never pushes the tag it cut")
  for (const i of pushed) {
    assert.ok(i > at("npm publish"), `a tag push is above npm publish in the recipe (line ${i + 1}): ${lines[i].trim()}`)
  }
})

test("the glued-shape guard reads the pass's own table, it does not keep one", READING, () => {
  // `gluedShape` is the road's answer to a credential the anchored arms cannot see. Its first
  // cut was a second list of bodies, and the re-review of that commit found what a second
  // list does: the guard's `sk` tail had moved to `{12,}` while the pass kept `{8,}`, so a
  // nine-character key glued into a word was shipped whole with the parity row green, and two
  // of its five entries (the GitHub/Slack and the AIza arms) had no row at all — deleting
  // either left the suite passing. The guard now composes the bodies it shares with
  // `scrubShapes` out of the same constants, and `test/plugin.test.mjs` asks each arm to fire
  // on a glued key and to stay silent on the English that merely contains the letters.
  // What this row can still see, therefore, is the *spelling*: a body typed a second time
  // here is a copy, and a copy is what drifted. That is the failure this pins, and it is
  // asserted against the file's text because the behaviour cannot tell a shared constant from
  // a verbatim duplicate.
  const src = read("lib/internal.mjs")
  const one = (needle, what) => {
    const n = src.split(needle).length - 1
    assert.equal(n, 1, `${what} is spelled ${n} times in lib/internal.mjs; one table has one spelling`)
  }
  one("(?:gh[pousr]|xox[baprs])[-_][A-Za-z0-9_-]{8,}", "the GitHub/Slack body")
  one("(?:AKIA|ASIA)[0-9A-Z]{12,}", "the AWS body")
  one("AIza[0-9A-Za-z_-]{30,}", "the Google body")
  one('"(?:sk|pk|rk)[-_]"', "the sk marker")
  one('const SK_BODY = SK_MARK + SK_RUN', "the sk body's assembly")
  // the width the guard drifted to, spelled as it was when the re-review caught it
  assert.ok(!src.includes("[A-Za-z0-9_-]{12,}"), "the guard's twelve-character `sk` tail is back; the pass reads eight")
  // the guard must read the table, not repeat it
  assert.ok(/ISSUER_KEYS\.map\(\(k\) => \(\{ re: new RegExp\(k\.body/.test(src), "the glued guard no longer composes the issuer bodies from ISSUER_KEYS")
  assert.ok(/HEX_RUN = /.test(src) && /const BARE_HEX = /.test(src), "the quote rule lost the markerless case it was written for")
  assert.equal((src.match(/export const gluedShape/g) ?? []).length, 1, "one glued guard, one definition")
  assert.equal((src.match(/export const runBounded/g) ?? []).length, 1, "one quote rule, one definition")
})
