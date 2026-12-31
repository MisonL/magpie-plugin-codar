#!/usr/bin/env node
// scripts/member-sweep.mjs — ask, for one member of one word list, whether any row in the
// suite names it.
//
// Why this exists in the repository instead of in a reviewer's /tmp: the sentence "every
// member has a row" was written three times from three different private drivers, and each
// driver measured something slightly different (one round reported 135 members, the next 137,
// a third 136 with a different silent list). A number nobody can re-run is not evidence.
//
// What it does: for each member, it deletes that member from the source — or tightens an
// optional quantifier over it, which is the only mutation that means anything for `内?` — in
// a scratch copy of the tree, runs the one test that reads the shape, and reports the rows the
// failure names. A member no row names is either an *alias* (another arm or another road
// already answers every sentence this list can be reached through; it has a row for the answer)
// or a *gap* (nothing pins it). The sweep cannot tell those apart; the person reading it has to
// try to write the sentence, and AGENTS.md records the result.
//
// Run: CODAR_OFFLINE=1 node scripts/member-sweep.mjs [--group <name>] [--quick] [--list]
// `--quick` runs one member per group, enough to prove the driver's anchors still resolve.
// It never writes outside its own scratch directory.

import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { tmpdir } from "node:os"
import { join } from "node:path"

const ROOT = process.cwd()
const INTERNAL = "lib/internal.mjs"
const INDEX = "index.mjs"
const TABLE = "a wording the plugin has never seen"
const SEND = "the send reads the vendor"
const BALANCE = "a balance that cannot be read"
const CHILD_MS = 240_000

