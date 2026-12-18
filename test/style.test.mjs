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
import { join } from "node:path"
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
    const lines = readFileSync(join(root, f), "utf8").split("\n")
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
      if (!/execFile\(|spawnSync\(|spawn\(/.test(body)) continue
      const own = /timeout:\s*([\d_]+)/.exec(heading)
      const kids = [...body.matchAll(/timeout:\s*([\d_]+)/g)].map((m) => num(m[1]))
      if (!kids.length) continue
      const child = Math.max(...kids)
      // A budget below a second is a unit test's own convention, not a child
      // that can run long; the rule is about the ones that wait on a process.
      if (child < 1000) continue
      const budget = own ? num(own[1]) : null
      if (budget === null || budget <= child) {
        problems.push(`${f}:${from + 1} (${lines[from].slice(0, 48)}…) child ${child} vs test ${budget ?? "none"}`)
      }
    }
  }
  assert.deepEqual(problems, [], "these tests can be killed by their own limit before the child answers")
})

test("every action a workflow uses is pinned to a commit", READING, () => {
  // A floating tag is a promise the upstream can rewrite: `@v4` moves when the
  // maintainer pushes a new commit to that tag, and a compromised action
  // repository is exactly how a workflow starts running someone else's code
  // with this repository's token. The workflows already pinned every action to
  // a full sha with the version in a trailing comment; the catalog check was
  // added with floating tags and broke that without anything noticing
  // (2026-12-08 review), which is why this is a test and not a habit.
  const files = walk("", ".yml").filter((f) => /^\.github\/workflows\//.test(f))
  for (const f of files) {
    const text = readFileSync(join(root, f), "utf8")
    for (const [line] of text.matchAll(/^\s*-?\s*uses:\s*\S+.*$/gm)) {
      const ref = line.replace(/^\s*-?\s*uses:\s*/, "").split(/\s+/)[0]
      assert.match(ref, /^[^@\s]+@[0-9a-f]{40}$/, `${f}: ${ref} is not pinned to a commit (a tag can be moved under us)`)
    }
  }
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
      return pointer ? join(here, "..", pointer[1].trim()) : null
    } catch {
      return null
    }
  })()
  if (!gitDir || !existsSync(gitDir)) return
  const named = []
  try {
    for (const line of readFileSync(join(gitDir, "packed-refs"), "utf8").split("\n")) {
      const m = /^[0-9a-f]{40}\s+refs\/tags\/(.+)$/.exec(line.trim())
      if (m) named.push(m[1])
    }
  } catch {}
  try {
    for (const f of readdirSync(join(gitDir, "refs", "tags"))) named.push(f)
  } catch {}
  const tagged = new Set(named.map((t) => t.replace(/^v/, "")))
  // A shallow clone carries no tags: `actions/checkout` fetches depth 1 unless
  // told otherwise, and this file cannot demand that of every checkout it runs
  // in. With no tags there is nothing to compare, and inventing a failure from
  // missing input would be the same mistake as passing on it — so the test
  // reports itself skipped, by name, and the release machine (a full clone)
  // still runs it. CI asks for tags explicitly (fetch-depth: 0 in the test and
  // bun jobs), so it runs there too.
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
  const quotes = text.split("\n").filter((line) => line.startsWith(">")).join(" ")
  const excused = (v) => new RegExp(`v?${v.replace(/\./g, "\\.")}\\b`).test(quotes) && /deleted|supersed|pulled/i.test(quotes)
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
  // Naming it there is the wiring, so the entry must be in the release block,
  // not only in prose about the file.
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
  const pkg = readFileSync(join(root, "package.json"), "utf8")
  const workflows = readdirSync(join(root, ".github", "workflows"))
    .map((f) => readFileSync(join(root, ".github", "workflows", f), "utf8"))
    .join("\n")
  const contributing = readFileSync(join(root, "CONTRIBUTING.md"), "utf8")
  const unwired = scripts.filter((name) => {
    // a path, so `catalog.mjs` in a sentence about the file does not count as
    // running it: the call site is what has to name it
    const call = `scripts/${name}`
    return !pkg.includes(call) && !workflows.includes(call) && !contributing.includes(call)
  })
  assert.deepEqual(unwired, [], `these scripts are referenced nowhere: ${unwired.join(", ")}`)
})

