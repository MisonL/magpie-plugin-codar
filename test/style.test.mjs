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
    const consts = new Map([...source.matchAll(/const ([A-Za-z_$][\w$]*) = ([\d_]+)\b/g)].map((m) => [m[1], num(m[2])]))
    // `5 * 1000` is as ordinary as `5000`; a computed literal is evaluated
    // rather than read as its leading digit (2026-12-18 review).
    const valueOf = (raw) => {
      if (/^[\d_]+$/.test(raw)) return num(raw)
      const mul = /^([\d_]+)\s*\*\s*([\d_]+)$/.exec(raw)
      if (mul) return num(mul[1]) * num(mul[2])
      const add = /^([\d_]+)\s*\+\s*([\d_]+)$/.exec(raw)
      if (add) return num(add[1]) + num(add[2])
      return consts.get(raw)
    }
    const lines = source.split("\n")
    const starts = []
    lines.forEach((line, at) => {
      if (/^test\(/.test(line)) starts.push(at)
    })
    for (let i = 0; i < starts.length; i++) {
      const from = starts[i]
      const to = i + 1 < starts.length ? starts[i + 1] : lines.length
      const span = lines.slice(from, to).join("\n")
      // Split at the arrow: what is before it is the declaration (where this
      // test's own budget lives), what is after it is the body (where the
      // child's does). Reading the whole span counted the test's own number
      // as a child's, and then demanded a budget larger than itself.
      const arrow = span.indexOf("=>")
      if (arrow < 0) continue
      const heading = span.slice(0, arrow)
      const body = span.slice(arrow)
      if (!new RegExp("\\b(?:execFileSync|execFile|execSync|spawnSync|spawn)\\s*\\(").test(body)) continue
      const own = /timeout:\s*([\d_]+(?:\s*[+*]\s*[\d_]+)?|[A-Za-z_$][\w$]*)/.exec(heading)
      const kids = [...body.matchAll(/timeout:\s*([\d_]+(?:\s*[+*]\s*[\d_]+)?|[A-Za-z_$][\w$]*)/g)]
        .map((mm) => valueOf(mm[1]))
        .filter((n) => n !== undefined && !Number.isNaN(n))
      // A spawn with no budget of its own is the worst case, not the exempt
      // one: the child may run until the platform's patience ends while the
      // test has already been given 5 s by Bun. So any test that spawns must
      // state its own budget, and if the child states a numeric one at least
      // as large, the test's must be larger still.
      const budget = own ? valueOf(own[1]) : null
      const child = kids.length ? Math.max(...kids) : null
      if (budget === null || (child !== null && child >= 1000 && budget <= child)) {
        problems.push(`${f}:${from + 1} (${lines[from].slice(0, 48)}…) ${budget === null ? `spawns a child with no readable budget of its own${own ? ` (${own[1]})` : ""}` : `child ${child} vs test ${budget}`}`)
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
  const files = walk("", ".yml").filter((f) => /^\.github\/workflows\//.test(f))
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
  const workflows = readdirSync(join(root, ".github", "workflows")).flatMap((f) => {
    const lines = readFileSync(join(root, ".github", "workflows", f), "utf8").split("\n")
    const steps = []
    let step = null
    for (const line of lines) {
      // A comment inside a step is prose, not a call.
      if (/^\s*#/.test(line)) continue
      if (/^ {6}- /.test(line)) {
        if (step?.runs) steps.push(step.text)
        step = { runs: /^ {6}- run:/.test(line), text: line }
      } else if (step) {
        step.text += `\n${line}`
        if (/^ {8,}run:/.test(line)) step.runs = true
      }
    }
    if (step?.runs) steps.push(step.text)
    return steps
  }).join("\n")
  const contributing = readFileSync(join(root, "CONTRIBUTING.md"), "utf8")
  const unwired = scripts.filter((name) => {
    // a path, so `catalog.mjs` in a sentence about the file does not count as
    // running it: the call site is what has to name it
    const call = `scripts/${name}`
    return !pkgScripts.includes(call) && !workflows.includes(call) && !contributing.includes(call)
  })
  assert.deepEqual(unwired, [], `these scripts are referenced nowhere: ${unwired.join(", ")}`)
})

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
  const wfFiles = readdirSync(wfDir).filter((f) => f.endsWith(".yml"))
  assert.ok(wfFiles.length >= 2, `expected the workflow files, found ${wfFiles.join(", ") || "none"}`)
  let seenJobs = 0
  for (const wfFile of wfFiles) {
    const text = readFileSync(join(wfDir, wfFile), "utf8")
    const scope = text.slice(text.indexOf("\njobs:"))
    const blocks = scope.split(/^ {2}(?=[a-z][a-z0-9-]*:$)/m).slice(1)
    assert.ok(blocks.length >= 1, `${wfFile} parsed into no jobs`)
    for (const block of blocks) {
      seenJobs++
      const name = `${wfFile}:${/^([a-z][a-z0-9-]*):/m.exec(block)?.[1] ?? "?"}`
      const job = / {4}timeout-minutes: (\d+)/.exec(block)?.[1]
      assert.ok(job, `${name} has no timeout-minutes: a job with no budget hangs to the platform default`)
      const stepLines = block.split("\n")
      const steps = [...block.matchAll(/ {6,}timeout-minutes: (\d+)/g)].map((m) => Number(m[1]))
      // Split the job into its steps at each six-space `-`. A step that runs
      // a process (`run:` inline or as a block, named or not) must carry its
      // own budget: without one it burns the whole job and dies as a
      // cancellation instead of a failure with a log. `uses:` steps are the
      // actions themselves and are not this rule's subject.
      const stepStarts = []
      stepLines.forEach((l, i) => { if (/^ {6}- /.test(l)) stepStarts.push(i) })
      for (let k = 0; k < stepStarts.length; k++) {
        const from = stepStarts[k]
        const to = k + 1 < stepStarts.length ? stepStarts[k + 1] : stepLines.length
        const step = stepLines.slice(from, to)
        const title = (step[0].replace(/^ {6}- (?:run|name): /, "").replace(/^ {6}- /, "") || "?").trim()
        if (!step.some((l) => /^ {6}- run:|^ {8}run:/.test(l))) continue
        assert.ok(step.some((l) => /^ {8}timeout-minutes: \d+$/.test(l)), `the step \`${title.slice(0, 48)}\` runs a process with no timeout-minutes of its own`)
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
      if (/^ {6}- run: (?:node --test|bun test)/m.test(block)) {
        assert.ok(/fetch-depth:\s*0/.test(block), `${name} runs the suite but its checkout does not fetch tags, so the CHANGELOG check skips there`)
      }
      const suiteLines = block.split("\n")
      for (let i = 0; i < suiteLines.length; i++) {
        const run = /^ {6}- run: .*(?:node --test|bun test|scripts\/tarball\.mjs)/.exec(suiteLines[i])
        if (!run) continue
        const tail = suiteLines.slice(i, i + 6).join("\n")
        assert.ok(/CODAR_OFFLINE:\s*["']?1/.test(tail), `${name}'s step \`${run[0].trim().slice(2)}\` does not set CODAR_OFFLINE=1; a live registry test runs in CI`)
      }
    }
  }
  assert.ok(seenJobs >= 6, `the workflows parsed into ${seenJobs} jobs in total`)
})

test("the one required check reads every job, and lets only the tag job be skipped", { timeout: 30000 }, async (t) => {
  // The conclusion job is the single status a branch rule can require, so a job
  // it does not list is a gate nobody requires (2026-12-13 review). Parsed out
  // of the workflow text rather than a YAML library: this repository has no
  // runtime dependencies, and the shape here is two lines deep.
  // A packed tarball ships no .github/, and the gate runs this file inside one:
  // the same guard the script-wiring test uses a few tests above.
  if (!existsSync(join(root, ".github", "workflows", "test.yml"))) {
    t.skip("this is the packed package, not a checkout: the workflows live in the repository")
    return
  }
  const text = readFileSync(join(root, ".github", "workflows", "test.yml"), "utf8")
  // Only the jobs block: `on:` also has two-space keys (push, schedule), and
  // the first version of this counted them as jobs.
  // `jobs:` is the last top-level key in this file, so slicing from it keeps
  // the `on:` block's two-space keys (push, schedule) out of the list.
  const scope = text.slice(text.indexOf("\njobs:"))
  const jobs = [...scope.matchAll(/^ {2}([a-z][a-z0-9-]*):$/gm)].map((m) => m[1])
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
  const runs = (results) => {
    const out = spawnSync(process.execPath, ["-e", script], { env: results === "" ? { ...process.env, RESULTS: "" } : { ...process.env, RESULTS: JSON.stringify(results) }, encoding: "utf8" })
    return { status: out.status, said: `${out.stdout}${out.stderr}` }
  }
  assert.notEqual(runs("").status, 0, "an empty needs result was read as green")
  assert.notEqual(runs({}).status, 0, "an empty needs object was read as green")
  const green = Object.fromEntries(jobs.filter((j) => j !== "conclusion").map((j) => [j, { result: j === "release-digest" ? "skipped" : "success" }]))
  assert.equal(runs(green).status, 0, "an all-green run with the tag job skipped was refused")
  const failed = runs({ ...green, test: { result: "failure" } })
  assert.notEqual(failed.status, 0, "a failed job was not caught")
  assert.match(failed.said, /test failure/, "and the step names it")
  assert.notEqual(runs({ ...green, macos: { result: "cancelled" } }).status, 0, "a cancelled job was not caught")
  assert.notEqual(runs({ ...green, windows: { result: "skipped" } }).status, 0, "a job that did not run was read as green")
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
  const files = ["README.md", "CONTRIBUTING.md", "AGENTS.md", "SECURITY.md", "CHANGELOG.md"]
  // GitHub's anchor: lowercase, drop punctuation (backticks, brackets,
  // parentheses, quotes, periods, slashes, dashes are kept or dropped as
  // GitHub does — periods and quotes go, hyphens and slashes stay), spaces to
  // hyphens, and a repeated heading gains -1, -2. Close enough that a renamed
  // heading cannot hide behind an anchor the parser would never compute.
  const anchor = (heading) => heading
    .trim()
    .toLowerCase()
    .replace(/[`\[\]()",'’;:?!&%.。、—–]/g, "")
    .replace(/\s+/g, "-")
  const targets = {}
  for (const rel of files) {
    if (!existsSync(join(root, rel))) continue
    targets[rel] = new Set(read(rel).split("\n").filter((l) => /^#{1,4} /.test(l)).map((l) => anchor(l.replace(/^#+ /, ""))))
  }
  let checked = 0
  for (const rel of Object.keys(targets)) {
    for (const m of read(rel).matchAll(/\((?:https:[^)\s]*?)?(?:([\w.-]+\.md))?#([^\s)]+)\)/g)) {
      const [, file, hash] = m
      const target = targets[(file ?? rel).replace(/^\.\//, "")]
      if (!target) continue
      checked++
      assert.ok(target.has(hash), `${rel} links to ${file ?? rel}#${hash}, which is not a heading there`)
    }
  }
  assert.ok(checked > 0, "no cross-document link was checked; the parser or the files moved")
})