// The member lists. They are written out rather than parsed from the regexes because the
// question asked is "does a row name *this* spelling", and a parser that normalises
// `caps?` back to `cap` would answer a different question. A member whose anchor no longer
// resolves is reported BADCONTEXT, never green.
// The member lists and their anchors. They are written out rather than parsed from the
// regexes, because the question asked is "does a row name *this* spelling", and a parser that
// normalises `caps?` back to `cap` answers a different question. An anchor that does not
// resolve to exactly one place in the file is reported BADCONTEXT, never green — a driver
// that quietly matched nothing is how "no row names this member" got written twice (2026-12-31).
// The full literal of each list, so a member that also stands inside another list is
// still deleted from *this* one. `|限流|` occurs four times in the file; the MACHINERY
// literal occurs once (2026-12-31 — the first version of this driver anchored per member
// and every MACHINERY case came back BADCONTEXT).
const MACHINERY_HAN = '"阈值|限流|风控|限制|配额|用量|额度|上限|请求|调用|访问|接口|冷却|频率|限频|窗口|名单|黑名单|规则|策略|次数|\\\\b(?:"'
const LATIN_LIST = '"thresholds?|limits?|rates?|quotas?|rules?|polic(?:y|ies)|windows?|counters?|lists?"'
const LIMIT_LIST = '"限流|风控|限制|防护|风险|阈值|规则|策略|冷却|时间|窗口|期限|有效|配额|用量|触发器|黑名单|名单|通道|服务|系统|流程|平台|功能|请求|接口|次数|调用|访问"'
const SEND_LIST = '/发送|短信|验证码|号码|手机号|频率|频繁|限流|风控|维护|繁忙|超时|不可用|拒绝|错误|异常|系统|服务|网关|通道|用完|冻结|封禁|拥堵|限频|不存在|未注册|无效|失效|耗尽|用尽|不足|超限|超标|突破|击穿|余额|金额|点数|send|sms|delivery|rate|too many|gateway|daily limit|maintenance|busy|unavailable|system error|invalid|not registered|frozen|blocked|quota|limit|throttl|cap|restrict/i'
const FOREIGN_HAN_LIST = "/汇率|费用|价格|成本|评分|预算|房价|油价|水位|带宽|流量|磁盘|连接数|"
const GROUPS = [
  {
    name: "MACHINERY.han",
    file: INTERNAL,
    pattern: TABLE,
    members: ["阈值", "限流", "风控", "限制", "配额", "用量", "额度", "上限", "请求", "调用", "访问", "接口", "冷却", "频率", "限频", "窗口", "名单", "黑名单", "规则", "策略", "次数"],
    anchor: () => MACHINERY_HAN,
  },
  {
    name: "LATIN_MACHINERY",
    file: INTERNAL,
    pattern: TABLE,
    members: ["thresholds?", "limits?", "rates?", "quotas?", "rules?", "polic(?:y|ies)", "windows?", "counters?", "lists?"],
    anchor: () => LATIN_LIST,
  },
  { name: "NOMINAL_HEAD", file: INTERNAL, pattern: TABLE, members: ["规", "则", "头", "者", "员", "机", "名", "率", "数", "段", "位", "单", "表", "次", "器"], anchor: () => null },
  { name: "quota.nouns", file: INTERNAL, pattern: TABLE, members: ["配额", "额度", "用量", "上限", "余额", "金额", "点数"], anchor: () => "(?:配额|额度|用量|上限|余额|金额|点数)" },
  { name: "quota.tails", file: INTERNAL, pattern: TABLE, members: ["不足", "耗尽", "用尽", "已满", "超出", "超限", "突破", "击穿"], anchor: () => "(?:不足|耗尽|用尽|已满|超出|超限|突破|击穿)" },
  {
    name: "quota.future",
    file: INTERNAL,
    pattern: TABLE,
    members: ["明天", "明日", "后天", "下周", "下月", "明年", "今后", "以后", "之后", "会", "将", "要"],
    anchor: () => "(?!(?:明天|明日|后天|下周|下月|明年|今后|以后|之后|会|将|要))",
  },
  {
    name: "cap.forward.verbs",
    file: INTERNAL,
    pattern: TABLE,
    members: ["exceeded", "reached", "hit", "tripped", "超出", "耗尽", "已满"],
    anchor: () => "(?:exceeded|reached|hit|tripped|超出|耗尽|已满)",
  },
  { name: "cap.reverse.verbs", file: INTERNAL, pattern: TABLE, members: ["exceeded", "hit", "reached"], anchor: () => "(?:exceeded|hit|reached)" },
  { name: "cap.reverse.nouns", file: INTERNAL, pattern: TABLE, members: ["caps?", "restrictions?", "limits?"], anchor: () => "(?:caps?|restrictions?|limits?)" },
  {
    name: "BREACH_HAN",
    file: INTERNAL,
    pattern: TABLE,
    members: ["突破", "击穿", "耗尽", "超限", "超标", "超出"],
    anchor: () => '"突破|击穿|耗尽|超限|超标|超出"',
  },
  {
    name: "FOREIGN_SUBJECT.han",
    file: INTERNAL,
    pattern: TABLE,
    members: ["汇率", "费用", "价格", "成本", "评分", "预算", "房价", "油价", "水位", "带宽", "流量", "磁盘", "连接数"],
    anchor: () => FOREIGN_HAN_LIST,
  },
  {
    name: "OTHER_SCOPED.noun",
    file: INTERNAL,
    pattern: TABLE,
    members: ["other", "another", "others", "anyone else", "anybody else", "free", "premium", "new", "vip", "nobody", "no one", "none", "everyone", "everybody", "all"],
    anchor: () => "(?:other|another|others|anyone else|anybody else|free|premium|new|vip|nobody|no one|none|everyone|everybody|all)",
  },
  {
    name: "LIMIT_NOUNS",
    file: INTERNAL,
    pattern: TABLE,
    members: ["限流", "风控", "限制", "防护", "风险", "阈值", "规则", "策略", "冷却", "时间", "窗口", "期限", "有效", "配额", "用量", "触发器", "黑名单", "名单", "通道", "服务", "系统", "流程", "平台", "功能", "请求", "接口", "次数", "调用", "访问"],
    anchor: () => LIMIT_LIST,
  },
  {
    name: "send.SEND_SCOPED",
    file: INDEX,
    pattern: SEND,
    members: ["发送", "短信", "验证码", "号码", "手机号", "频率", "频繁", "限流", "风控", "维护", "繁忙", "超时", "不可用", "拒绝", "错误", "异常", "系统", "服务", "网关", "通道", "用完", "冻结", "封禁", "拥堵", "限频", "不存在", "未注册", "无效", "失效", "耗尽", "用尽", "不足", "超限", "超标", "突破", "击穿", "余额", "金额", "点数", "send", "sms", "delivery", "rate", "too many", "gateway", "daily limit", "maintenance", "busy", "unavailable", "system error", "invalid", "not registered", "frozen", "blocked", "quota", "limit", "throttl", "cap", "restrict"],
    anchor: () => SEND_LIST,
  },
  { name: "send.machinery", file: INDEX, pattern: SEND, members: ["no-shared-list"], anchor: () => null },
  { name: "balance.prose", file: INTERNAL, pattern: BALANCE, members: ["points-road", "agent-road", "digit-fold", "decimal-shape"], anchor: () => null },
  {
    name: "LIFT_VERBS",
    file: INTERNAL,
    pattern: TABLE,
    members: ["完成", "结束", "恢复", "修复", "解除", "取消", "关闭", "跳过", "处理", "解决", "剔除", "清理", "排除", "移除"],
    anchor: () => '"完成|结束|恢复|修复|解除|取消|关闭|跳过|处理|解决|剔除|清理|排除|移除"',
  },
  {
    name: "NEGATORS",
    file: INTERNAL,
    pattern: TABLE,
    members: [String.raw`\\w+n['\u2019]t`, "not", "never", "no", "neither", "nor", "without", "unable", "cannot"],
    // the file spells the right-quote mark as `\u2019` inside a string literal, so the
    // anchor has to spell it that way too — the character itself matches nothing here
    anchor: () => String.raw`\\b(?:\\w+n['\u2019]t|not|never|no|neither|nor|without|unable|cannot)\\b`,
  },
  {
    name: "LATIN_LABEL",
    file: INTERNAL,
    pattern: TABLE,
    members: ["rate[ _-]?limits?", "rates?", "limits?", "quotas?", "frequenc(?:y|ies)"],
    anchor: () => '"rate[ _-]?limits?|rates?|limits?|quotas?|frequenc(?:y|ies)"',
  },
  {
    name: "FOREIGN_SUBJECT.latin",
    file: INTERNAL,
    pattern: TABLE,
    members: ["rating", "price", "cost", "budget", "exchange", "invoice"],
    anchor: () => "(?:rating|price|cost|budget|exchange|invoice)",
  },
  {
    name: "NOT_CLAIMED.class",
    file: INTERNAL,
    pattern: TABLE,
    members: ["新", "老", "各", "每", "全", "任何", "任一", "任意", "一些", "有的", "个别", "其余", "若干", "他人", "别人", "某些", "其他", "别的", "其它", "每个", "每位", "每一位", "任何一位", "各类", "各种", "各个", "某个", "那个", "这些", "那些", "大量", "多数", "少数", "多个", "一个", "两个", "几个", "普通", "所有", "全部", "全体", "部分"],
    anchor: () => "(?:新|老|各|每|全|任何|任一|任意|一些|有的|个别|其余|若干|他人|别人|某些|其他|别的|其它|每个|每位|每一位|任何一位|各类|各种|各个|某个|那个|这些|那些|大量|多数|少数|多个|一个|两个|几个|普通|所有|全部|全体|部分)",
    // the class words reach the card through the open-day list, which is the table's own
    // `undisclaimed` loop — same pattern, different rows
  },
  { name: "tokenOf.entity", file: INTERNAL, pattern: "only a key made of visible ASCII", members: ["entity-run"], anchor: () => null },
  { name: "tokenOf.percent", file: INTERNAL, pattern: "only a key made of visible ASCII", members: ["percent-run"], anchor: () => null },
  {
    name: "send.claimsSent",
    file: INDEX,
    pattern: SEND,
    members: ["已发送", "发送成功", "成功发送", String.raw`\bsent\b`],
    anchor: () => "/已发送|发送成功|成功发送|" + String.raw`\bsent\b` + "/i",
  },
]