test("every CI job has a budget, and the step's is the one that speaks", async () => {
  // GitHub counts a job's `timeout-minutes` from the moment it is queued, not
  // from the moment a runner picks it up, so a job whose budget equals its
  // work is cancelled by the queue. That is not a theory here: twice a
  // `bun (macos-latest)` job was cancelled after its full 15 minutes with
  // zero steps and no log at all, because the hosted macOS arm64 runner was
  // never acquired (runs 48524257911 and 50034871748, 2026-12-10 and
  // 2026-12-17 — the annotations say "The job was not acquired by Runner of
  // type hosted even after multiple attempts"). The attempt that finally got
  // a runner had waited 25 minutes.
  //
  // So the two numbers mean different things and this pins the relation:
  // the job's budget must cover the wait, and the step's budget must be the
  // smaller one, because a step that times out *fails* — and a failed job
  // keeps its log, where a cancelled one has none to read.
  if (!existsSync(join(root, ".github", "workflows", "test.yml"))) return
  const text = readFileSync(join(root, ".github", "workflows", "test.yml"), "utf8")
  const scope = text.slice(text.indexOf("\njobs:"))
  const blocks = scope.split(/^ {2}(?=[a-z][a-z0-9-]*:$)/m).slice(1)
  assert.ok(blocks.length >= 6, `the workflow parsed into ${blocks.length} jobs, not the jobs it has`)
  for (const block of blocks) {
    const name = /^([a-z][a-z0-9-]*):/m.exec(block)?.[1] ?? "?"
    const job = / {4}timeout-minutes: (\d+)/.exec(block)?.[1]
    assert.ok(job, `${name} has no timeout-minutes: a job with no budget hangs to the platform default`)
    const stepLines = block.split("\n")
    const steps = [...block.matchAll(/ {6,}timeout-minutes: (\d+)/g)].map((m) => Number(m[1]))
    // A step that runs the suite must carry a budget of its own: the job's
    // budget is the queue plus the work, so a step without one leaves a hung
    // suite to burn the whole job (45 minutes on a macOS leg) and be
    // cancelled without the log the step's own limit would have kept.
    for (let i = 0; i < stepLines.length; i++) {
      const run = /^ {6}- run: (.+)$/.exec(stepLines[i])
      if (!run || !/node --test|bun test|scripts\/tarball\.mjs/.test(run[1])) continue
      const next = stepLines[i + 1] ?? ""
      assert.ok(/^ {8}timeout-minutes: \d+$/.test(next), `the step \`${run[1].trim()}\` runs the suite with no timeout-minutes of its own`)
    }
    for (const step of steps) {
      assert.ok(Number(job) > step, `${name}'s job budget (${job}) is not above its step budget (${step}): the queue would cancel it before the step's own limit ever speaks`)
    }
    // A macOS runner is the scarce one; a job that can land on it needs room
    // for the wait, not only for the work. Asked of the runner labels rather
    // than of any word in the block: the Windows job's comments name macOS.
    const runners = [
      ...[...block.matchAll(/^ {4}runs-on: (.+)$/gm)].map((m) => m[1]),
      ...[...block.matchAll(/^ {8}os: \[([^\]]+)\]/gm)].flatMap((m) => m[1].split(",").map((x) => x.trim())),
    ].join(" ")
    if (runners.includes("macos")) {
      assert.ok(Number(job) >= 30, `${name} can run on a macOS runner but carries a ${job}-minute budget: the queue alone was measured at 25 minutes`)
    }
  }
})

test("the one required check reads every job, and lets only the tag job be skipped", async () => {
  // The conclusion job is the single status a branch rule can require, so a job
  // it does not list is a gate nobody requires (2026-12-13 review). Parsed out
  // of the workflow text rather than a YAML library: this repository has no
  // runtime dependencies, and the shape here is two lines deep.
  // A packed tarball ships no .github/, and the gate runs this file inside one:
  // the same guard the script-wiring test uses a few tests above.
  if (!existsSync(join(root, ".github", "workflows", "test.yml"))) return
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
  assert.ok(script && script.includes("JSON.parse(process.env.RESULTS"), "the step carries the program this test runs")
  const runs = (results) => {
    const out = spawnSync(process.execPath, ["-e", script], { env: { ...process.env, RESULTS: JSON.stringify(results) }, encoding: "utf8" })
    return { status: out.status, said: `${out.stdout}${out.stderr}` }
  }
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

test("a link from one document to another lands on a real heading", READING, () => {
  // These files cross-reference each other by anchor (the README points at
  // CONTRIBUTING's proxy section, CONTRIBUTING back at the README's Notes).
  // A renamed heading leaves the sentence intact and the link pointing at
  // nothing, which is the failure this tree already met once with a compare
  // link that 404ed. Anchors are computed the way GitHub computes them.
  const files = ["README.md", "CONTRIBUTING.md", "AGENTS.md", "SECURITY.md", "CHANGELOG.md"]
  const anchor = (heading) => heading
    .trim()
    .toLowerCase()
    .replace(/`|\[|\]|\(|\)|,|:|。|、/g, "")
    .replace(/\s+/g, "-")
  const targets = {}
  for (const rel of files) {
    if (!existsSync(join(root, rel))) continue
    targets[rel] = new Set(read(rel).split("\n").filter((l) => /^#{1,4} /.test(l)).map((l) => anchor(l.replace(/^#+ /, ""))))
  }
  for (const rel of Object.keys(targets)) {
    for (const m of read(rel).matchAll(/\((?:https:[^)\s]*?)?([\w.-]+\.md)#([^\s)]+)\)/g)) {
      const [, file, hash] = m
      if (!targets[file]) continue
      assert.ok(targets[file].has(hash), `${rel} links to ${file}#${hash}, which is not a heading there`)
    }
  }
})