// Mutations that are not deletions, spelled one at a time because an operator over a
// quantifier is the only way to ask about `X?`.
const TIGHTEN = [
  { name: "containment.tighten", file: INTERNAL, pattern: TABLE, frm: "(?:范围|区间)内?", to: "(?:范围|区间)内", row: "the 内 the reader may skip" },
  {
    name: "quota.space.tighten",
    file: INTERNAL,
    pattern: TABLE,
    frm: "[^。；;，,！？!?、（）()《》「」不未没非勿别无]){0,8}?",
    to: "[^。；;，,！？!?、（）()《》「」不未没非勿别无]){0,4}?",
    row: "the eight-character reach, cut to four",
  },
  {
    name: "quota.space.widen",
    file: INTERNAL,
    pattern: TABLE,
    frm: "[^。；;，,！？!?、（）()《》「」不未没非勿别无]){0,8}?",
    to: "[^。；;，,！？!?、（）()《》「」不未没非勿别无]){0,12}?",
    row: "the far side of the reach (expected silent: no sentence there is not a denial)",
  },
]

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "codar-sweep-"))
  cpSync(ROOT, dir, {
    recursive: true,
    filter: (src) => !/(^|\/)(\.git|node_modules)(\/|$)/.test(src),
  })
  // The build-freshness gates read mtime, so a copied tree must not look stale —
  // but only where there are builds: a clone has no native/bin, and the shell's
  // complaint about a glob that matched nothing came out on stderr of every sweep
  // run, which reads to a reviewer like a fault in the tree (2026-12-31 review).
  if (existsSync(join(dir, "native", "bin"))) {
    try {
      execFileSync("bash", ["-c", `touch -- "$1"/*`, "bash", join(dir, "native", "bin")], { stdio: "pipe" })
    } catch {}
  }
  return dir
}

function misses(out) {
  // The four row loops collect into arrays and fail one deepEqual, so the rows a mutation
  // broke are the strings of that array. Take every quoted item the reporter prints.
  const found = []
  const KEEP = /wanted|got|answers|lost|is not a balance|is no key|not drawn|fold|countdown|refusal|survives|still a wallet/
  for (const line of out.split("\n")) {
    const forms = [
      line.match(/^\s*[-+]?\s*'([^']{4,140})'/),
      line.match(/^\s*[-+]?\s*"([^"]{4,140})"/),
      line.match(/^\s*message:\s*'([^']{4,140})'/),
      line.match(/^\s*(AssertionError|TypeError).*?:\s*(.{4,140})$/),
    ]
    for (const m of forms) {
      // the fourth form captures the error class first: the row is the last group
      const text = m ? m[m.length - 1] : ""
      if (text && KEEP.test(text)) found.push(text.trim())
    }
  }
  return [...new Set(found)].slice(0, 6)
}

// runCase is exported so a row can ask it the question the 2026-12-31 review
// had to ask by hand: when a mutation breaks the syntax, does the file come back?
export function runCase(dir, file, mutate, pattern) {
  const path = join(dir, file)
  const before = readFileSync(path, "utf8")
  const after = mutate(before)
  if (after === null) return { status: "BADCONTEXT", named: [] }
  if (after === before) return { status: "NO-OP", named: [] }
  writeFileSync(path, after)
  let r
  try {
    // One try around both children. The first cut returned from the `--check` catch before the
    // restore below could run, so a mutation that broke syntax stayed in the file and the *next*
    // case read it as its own baseline: its "restore" wrote the leftover back, and both its RED
    // and its GREEN described a tree the repository does not have (measured 2026-12-31 by a lane
    // that ran a syntax-breaking case first and then watched an unrelated member answer SYNTAX
    // with the first case's mutant still on disk).
    execFileSync("node", ["--check", file], { cwd: dir, stdio: "pipe" })
    r = spawnSync("node", ["--test", `--test-name-pattern=${pattern}`, "test/plugin.test.mjs"], {
      cwd: dir,
      encoding: "utf8",
      timeout: CHILD_MS,
      env: { ...process.env, CODAR_OFFLINE: "1", CODAR_PLUGIN_DISABLE_NATIVE: "1" },
    })
  } catch (e) {
    return { status: "SYNTAX", named: [String(e?.stderr ?? e).slice(0, 120)] }
  } finally {
    writeFileSync(path, before)
  }
  if (r.error) return { status: "TIMEOUT", named: [String(r.error.message).slice(0, 80)] }
  const named = misses(r.stdout || "")
  return { status: r.status === 0 ? "GREEN" : named.length ? "RED" : "RED-NOROW", named }
}

// Each group spells its own mutation: a member inside an alternation is deleted from the
// alternation, a character class loses one character, and the structural cases rewrite a call.
function mutation(group, member) {
  if (group.name === "NOMINAL_HEAD") {
    const cls = "/^[规则头者员机名率数段位单表次器]/"
    return (t) => {
      if (t.split(cls).length !== 2) return null
      const cut = cls.replace(member, "")
      return t.includes(member) ? t.replace(cls, cut) : null
    }
  }
  if (group.name === "send.machinery") return (t) => (t.split("|| machineryNamed(tail)").length === 2 ? t.replace("|| machineryNamed(tail)", "") : null)
  if (group.name === "balance.prose") {
    if (member === "points-road") return (t) => (t.split("if (saidBalanceRefusal(r)) throw new ApiError(`点数查询失败").length === 2 ? t.replace("if (saidBalanceRefusal(r)) throw", "if (false) throw") : null)
    if (member === "agent-road") return (t) => (t.split("if (saidBalanceRefusal(r)) throw new ApiError(`Agent 点数查询失败").length === 2 ? t.replace("if (saidBalanceRefusal(r)) throw", "if (false) throw") : null)
    if (member === "digit-fold") return (t) => (t.split('const raw = typeof v === "string" ? foldDigits(v.trim()) : v').length === 2 ? t.replace('typeof v === "string" ? foldDigits(v.trim()) : v', "v") : null)
    if (member === "decimal-shape") return (t) => (t.split("&& (typeof raw !== \"string\" || /^\\+?\\d+(?:\\.0+)?$/.test(raw))").length === 2 ? t.replace("&& (typeof raw !== \"string\" || /^\\+?\\d+(?:\\.0+)?$/.test(raw))", "") : null)
    return null
  }
  if (group.name === "NEGATORS" || group.name === "send.claimsSent") {
    const literal = group.anchor(member)
    const cut = member.startsWith("|") ? member : member.endsWith("|") ? member : `|${member}`
    const slim = literal.includes(cut)
      ? literal.replace(cut, "")
      : literal.replace(member, "").replace("||", "|")
    return (t) => (t.split(literal).length === 2 ? t.replace(literal, slim) : null)
  }
  if (group.name === "tokenOf.entity")
    return (t) => (t.split("^(?:&#[xX]?[0-9a-fA-F]+;)+$").length === 2 ? t.replace("^(?:&#[xX]?[0-9a-fA-F]+;)+$|", "") : null)
  if (group.name === "tokenOf.percent")
    return (t) => (t.split("^(?:%[0-9a-fA-F]{2}){3,}$").length === 2 ? t.replace("|^(?:%[0-9a-fA-F]{2}){3,}$", "") : null)
  const list = group.anchor(member)
  // a member is cut with the separator that stands beside it: the first and last
  // alternatives have one each, and a driver that only tried `|member` reported
  // the first member of every alternation as BADCONTEXT on its first run
  const cut = [`|${member}`, `${member}|`].find((c) => list.includes(c))
  if (!cut) return null
  const stripped = list.replace(cut, "")
  return (t) => (t.split(list).length === 2 ? t.replace(list, stripped) : null)
}

const argv = process.argv.slice(2)
// An argument this script does not know is exit 2, and a --group that selects
// nothing is too: a misspelt `--auditt` used to run the ordinary sweep and print
// a tally that looked like the audit's answer, and `--group does-not-exist`
// printed `TALLY {} members 0` with a 0 — the two shapes where the gate the
// caller believes they ran is the gate that did not run (2026-12-31 review).
// Every other script here already answers that way.
const KNOWN = new Set(["--group", "--quick", "--list", "--audit"])
const stray = argv.filter((a) => a.startsWith("-") && !KNOWN.has(a))
if (stray.length) {
  console.error(`member-sweep: unrecognized argument ${stray.join(" ")} (try --group <name>, --quick, --list or --audit)`)
  process.exit(2)
}
const only = argv.includes("--group") ? argv[argv.indexOf("--group") + 1] ?? null : null
if (argv.includes("--group") && !only) {
  console.error("member-sweep: --group wants a group name (--list prints them)")
  process.exit(2)
}
const quick = argv.includes("--quick")
const list = argv.includes("--list")
const chosen = GROUPS.filter((g) => !only || g.name === only || g.name.startsWith(`${only}.`))
if (only && !chosen.length) {
  console.error(`member-sweep: no group is named ${only} (or starts with it); --list prints the ${GROUPS.length} groups`)
  process.exit(2)
}
if (list) {
  for (const g of chosen) console.log(g.name, g.members.length, g.members.join(" "))
  process.exit(0)
}

// branches() splits an alternation at its top level, so `polic(?:y|ies)` is one branch and not
// three. `--audit` answers the question the first version of this driver could not: which words
// of a list nobody declared as a member (2026-12-31 review, asked by the lane that counted nine
// branches against eight members).
// `--audit` answers the question the first version of this driver could not: which branches of
// a list nobody declared as a member? (2026-12-31 review, asked by the lane that counted nine
// branches against eight members and found `polic(?:y|ies)` never swept.) The scan keeps paren
// and bracket depth, so `polic(?:y|ies)` is one branch.
const declared = new Map()
for (const g of GROUPS) declared.set(g.name, new Set(g.members))
function bodyOf(text, from) {
  let depth = 1
  for (let j = from; j < text.length; j++) {
    if (text[j] === "(") depth++
    else if (text[j] === ")") {
      depth--
      if (!depth) return text.slice(from, j)
    }
  }
  return text.slice(from)
}
function firstGroupBody(text) {
  const clean = text.replace(/^["'/]+/, "").replace(/["'/][gimsuy]*$/, "")
  if (clean.startsWith("(?:")) return bodyOf(clean, 3)
  // a list whose separators stand at the top level *is* the alternation; the quote and any
  // trailing regex fragment belong to the spelling, not to a branch (LATIN_LABEL opened with
  // `rate[ _-]?limits?`, so searching for a bracket picked the wrong group)
  let depth = 0
  for (const c of clean) {
    if (c === "(" || c === "[") depth++
    else if (c === ")" || c === "]") depth--
    else if (c === "|" && depth === 0) return clean.replace(/\(\?!?\?:$/, "")
  }
  if (clean.startsWith("(?:")) return bodyOf(clean, 3)
  const g = clean.indexOf("(?:")
  return g < 0 ? clean : bodyOf(clean, g + 3)
}
function alternatives(body) {
  const out = []
  let depth = 0
  let cur = ""
  for (const c of body) {
    if (c === "(" || c === "[") depth++
    else if (c === ")") {
      if (depth === 0) break
      depth--
    } else if (c === "]") depth--
    if (c === "|" && depth === 0) {
      out.push(cur)
      cur = ""
      continue
    }
    cur += c
  }
  out.push(cur)
  return out.map((x) => x.trim()).filter(Boolean)
}
if (argv.includes("--audit")) {
  // The first version of this mode compared the driver's own snapshot strings and printed
  // "0 holes" forever, even when the reader gained a word the snapshots had never heard of
  // (2026-12-31 review, the lane that added 落空 to `REFUSAL_STATE` and watched --audit stay
  // green). So it now reads the file: an anchor that no longer occurs in the source is DRIFT,
  // a member the anchor does not contain is PHANTOM, and a branch no member names is
  // UNDECLARED. Anything it cannot parse is counted as unparsed, not as covered.
  const files = new Map()
  for (const g of GROUPS) if (!files.has(g.file)) files.set(g.file, readFileSync(g.file, "utf8"))
  let holes = 0
  let parsed = 0
  for (const g of GROUPS) {
    const literal = typeof g.anchor === "function" ? g.anchor(g.members[0]) : null
    const text = files.get(g.file)
    if (!literal) {
      // a structural case (a character class, a call rewired) has no alternation to audit;
      // the full run still measures it, so it is skipped rather than counted as a hole
      console.log("SKIPPED  ", g.name.padEnd(22), "no whole-literal alternation to audit")
      continue
    }
    if (!text.includes(literal)) {
      holes++
      console.log("DRIFT    ", g.name.padEnd(22), "its anchor is not in the file any more")
      continue
    }
    const phantom = g.members.filter((m) => !literal.includes(m))
    if (phantom.length) {
      holes += phantom.length
      console.log("PHANTOM  ", g.name.padEnd(22), phantom.join("  ").slice(0, 200))
    }
    const list = alternatives(firstGroupBody(literal))
    if (list.length < 2) {
      holes++
      console.log("UNPARSED ", g.name.padEnd(22), "its alternation could not be split")
      continue
    }
    parsed++
    const named = declared.get(g.name)
    const missing = list.filter((b) => b && !b.includes("(?:") && !named.has(b) && !named.has(`|${b}`) && !named.has(`${b}?`))
    if (missing.length) {
      holes += missing.length
      console.log("UNDECLARED", g.name.padEnd(22), `${missing.length}/${list.length}`, missing.join("  ").slice(0, 300))
    } else console.log("covered  ", g.name.padEnd(22), list.length)
  }
  console.log(`audit holes ${holes} over ${parsed} parsed groups (${GROUPS.length} declared)`)
  process.exit(holes ? 1 : 0)
}

// runCase is exported so a row can drive one case; importing this file must not
// therefore run the whole sweep. It used to: the loop sat at module scope, so the
// test that imports `runCase` spent seven minutes sweeping and then hit its own
// budget (2026-12-31 review — the same shape as every other "a tool is only as
// good as the guard that keeps it from running itself").
const invokedDirectly = (() => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

function sweep() {
  const dir = scratch()
  const started = Date.now()
  const tally = {}
  const silent = []
  console.log("# member sweep, scratch", dir)
  for (const group of chosen) {
    const members = quick ? group.members.slice(0, 1) : group.members
    for (const member of members) {
      const mutate = mutation(group, member)
      const r = mutate ? runCase(dir, group.file, mutate, group.pattern) : { status: "BADCONTEXT", named: [] }
      tally[r.status] = (tally[r.status] ?? 0) + 1
      if (r.status === "GREEN") silent.push(`${group.name} ${member}`)
      console.log(`${group.name.padEnd(20)} ${String(member).padEnd(14)} ${r.status.padEnd(9)} ${r.named.join(" | ").slice(0, 150)}`)
    }
  }
  for (const t of TIGHTEN.filter((x) => !only || x.name.startsWith(only))) {
    const r = runCase(dir, t.file, (src) => (src.split(t.frm).length === 2 ? src.replace(t.frm, t.to) : null), t.pattern)
    tally[r.status] = (tally[r.status] ?? 0) + 1
    if (r.status === "GREEN") silent.push(`${t.name} ${t.row}`)
    console.log(`${t.name.padEnd(20)} ${t.row.padEnd(14)} ${r.status.padEnd(9)} ${r.named.join(" | ").slice(0, 150)}`)
  }
  rmSync(dir, { recursive: true, force: true })
  console.log("TALLY", JSON.stringify(tally), "members", Object.values(tally).reduce((a, b) => a + b, 0), "seconds", Math.round((Date.now() - started) / 1000))
  if (silent.length) console.log("SILENT\n  " + silent.join("\n  "))
}

if (invokedDirectly) sweep()
