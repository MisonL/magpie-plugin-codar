// The plugin's internal readers, kept out of index.mjs on purpose.
//
// OpenCode 1.x takes every export of the entry module for a plugin and
// refuses the package when one is not — and magpie runs OpenCode's provider
// plugins. The test hooks (the `testables` object) are an export, so they
// live here and index.mjs imports from this file; the entry module exports
// only the plugin function. Nothing here is a plugin entry: magpie never
// loads this file directly.

import { createHash } from "node:crypto"
import { guardedFetch } from "./guarded.mjs"
import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, relative, sep } from "node:path"

export const ID = "codar"

// Chat and the catalog go through the claw gateway; account, check-in and
// points go through kuaipaper. The desktop app splits them the same way:
// in main.cjs the target "speedai" takes the former, every other /v1/ the
// latter.
export const API = "https://api.claw.speedai.com"
export const ACCOUNT = "https://api.kuaipaper.com"

export const CATALOG_PATH = "/v1/codar/models"
export const ACTIVITIES_PATH = "/api/codar/activities/mine"
export const SIGN_PATH = "/v1/daily-sign"
export const SIGN_STATUS_PATH = "/v1/daily-sign/status"
const POINTS_PATH = "/v1/gettoken"
const AGENT_POINTS_PATH = "/v1/agent/balance"

// The User-Agent each request leaves with is Go's, because the plugin's own Go
// transport answers the official hosts (native.mjs): what request() sets below
// is dropped by the proxy, which writes the headers the desktop's sidecar
// writes. The string still matters on the fallback path — a platform with no
// native build — and each one is kept as the closest thing that path can claim:
//   - chat would be the Go sidecar on a real desktop, so the hook in index.mjs
//     (chat.headers) marks it "Go-http-client/1.1"
//   - catalog, account, check-in, points and activities are handed by 0.3.17's
//     Electron main to the same sidecar (cloud-network.cjs's fetchAuth posts
//     them to /api/desktop/cloud-auth-request), so on that wire they are Go's
//     too; "node" only names the Electron fetch path the app keeps for a host
//     outside its four, which these are not.
// The goal is for requests to look like the App's own traffic, not like an
// unfamiliar client.
export const UA_SIDECAR = "Go-http-client/1.1"
export const UA_DESKTOP = "node"

// Timing: magpie's Go side gives one usage read 20 seconds (plugin_usage.go's
// context.WithTimeout) and one check-in 2 minutes (workbuddy_checkin.go). The
// plugin's timeout has to fire first: if the host cuts the read off first,
// the card shows the host's timeout rather than the plugin's own "request
// timed out".
//
// Those 20 seconds cover more than this hook: before calling it the host runs
// fresh() and infoOf(), and infoOf runs the models hook when the cache is
// cold (host.js's info() has no time limit when no limit is given), while the
// plugin's usage budget only starts inside the hook and cannot cover that
// stretch. So the usage hook's worst case has to fit inside these 8 seconds:
// the four reads (two balances + check-in status + activities) are issued at
// the same instant, so the worst case is one TIMEOUT_MS, not two. The
// vendor's own client sends them the same way (app.asar's S0 runs
// /v1/gettoken, /v1/agent/balance and /api/user/self through allSettled);
// adding one more serially would double the worst case — 8 seconds of lead-in
// plus a 16-second hook busts the 20 seconds, and the card would show the
// host's deadline instead of the plugin's words.
//
// The check-in's serial vendor calls are up to five: the before-balance read,
// the daily-sign claim, the after-balance read, and the free-model campaign's
// GET followed by its POST when a claim is won. The worst case before the
// budget binds is five TIMEOUT_MS against a 25-second budget and the host's 2
// minutes. The budget is the overall cap; each single timeout is
// min(TIMEOUT_MS, what the budget has left), and once the budget is spent the
// remaining requests get 1 second. The tests do not read these constants;
// they measure the timeout each request received from the timer request()
// actually set, so "this path switched to a different number" gets caught.
//
// The usage path's four reads are issued at the same instant (four opts()
// calls in a row inside the Promise.allSettled array literal, with no await
// between them), so left() always gets the whole TIMEOUT_MS today — the
// budget and the 1-second floor on this path clamp nobody; they are ceilings,
// not branches that get taken (setting the floor to 0 is all green too, so
// this is not a gap in the tests). What really needs pinning on this path is
// "each of the four gets that cap", and the tests measure it from the timers
// request() set. What actually uses "what the budget has left" is the
// check-in's serial reads: when the earlier read is slow, the later
// ones get only the smaller share, at least 1 second.
export const TIMEOUT_MS = 8000
export const CHECKIN_BUDGET_MS = 25 * 1000
export const USAGE_BUDGET_MS = 18 * 1000
export const HOST_USAGE_DEADLINE_MS = 20 * 1000
export const HOST_CHECKIN_DEADLINE_MS = 120 * 1000

// MAX_TIME_MS is the largest time that survives the whole trip to magpie.
// Two ceilings matter, and the lower one wins: JS's Date.toISOString() throws
// past 8.64e15 ("Invalid time value"), and magpie's own side parses the ISO
// string with Go's RFC3339 layout, which has four year digits — a "+275760-…"
// string parses to zero and the time is dropped in silence. 253402300799999
// is 9999-12-31T23:59:59.999Z, the last instant both accept.
export const MAX_TIME_MS = 253402300799999

// safeTime is a stated number of milliseconds when it is a time magpie can
// read (see MAX_TIME_MS), and 0 — "not stated" — when it is not: not a
// number, not positive, or past the last instant both ends accept. A time
// past the calendar is not clamped to it: 9999-12-31 is not a moment the
// vendor stated, and rounding an unwritable time to a wrong one is what
// every other field here refuses to do. 0 is what makes the caller leave the
// field out — and what keeps the host's `new Date(ms).toISOString()` from
// throwing RangeError on a "+275760-…". Each caller bounds the wait first
// (secsOf and the per-window caps), so this is the last gate, not the first.
export const safeTime = (ms) => {
  // A boolean or an array is not a time: Number(true) is 1 and Number([3600])
  // is 3600, and an invented instant is worse than none — the card would say
  // a moment in 1970 that the vendor never stated. numOf is that rule, and it
  // still reads a number or a string that says one.
  const n = numOf(ms)
  return isFinite(n) && n > 0 && n <= MAX_TIME_MS ? n : 0
}

// MAX_WAIT_SECS is the longest wait a card can say: a wait past the last time
// magpie can read (year 9999). humanSecs says one past it as nothing —
// "1.1574074074074072e+303 天后" is not a thing a card says — and the seconds
// the plugin hands it are already bounded by that window's own cap.
const MAX_WAIT_SECS = MAX_TIME_MS / 1000

// numOf is a vendor field as a number, read the way its own client reads one
// (app.asar's Po): a number, or a string that says one. A boolean, an array
// or an object is not one — Number(true) is 1 and Number([3600]) is 3600, and
// a made-up second is a made-up wait. NaN when there is no number.
// A string has to *say* a plain decimal: the same rule `balanceOf` was hardened
// with, now on the shared road, because `Number` swallows "0x48C20" (a wait of
// 3 days 10 hours the vendor's 24-hour window cannot produce, and magpie holds
// until then), "0b11111111" and "1e6". Reading those was the
// expensive side twice over: a next-ask moment nobody stated, and a context
// window of 1048576 written into the host's model list from "0x100000". JSON's
// own exponent spellings arrive as numbers, so they are unaffected (2026-12-31
// review; the balance road found this one first, on 2026-12-31).
// A full-width decimal is folded to its ASCII digits *before* that test, so
// 「１０００」 is the figure it says and not a rejected string: `balanceOf` folds
// the same way on purpose, and three rows hold it (the wait, the balance, the
// model size). The sentence above listed full-width digits with the refusals
// until a review measured numOf('１２３') === 123 and balanceOf('１２３') === 123
// against it (2027-01-01).
const DECIMAL_TEXT = /^[-+]?(?:\d+(?:\.\d+)?|\.\d+)$/
export const numOf = (v) => {
  if (typeof v === "number") return v
  if (typeof v !== "string") return NaN
  const said = v.trim().replace(/[\uff10-\uff19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
  return DECIMAL_TEXT.test(said) ? Number(said) : NaN
}

// exactlyWhole says a figure is one a card can write down as itself: an integer
// the double holds exactly. Past 2^53 the printed number is no longer the one the
// answer carried — 「token": 9007199254740993」 arrives as 9007199254740992, and a
// 300-digit run as "1e+300" — which is the expensive side this file keeps naming:
// a number the vendor did not give, and not a readable one either (2027-01-01
// review, measured through usage: 「1e+21 点 可用」 / 「免费使用中，已用 0 / 1e+21」).
// Whole and writable down — and deliberately *not* non-negative. An attempt was made to
// pull the sign floor in here, on the argument that three callers each kept their own and a
// question answered in three places is this file's standing defect. A row refused: the
// activities endpoint sends a negative to mean "no number", and `runningActivities` must
// keep that campaign while dropping the one that says 0 (2026-11-27 review, re-measured
// 2027-01-01 — with `n >= 0` here, `a negative remaining quota keeps the free-model row`
// went red because a sentinel and an unreadable string had become the same answer).
// So: this predicate says "can the card write this number down", nothing more.
const exactlyWhole = (n) => Number.isInteger(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER
// countable is numOf for the figures this plugin prints and subtracts (the two
// quotas of a free-model activity, beside the balances): NaN when the field says
// no number the card can write, which every caller already reads as "not stated".
export const countable = (v) => {
  const n = numOf(v)
  return exactlyWhole(n) ? n : NaN
}

// codeOf is a vendor business code as the vendor's own client reads it
// (app.asar's ft: `const o = Number(e.code)`). Unlike a balance or a wait,
// the client counts every value Number() can read — null and "" are 0, true is
// 1, [] is 0, [400] is 400 — and refuses any finite code that is not 200.
// Reading those as "no code" (which numOf does, and which is right for a
// balance) turned a refusal into a balance of 0 and a failed check-in into a
// claim. Objects are still not read: Number() would call valueOf/toString and
// a hostile body could throw out of a hook; they answer NaN, "no code", as the
// client does when the field is missing. Answers come from JSON.parse, so an
// array's elements are plain values.
// refusedCode reads a business code as a refusal: any code the answer stated
// that is not 200. NaN is "no code" — the field is absent, or its shape is
// not a code — while Infinity is a code: JSON `1e999` parses to it, and a
// gate written as `refusedCode(code)` read it as absent
// and accepted the refused answer (a catalog, a balance, a claim).
export const refusedCode = (code) => !Number.isNaN(code) && code !== 200

export const codeOf = (v) => {
  if (typeof v === "number") return v
  if (typeof v === "string" || typeof v === "boolean" || v === null || Array.isArray(v)) {
    try {
      return Number(v)
    } catch {
      return NaN
    }
  }
  return NaN
}

// plain is a value that is a map: an object, but not an array (an array is
// an object too, and writing a named field on it would be JSON.stringify'd
// away) and not null. What the host builds a config model from, and what a
// vendor record has to be to be read field by field.
export const plain = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v)

// secsOf is a vendor field as a number of seconds, or 0 — "not stated" — when
// it is not one: a value that is not a number (numOf), a zero, or a negative.
// A zero reads as "not stated" because a window with no wait is drawn in its
// own words ("现在可以领"), not as a time. What a particular window will trust
// is not this function's business: the check-in caps a wait at the day it can
// produce (checkinWaitSecs, 26 hours since the 2026-12-31 review — it used to
// say a week, which let a claimed day sit six days past its own reopening),
// and every time goes through safeTime before a card sees
// it — a number past the calendar comes out of there as 0, not as year 9999.
export const secsOf = (v) => {
  const n = numOf(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

// MAX_CHECKIN_WAIT_SECS is the longest wait the daily check-in can name.
// Codar's day is a rolling 24 hours — two consecutive answers were exactly
// 24.00 h apart, and the stated retry_after measures ≈ 23 h — so a number past
// a day plus slack is not a next-claim time this window produces. The bound was
// a week, which read as a *ceiling* on nonsense (1e9 is 31 years) while letting
// 6 days settle the day: `until` is the moment this answer stops holding, so a
// 6-day `until` beside 「今天已领」 means magpie does not ask again for six days
// that each reopen in 24 hours — up to six claims lost, each stated as landed.
// That is the expensive side, and the row that pinned it said so out loud
// (2026-12-31 review: "a wait the window can produce — up to a week — is handed
// on as it is"). Above a day and a bit the number is now treated as one we
// cannot use, like a missing one: the card falls back to the short trust floor
// and asks again, which costs a request and buys back the day.
const MAX_CHECKIN_WAIT_SECS = 26 * 3600
export const checkinWaitSecs = (v) => {
  const n = secsOf(v)
  return n > 0 && n <= MAX_CHECKIN_WAIT_SECS ? n : 0
}

// ALREADY_CLAIMED is how the vendor words "this day is already claimed": its
// 400 says "24小时内仅可领取一次", and the same words on an answer that names
// no code mean the same thing. Its answers come back in English too (the
// status endpoint's "Already signed" is one), so both languages are read
// here, and the pairing in the check-in (a 400 beside a readable retry_after)
// covers a wording this list has never seen.
//
// "24小时" alone is not the phrase: a maintenance notice ("预计24小时后恢复")
// says 24 hours about something else, and reading it as "already claimed"
// settles the day off an outage. The digit is anchored so a bare "24小时" in
// "124小时" is not the window either, and next to the window the claim has to
// be said with the qualifier (仅/只能/才) or the "一次" — rather than the
// window merely being followed somewhere by "领取/签到":
// "24小时后可恢复领取" and "24小时内暂停签到" are about something else too. A
// sentence that says "仅可领取一次" with no window is the claim statement
// itself (the vendor has worded it both ways), so that branch stands alone.
// The Chinese "today already signed" spellings are here too (今日已签到,
// 已经签到过了, 今日已领取, 已签到，请勿重复签到): read as none of them, a
// 200 saying so became "just claimed" and the credit was read off a day that
// had already been settled.
// The vendor states the day two ways, and the two halves are not interchangeable.
//
// CLAIM_DAY says *this day landed*. CLAIM_RULE states a cap — 「24小时内仅可领取一次」,
// 「每日仅可领取一次」, 「重复签到不加分」 — which is a rule about the account, not a fact
// about today: a status body whose boolean says `isSigned:false` and whose prose says a
// rule has not claimed anything. The check-in's roads may settle on a rule (the attempt
// cannot land again today either way); the card's row must not draw 今天已领 from one
// (2026-12-26 review: deriving the row's list wholesale from the hook's turned
// 「今日未签到，每日仅可领取一次」 into 今天已领 on both readers while the vendor's own field
// and its own first clause both said the day was open — the most expensive direction).
const CLAIM_DAY =
  /(?:今[日天]|本次)[^。；;！？!?，,、]{0,6}?(?:已|已经)(?:签到|打卡|领取|签过|领过|领到|领(?![\u4e00-\u9fff])|领(?=[了过完]))(?:过|了|完|完成)?|(?:已|已经)(?:签到|打卡|领取|签过|领过|领到)过|领取完毕|already\s+(?:claimed\b|signed\b[^.!?]{0,24}?\btoday\b|checked\s+in\b|checked\b[^.!?]{0,24}?\btoday\b)|(?<!\b(?:not|never)\s)(?:checked(?:\s*in|-in)?|signed(?:\s*in|-in)?|claimed)\b[^.!?;]{0,12}?\btoday\b|(?:checked(?:\s*in|-in)?|signed(?:\s*in|-in)?|claimed)[^.!?;]{0,12}?\balready\b|(?:today|it)\b[^.!?;]{0,20}?(?:is|was|has\s+been)\s+(?:checked|signed|claimed)/i
export const CLAIM_RULE = /(?<!\d)24\s*小时(?:内)?[^。；;]{0,8}?(?:(?:仅|只能|才)\s*可?\s*(?:领取|签到)|(?:领取|签到)\s*(?:一次|1\s*次))|(?:仅|只能)可?(?:领取)?一次|once\s+(?:every|in|per)\s+(?:a\s+)?(?:24\s*(?:hours?|h)|day)|(?:今[日天]|每天)[^。；;]{0,6}(?:限|仅限|只能)[^。；;]{0,4}(?:一次|1\s*次)|(?:请?勿|无需|不用|不必)?重复(?:签到|领取)/i
export const ALREADY_CLAIMED = new RegExp(`${CLAIM_DAY.source}|${CLAIM_RULE.source}`, "i")

// NOT_CLAIMED is the day stated as open: 「今天还没有签到」, 「尚未领取」, 「活动尚未开始」,
// "You have not checked in today". The check-in's denial gate (index.mjs's
// claimDenied) knew only the *negated* already-claimed wording ("You have not
// already claimed today"), so a body that states the plain fact beside code:200 or
// success:true settled the day: magpie stopped asking and the claim was lost.
//
// Every branch names the day or the check-in itself, because the first version
// did not and the re-review measured the over-reach: 「今天已签到，昨天还没签到」 and
// "Checked in successfully. The bonus is not claimed yet." read as an open day —
// a day that had landed was denied by a clause about something else, which is the
// same defect in the opposite direction and costs a retry storm instead of a claim
// (2026-12-24 re-review). So the Chinese branch needs 今日/今天/本次 as the subject
// (the gap stops at a comma, so a second clause cannot borrow it), a whole-sentence
// bare statement, or the window's own opening (「活动尚未开始」); the English branch
// needs a person or today as the subject.
//
// These spellings are the class rather than a measured answer: the vendor's
// measured words for an open day are a 400 with a retry_after, not prose beside a
// success code, and ALREADY_CLAIMED still outranks this list (see claimDenied).
// The bare English branch — the whole sentence, no subject — is part of that class:
// 「Not claimed yet」 is what a body says when it says nothing else, and the
// subject-anchored branch alone let it through (2026-12-25 review; 188e6ff answered
// `failed`, the first cut of this branch answered `claimed`).
export const NOT_CLAIMED = /(?:(?<!(?:新|老|各|每|全|任何|任一|任意|一些|有的|个别|其余|若干|他人|别人|某些|其他|别的|其它|每个|每位|每一位|任何一位|各类|各种|各个|某个|那个|这些|那些|大量|多数|少数|多个|一个|两个|几个|普通|所有|全部|全体|部分)(?:的|位|个|名|类|来)*(?:账号|用户|账户|会员|你|您))(?<!(?:注册|实名|已签到|已领取|未领取|签到|领取|登录|付费|免费)(?:的|位|个|名|类|来)*(?:账号|用户|账户|你|您))(?:今[日天]|本次)|(?<!(?:新|老|各|每|全|任何|任一|任意|一些|有的|个别|其余|若干|他人|别人|某些|其他|别的|其它|每个|每位|每一位|任何一位|各类|各种|各个|某个|那个|这些|那些|大量|多数|少数|多个|一个|两个|几个|普通|所有|全部|全体|部分|注册|实名|已签到|已领取|未领取|签到|领取|登录|付费|免费)(?:的|位|个|名|类|来)*)(?:您|你|账号|用户|账户))(?:(?:已|早|还|尚|仍|依旧|仍然|并|也|都|的|今天|今日|目前|暂时|完全|根本)[，,：:\s]*|[，,、：:\s（(【\[「『“"《〈])*(?:未|没(?:有)?)(?:曾|能|被)?\s*(?:签到|打卡|领取|签过|领过|领到|领(?![\u4e00-\u9fff])|领(?=[了过完]))(?:过|了|完|呢|吗|吧|哈|呀|啊)*(?=$|[。；;！？!?，,、：:\n（(【\[「『“"《〈）)】\]」』”"》〉])|^(?:还|尚|并)?(?:未|没(?:有)?)(?:曾|能)?\s*(?:签到|打卡|领取|签过|领过|领)(?:过|了)?[。，,、！!？?\s]*$|(?:^|\b)(?:i|we|you|they|the account|today)\b(?:[^.!?;]|\.(?=[0-9])){0,24}?\b(?:have\s+|has\s+|had\s+|was\s+|were\s+|is\s+|are\s+)?(?:not|never|(?:have|has|had|was|were|is|are|did)n['\u2019]t)\b(?:[^.!?;]|\.(?=[0-9])){0,16}?(?:checked\s*in|signed\s*in|claimed)|^(?:no[,.]?\s*)?(?:i|we|you|they|it|today|the\s+day)?\s*(?:have\s+|has\s+|had\s+|still\s+)*(?:not|never)\b[^.!?;]{0,10}?(?:checked\s*in|signed\s*in|claimed)\b(?:\s+(?:yet|already))?\b(?:[^.!?;]{0,12}?\btoday\b)?(?:,?\s*(?:but|however|不过|但是)?\s*(?:yesterday|last\s+time|前一天)?)?[.,;!?\s]*$|(?:签到|领取|活动)[^。；;！？!?，,]{0,4}?(?:尚未|还未|还没|未)(?:开始|开放|解锁|开启)|the\s+(?:check-?in|claim)\b[^.!?]{0,12}?\bnot\s+(?:open|available|started|yet)\b/i

// MAX_SCRUB_CHARS is how much of a vendor's string the cleaners look at.
// cleanText and scrubLine both run global regexes over vendor text, and V8's
// engine recurses while matching them: measured 2026-11-03, an 8 MB run of
// "eyJ"+"a " (or of one long word, or of a bare HS256 signature) throws
// RangeError "Maximum call stack size exceeded" out of the usage hook, and an
// 8 MB name of newlines or control characters took 2.5 s to fold. The same
// text clipped to 8k runs in about a millisecond. A card shows 120 characters
// and a 400-character message; 8k leaves room for a vendor that pads its
// prose, and a credential a server quotes back sits where its message is.
export const MAX_SCRUB_CHARS = 8192

// SK_BODY, ASSIGN_BODY and BEARER_BODY are three credential bodies the pass reads with
// boundaries around them, spelled ONCE: `scrubShapes`, `modelCredential` and `gluedShape`
// (below, with the boundaries taken off) all read these strings. A shape kept in a second
// copy is the drift this file has been shown repeatedly — the 2027-01-01 re-review found the
// glued guard's own `sk` tail had drifted to `{12,}` while the pass kept `{8,}`, so a
// nine-character key glued into a word was shipped whole and the parity row stayed green.
// the marker, the run, and the body assembled: `SK_RUN` is shared with the guard below so
// the width cannot drift into two answers again
const SK_MARK = "(?:sk|pk|rk)[-_]"
const SK_RUN = "[A-Za-z0-9_-]{8,}"
const SK_BODY = SK_MARK + SK_RUN
const ASSIGN_BODY = "(?:api[_-]?key|apikey|access[_-]?token|secret[_-]?key)\\s*[:=]\\s*[\"']?[A-Za-z0-9._~+/-]{8,}[\"']?"
const BEARER_BODY = "Bearer\\s+[A-Za-z0-9._~+/-]{20,}"
// `"(?<![\\w-])"` is the same pattern a literal writes: the doubled backslash is what a
// RegExp source needs, a single one is a backspace (AGENTS.md, thrice bitten).
const SK_SHAPE_RE = new RegExp("(?<![\\w-])" + SK_BODY + "(?![\\w-])", "g")
const ASSIGN_SHAPE_RE = new RegExp("(?<![\\w-])" + ASSIGN_BODY, "gi")
const BEARER_SHAPE_RE = new RegExp("(?<![\\w-])" + BEARER_BODY + "(?![\\w-])", "g")

// ISSUER_KEYS are the published key prefixes whose own documentation spells the
// literal out: a GitHub, Slack, AWS or Google key is the same accident as an
// `sk-` one. The list is ONE source read by both roads that meet a credential —
// the card scrubber and the catalog gate — because a shape held in two copies is
// the drift this file keeps being shown: 2027-01-01 added these prefixes to
// `modelCredential` and left `scrubShapes` without them, so a refusal sentence
// quoting 「aws key AKIAABCDEFGHIJKLMNOP rejected」 reached the card whole while
// the same string in a model id was refused (the lane re-read this round's own
// entry and walked the two roads with the same fixture). Built from a source
// string, so every backslash below is doubled on purpose: a single one is a
// backspace in a JS string and a pattern that matches nothing (AGENTS.md, thrice
// bitten). Each entry is a literal prefix plus a run, never a bare class, so an
// ordinary name cannot fall into it.
// An entry is `{ before, body, after }` rather than one anchored string, because the glued
// guard needs *these* bodies with the boundaries taken off: a guard holding its own copy of
// the list would be the third spelling of a table this file has now made one twice.
const ISSUER_KEYS = [
  { before: "(?<![\\w-])", body: "(?:gh[pousr]|xox[baprs])[-_][A-Za-z0-9_-]{8,}", after: "" },
  { before: "(?<![0-9A-Za-z])", body: "(?:AKIA|ASIA)[0-9A-Z]{12,}", after: "(?![0-9A-Za-z])" },
  { before: "(?<![0-9A-Za-z])", body: "AIza[0-9A-Za-z_-]{30,}", after: "(?![0-9A-Za-z])" },
]
const ISSUER_KEYS_RE = new RegExp(ISSUER_KEYS.map((k) => k.before + k.body + k.after).join("|"), "g")

// MAX_MODELS is how many models one vendor catalog may bring back. The host
// passes a hook's answer to Go as a single JSON line and kills the whole
// plugin host — every plugin in it — when that line passes 32 MiB
// (host.go's maxWireLine); an unbounded list is a way for a vendor to take
// the host down with data rather than with a bug. Codar lists 20 (2026-11-21;
// it listed 15 on 2026-11-07).
//
// The same number bounds the entries catalogOf looks at, not just the ones it
// keeps: with the cap on kept records only, a list whose every record is
// malformed — a shape the vendor could send by accident — was walked to the
// end, entry by entry, for nothing. Every real catalog is far below this.
// MAX_TOKENS is the largest token count a record may state (a context window
// or a reply ceiling). Well above any real window (the vendor's largest is
// 2M); a bigger number is treated as the vendor saying something we cannot
// use, not as a size to plan for.
const MAX_TOKENS = 10_000_000

export const MAX_MODELS = 2000

// MAX_ACTIVITY_WINDOWS is how many free-model activities go on the card.
// The same wire limit applies to the usage answer, and the card has room for
// a handful of rows; Codar has run at most two activities at a time.
export const MAX_ACTIVITY_WINDOWS = 20

const CLAUDE = "@ai-sdk/anthropic"
export const OPENAI = "@ai-sdk/openai-compatible"

// tokenOf is the key this sign-in carries, or "" when there is none or it is
// not one we can send. A key with anything but visible ASCII in it would put
// the whole value into a fetch error message ("…is an invalid header value"),
// which magpie logs and shows; it is refused here, before it can be echoed.
// An oauth sign-in (the one a login or a renewal that could renew one saves)
// keeps the same JWT under access; one saved before that field existed has it
// under refresh, so both are read.
export const tokenOf = (auth) => {
  // only a string is a key: `String(123)` would hand the host "123" to send,
  // and `String(["…"])` a key nobody typed. A damaged plugin-auth.json then
  // reads as "no key", which the sign-in messages can explain.
  // an empty access is not a credential: `??` kept it and hid a usable
  // refresh beside it (2026-11-28 review)
  const raw = keyPick(auth)
  const token = typeof raw === "string" ? raw.trim() : ""
  // A run of character references or escapes is the shape a smuggled value
  // arrives in, not the shape of a key: the roads that *recognise* a credential
  // decode these, so a road that sends them would send a string the vendor can
  // only answer 401 to (2026-12-31 review). Visible ASCII alone was the gate.
  const encodedRun = /^(?:&#[xX]?[0-9a-fA-F]+;)+$|^(?:%[0-9a-fA-F]{2}){3,}$/
  const entitySpelling = /&#[xX]?[0-9a-fA-F]+;/
  return token && /^[\x21-\x7e]+$/.test(token) && !encodedRun.test(token) && !entitySpelling.test(token) ? token : ""
}
// keyPick is the one choice of "which field is this record's key" — both
// readers ask it the same way now, and they used to differ by one operator:
// `||` in tokenOf, `??` in unusableKey, so a record with an empty access and a
// damaged refresh was "no login info" to one and "the key is unreadable" to the
// other, and the person was sent to sign in again for a credential that is
// there (2026-12-31 review). An empty access is not a credential: that is the
// 2026-11-28 rule, and the third arm had simply never been given it.
const keyPick = (auth) =>
  auth?.type === "api" ? auth.key : auth?.type === "oauth" ? auth.access || auth.refresh : auth?.access || auth?.refresh

// unusableKey is a key that is there but cannot be sent: a missing one is a
// different answer, and telling the user to "sign in again" for an empty one
// sends them to the wrong place.
export const unusableKey = (auth) => {
  const raw = keyPick(auth)
  return typeof raw === "string" && Boolean(raw.trim()) && !tokenOf(auth)
}

// keptToken is a token the plugin will hand the host as a working sign-in:
// visible ASCII with no whitespace (a header cannot carry it otherwise) and
// not one the token itself says has run out. The vendor is still the one that
// checks it; this refuses the shapes that would be saved and then fail on
// every request, which the host would retry rather than ask for a sign-in.
const keptToken = (said) => {
  const token = typeof said === "string" ? said.trim() : ""
  return token && /^[\x21-\x7e]+$/.test(token) && !expired(token) ? token : ""
}

// payloadOf is a JWT's claims, or null when the string is not one. No
// verification: the vendor is the one that checks the signature; we read it
// for the account name and the expiry the token itself carries.
export function payloadOf(token) {
  const parts = String(token ?? "").split(".")
  if (parts.length !== 3) return null
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/")
    const json = Buffer.from(b64, "base64").toString("utf8")
    const claims = JSON.parse(json)
    return claims && typeof claims === "object" ? claims : null
  } catch {
    return null
  }
}

// USERNAME is what an account name looks like: anything a person would pick
// — letters of any script, digits, dot, dash, underscore — up to 64
// characters, and no whitespace. A claims' username is vendor-signed data
// that the vendor may quote back on the card as the account's name; one that
// is a JWT (or any other dot-separated base64 run) is not a name and is not
// shown nor sent as one.
// What a name looks like once cleaned (the card shows cleanText's answer),
// with a space in it when a control character was there.
const USERNAME = /^[\p{L}\p{N}._ -]{1,64}$/u
export const usernameOf = (token) => {
  const u = payloadOf(token)?.username
  if (typeof u !== "string" || !USERNAME.test(cleanText(u))) return ""
  // a name has no JWT in it: the eyJ header, or three dot-separated base64url
  // segments where the last is long enough to be a signature. Long letters
  // alone ("AlexanderHamilton") are a name.
  const parts = u.split(".")
  if (/eyJ[A-Za-z0-9_-]{8,}/.test(u)) return ""
  if (parts.length >= 3 && parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part)) && parts[parts.length - 1].length >= 16 && parts[0].length >= 8) return ""
  // the name that was validated is the name returned: a claim carrying a NUL,
  // a zero-width space or a bidi override passed the cleaned test and came
  // back raw, which two different accounts could share as one cache key
  // (2026-11-28 review)
  return cleanText(u)
}

// expSeconds is a token's exp as the vendor's client reads it (app.asar's
// Zh): a number, or a string that says one; NaN when it states none.
const expSeconds = (token) => numOf(payloadOf(token)?.exp)

// expiresAt is when the token says it runs out (ms), or 0 when it says
// nothing. A token past it is not sent: every endpoint would answer 401 and
// the card would say "check-in failed" instead of "sign in again". The exp
// is read the way the vendor's client reads it (app.asar's Po): a number,
// or a string that says one — a string exp read as "no expiry" would send a
// token the vendor already counts as expired, and the card would say the
// check-in failed instead of asking to sign in again.
// A stated exp of 0 is the epoch, not "says nothing": it is a time that has
// passed, so it is handed back as a time (and read as expired). That is why
// the reading is "> 0" and not ">= 0" — 0 is both a real instant and the
// value expiresAt uses for "not stated", and only the sign tells them apart.
export function expiresAt(token) {
  const n = expSeconds(token)
  if (!Number.isFinite(n) || n <= 0) return 0
  // safeTime, not the bare product: an exp past the calendar (1e308 seconds,
  // or one that multiplies past MAX_TIME_MS) is not a moment magpie can
  // write — `new Date(ms).toISOString()` throws and Go's four-digit RFC3339
  // reads it as zero (2026-12-19 review). It is the same answer as "the
  // token states no expiry", which every other time reader gives.
  return safeTime(n * 1000)
}

// expired says whether the token has run out, as that same client decides
// (app.asar's Zh: `i*1e3 - t <= 0 ? "expired"`): a stated exp in the past is
// expired — the instant itself included, hence `>=` — while a token that
// states no exp is not declared expired here (that client calls it "unknown",
// and the vendor is the one to answer). A stated exp of 0 is the epoch, so it
// is expired; that is the one case the "0 means not stated" reading of
// expiresAt could not tell apart, which is why this function reads the claims
// itself rather than asking expiresAt.
export const expired = (token) => {
  const n = expSeconds(token)
  return Number.isFinite(n) && Date.now() >= n * 1000
}

class ApiError extends Error {
  constructor(message, status, { code = "", retryAfter = 0, body = null } = {}) {
    super(message)
    this.status = status
    // the parsed answer the refusal carried, when it was JSON: a check-in
    // may still be "already claimed" spoken in a 400 body, and the status
    // alone cannot tell that.
    this.body = body
    // the vendor's business code, where its refusal named one: `code` at the
    // top level or `detail.code` (see errorCodeOf). The 403 the gateway
    // answers with `account_restricted` is the one the hooks read it for.
    this.code = code
    // how long the refusal lasts, in seconds, when the vendor said so in a
    // Retry-After header; 0 when it said nothing.
    this.retryAfter = retryAfter
  }
}

// saidNo reads a vendor's boolean-ish refusal flag: the vendor's activity
// endpoint answers `success: false`, and a JSON API may spell the same thing
// as the string "false", 0, or "no" (app.asar reads it with its own truthy
// test). Only those count: an absent flag is not a refusal, and any other
// value (a number, an object, "ok") is not one either.
export const saidNo = (v) => v === false || v === 0 || (typeof v === "string" && /^\s*(?:false|0|no)\s*$/i.test(v))
export const signedOut = (e) => {
  // 401 and 403 both mean the credential is no good: this vendor answers 403
  // for a dead sign-in (measured on the account's own gateway), and the card
  // keeps the re-login mark that is the only thing the person can act on. A
  // bare 403 from a WAF in front of the vendor reads the same way, which is a
  // cost accepted: a restriction is read before this everywhere it matters
  // (`restricted`/`restrictedWithin`), and mistaking a page in front of the
  // vendor for the vendor is not something this call can tell apart.
  return e?.status === 401 || e?.status === 403
}

// restricted is a refusal about the account rather than its sign-in: the
// vendor's `account_restricted` answers 403 while the token is valid, so
// telling the user to sign in again sends them to a fix that cannot work.
// Read from the business code the answer carried, or from a message that
// names that code; a bare "access is restricted" is not enough — any endpoint
// may say it about something else, and the card would then send the user past
// the sign-in step to support.
export const restricted = (e) => restrictedWord(e?.code) || restrictedWord(e?.error?.code) || /account[_ ]restricted|api access is restricted/i.test(e?.message ?? "")

// client_not_supported is the vendor's client-identity refusal: the login
// credential is issued for Codar's own client, and the vendor's sentence
// tells other clients to use an API key (measured 2026-11-20 on the gateway:
// 403 {"detail":{"code":"client_not_supported","message":"This login
// credential is restricted to Codar. Use an API key for other clients."}}).
// Signing in again does not change it and Codar support cannot lift it — the
// plugin does not impersonate the client — so every hook that reads it says
// the same sentence and stops there, instead of reading it as an expiry.
export const CLIENT_GATED = "科搭限制登录凭据仅限其客户端使用（client_not_supported）；请使用厂商支持的 API key，或联系科搭支持"
// ACCOUNT_RESTRICTED is the vendor's other gate: this account may not use the
// API at all, whatever client it comes from. Measured, not assumed — a real
// chat request answered 403 `{"detail":{"code":"account_restricted"}}` on
// 2026-12-06. The card already said this in Chinese in five places while the
// chat path handed the host the vendor's English; one constant, both roads.
export const ACCOUNT_RESTRICTED = "账号 API 访问受限（account_restricted），请联系科搭支持"
// restrictedSaid is the account restriction as a raw answer body names it,
// the counterpart of clientGated for the body a chat refusal arrives in.
export const restrictedSaid = (said) =>
  /account[_ ]restricted|api access is restricted/i.test(typeof said === "string" ? said : "")
// The answer may name the refusal in a field (`code`/`detail.code`, as the
// gateway does today) or only in the vendor's own sentence, as a rewritten
// body does: both are the same refusal, and reading only the field let a 200
// beside the sentence settle a check-in that never landed.
// restrictedWord says a business word is the account restriction, the way
// clientGated reads the client gate: case-insensitive, since the gateway has
// rewritten words to upper case on other endpoints. A strict lowercase
// compare let ACCOUNT_RESTRICTED fall through to a generic failure.
export const restrictedWord = (word) => typeof word === "string" && word.trim().toLowerCase() === "account_restricted"
// expiredWord is the shared list of the words that name the sign-in's death.
// It was spelled out inline in nine places (one of them the usage card's,
// which left `token_invalid` out and drew 「今天已领」 over a dead
// credential); a reader that wants the expiry now asks here (2026-12-19
// review).
// NO_ERRORS and failureSaid are the vendor\u2019s own words about a failed
// request. A success note often carries an error word anyway (「签到成功，无异
// 常」), so the denial of the error is cut before the failure list is read;
// only error-shaped nouns are cut — "no points were added" is a different
// statement and must stay readable.
// The scrubber that keeps "no errors were logged" from reading as a refusal. It runs
// before the word lists, so a sentence that *reaffirms* an error with a second negation —
// 「不是没有错误」 — is scrubbed to 「不是」 and reads as no refusal (2026-12-25 review:
// known and accepted; no vendor sentence of that shape has been seen, and a reader that
// counted negations would need one it does not have).
export const NO_ERRORS = /(?:没有|无|未|没)(?:发现|检测到|遇到|出现)?\s*(?:任何)?\s*(?:错误|异常|故障|报错)|\b(?:with\s+no|without|no|zero)\s+(?:any\s+)?(?:errors?|exceptions?|issues?)\b/gi
// failureSaid says the vendor named a failure in its sentence. Positive and
// negative signals in one sentence read as failure: 成功 inside 不成功, 未成功,
// "not been successful", "did not succeed", "签到成功？否" all say the request
// did not land, and a vendor refusal text carries the success word inside the
// negation — the same characters that spell an affirmation. A negation can sit
// before or after the success word, inside one sentence; the English
// pre-negation stops at a comma ("No errors, check-in successful" is a
// success), because a Chinese comma joins one sentence\u2019s clauses and the
// English one does not. The rate-limit, maintenance and gateway wording is
// here too: 「请求过于频繁」 and "please try again" are a retry-later, never a
// claim; the send refuses on the refusal tier and lets advice ride with a
// sent code (see the tier note below).
//
// This is one reader for every answer that can name its own failure: the
// daily check-in (index.mjs) and the SMS send, whose stated success word is 0
// and which therefore cannot be gated on the code alone (2026-12-19 review —
// the send read only codes and flags, so {"code":0,"message":"发送过于频繁，请稍后
// 再试"} answered the page 验证码已发送 and started its countdown over a code the
// vendor had refused to send).
//
// Every rule reads at most MAX_SCRUB_CHARS of the sentence (the constant
// records why), and the day-statement checks share the same cap.
//
// The list says two things and the two endpoints read them differently
// (2026-12-19 review). An outright refusal (失败, 频繁, 限流, 错误, ...) says
// this attempt did not happen. Retry advice (稍后再试, "please try again") says
// when to come back: a failure for the daily check-in — the day did not land
// — but the send's success word is its code (0), and a code that went out can
// carry advice (「验证码已发送，如未收到请稍后重试」). So the send refuses on
// the refusal tier only, by the same list; the check-in keeps both, since
// 「稍后再试」 alone never settled a day. One list, one file, no second copy.
//
// The denied send and the missing target joined the refusal tier on 2026-12-24:
// a one-clause denial (「验证码未发送」, 「手机号不存在」, "The code was not sent") named
// nothing this list knew, and the send reads its failure words out of it, so a body
// numbered 0 answered the page 验证码已发送 and started the countdown over a code the
// vendor had just said had not gone. 无效 has been here since the list was written
// while its English spelling was not: two languages cannot be allowed to answer one
// body two ways. The spellings are the class, not a measured answer — no live body
// of this shape has been seen; the endpoint's measured refusal is 「发送过于频繁」 and
// its measured success word is 0 (2026-12-19).
//
// Each of them names its object, because the bare noun-phrases over-reached: the
// first version carried 不存在, `invalid` and `not found` alone, and the re-review
// measured 「今日已签到，不存在重复领取」 read as a failed check-in, "Code sent (invalid
// numbers are skipped)" and 「验证码已发送（本通道不存在延迟）」 read as a refused send —
// an aside about some other thing became a refusal of this request (2026-12-24
// re-review). A denial of the *send* and a missing *phone number* are what this
// tier knows; 「未收到」 and "not registered" are the same class with a different
// object and stay out until a body says them of the code.
const scrubbedWords = (words) => String(words ?? "").slice(0, MAX_SCRUB_CHARS).replace(NO_ERRORS, "")

// The list splits in two, because the two halves answer different questions.
//
// REFUSAL_OUTCOME names *this request's* result (it failed, it did not succeed).
// It is read wherever it appears: a denial of the outcome is the outcome, and the
// negated spellings of 成功 are already part of the patterns themselves. The one
// exception is a metric noun: 「失败率 0.1%」 is a rate, the same way 「错误率 0%」 is, and
// the state tier's compound rule cannot reach it because 失败 lives here (2026-12-25
// review — the asymmetry was visible in the two sentences beside each other).
const REFUSAL_OUTCOME = /失败(?![率度值量](?![^。；;！？!?，,、：:]{0,6}(?:超[过标]|过[高大多]|偏高|极高|上升|升高|爆表|100\s*%|百分之百)(?![^。；;！？!?，,、：:]{0,4}(?:可控|以内|以下|不超过|正常|良好|的))))|不成功|(?:不|未|没|无|未能|不可)(?:[^。，,；;：:！？!?]{0,3})?成功|成功[^。，,；;：:！？!?\n]{0,6}(?:[不未没无]|失败)|\b(?:\w+n['\u2019]t|not|never|no|without|unable|cannot)\b[^.!?;！？。,，\u2013\u2014\n-]{0,24}?succe(?:ss(?:ful(?:ly)?)?|ed(?:ed|ing|s)?)|succe(?:ss(?:ful(?:ly)?)?|ed(?:ed|ing|s)?)\b[^.!?;！？。,，\u2013\u2014\n-]{0,32}?\b(?:\w+n['\u2019]t|not|never|no|without|unable|cannot)\b|unsuccess|\bfail(?:s|ed|ure)?\b|\b(?:\w+n['\u2019]t|not|never|no|without|unable|cannot)\b[^.!?;！？。,，\u2013\u2014\n-]{0,24}?成功|成功[^。，,；;：:！？!?\n]{0,6}\b(?:\w+n['\u2019]t|not|never|no|without|unable|cannot)\b/i

// Two members of this list are aliases of a shorter one that stands before them — 服务器错误 is read
// through 错误, and the quota tail 用尽 through the standalone 用尽 — so their deletion turns no row red
// while the answer they describe is pinned by a row all along (2026-12-31 sweep). They are kept as the
// vendor's wording, not as coverage.
// REFUSAL_STATE names a *condition* around the request: rate limiting, an
// unavailable service, an invalid field, a timeout, a risk-control hit. A
// condition word is not a denial of this request on its own — it can be the
// subject of a sentence that goes on to say the condition did not apply.
const REFUSAL_STATE = /手机号不存在|用户不存在|(?:(?:不存在|未注册|已注销)的(?:用户|账号|手机号?|号码)|(?:用户|账号|手机号?|号码)(?:并)?(?:不存在|未注册|已注销)|已达?上限|额度已满|余额已满|(?:配额|额度|用量|上限|余额|金额|点数)(?:(?!(?:明天|明日|后天|下周|下月|明年|今后|以后|之后|会|将|要))[^。；;，,！？!?、（）()《》「」不未没非勿别无]){0,8}?(?:不足|耗尽|用尽|已满|超出|超限|突破|击穿)|超出[^。；;，,！？!?、（）()《》「」不未没非勿别无会将要]{0,6}?(?:配额|额度|余额))|未发送|没有发送|不曾发送|发送(?:已|被)?取消|风控|频繁|限流|频率|维护|系统繁忙|不可用|错误|异常|拒绝|无效|请求超时|服务器错误|故障|超时|系统开小差|用完|用尽|限频|冻结|封禁|封号|拥堵|失效|无法签到|无法领取|无法重试|无法发送|不能签到|不能领取|被拦截|被阻断|已拦截|已阻断|遭拦截|\b(?:too many|rate[\s-]?limits?(?:ed|ing)?|busy|maintenance|unavailable|not available|system error|internal server error|bad gateway|gateway timeout|service unavailable|temporarily unavailable|throttl(?:ed|ing)?|daily limit|limit reached|out of quota|quota\b|not sent|never sent|invalid\s+(?:phone|mobile)\s+number|(?:phone|mobile|number)\s+(?:is\s+)?(?:invalid|not registered)|\bfrozen\b|\bblocked\b|(?:limiting|restrictions?)|(?:phone|mobile)\s+number[^.!?;]{0,12}?not found)\b|(?:caps?)(?:(?!\b(?:not|no|never|without)\b)[^.!?;，,。；:\n不未没非勿别无]){0,16}?(?:exceeded|reached|hit|tripped|超出|耗尽|已满)|(?:exceeded|hit|reached)\s+(?:(?!(?:not|no|never|without)\b)\w+\s+){0,2}?(?:caps?|restrictions?|limits?)\b/i
const REFUSAL_STATE_ALL = new RegExp(REFUSAL_STATE.source, "gi")
// The state tier's machinery nouns, offered to the roads that ask "is this refusal about the
// account's own traffic?" The send road kept its own copy of the list and drifted from it twice
// (2026-12-31 review: cap/restriction and the new quota nouns joined the state tier, and a send
// answered 200 with a countdown over a body the check-in called a refusal).
export const machineryNamed = (text) => MACHINERY.test(String(text ?? ""))
// proseRefusal is the sentence twin of the code walk, for the readers whose answer is a
// landing rather than a day: the body, its `data` chain and its `error`/`detail` siblings are
// each asked whether *their own* sentence reads as a refusal. `saidBy` stops at the first
// non-blank string, so a poll that writes 「查询成功」 outside and 「该二维码已失效」 under `data.msg`
// is answered by the outside one alone — which is the hole a lane found on the QR road, where
// the answer was a saved token (2026-12-31 review).
const proseRefusalLine = (body, depth = 9) => {
  // the sentence itself, not only that there is one — a refusal eight wrappers out still has to
  // be *said*, and quoting the envelope's 「登录成功」 instead is how a refusal arrives as a
  // success message. Nine wrappers is the reach of `unwrapped`, the walk that goes looking for
  // the payload in the first place: the gate has to be at least as far-reaching as the walk that
  // finds the thing being saved. A lane wrapped a 「登录失败」 leaf in four to eight
  // `{code:200,message:"查询成功"}` layers and the QR poll answered `done` with the token,
  // because this walk stopped at four while that one went to eight (2026-12-31 review).
  if (!body || typeof body !== "object" || Array.isArray(body) || depth <= 0) return ""
  const lines = [String(saidBy(body) ?? "").trim()]
  for (const side of [body.error, body.detail, body.data]) {
    const said = side && typeof side === "object" && !Array.isArray(side) ? String(saidBy(side) ?? "").trim() : ""
    if (said) lines.push(said)
  }
  for (const line of lines) if (line && refusalSaid(line)) return line
  for (const side of [body.data, body.error, body.detail]) {
    const deeper = proseRefusalLine(side, depth - 1)
    if (deeper) return deeper
  }
  return ""
}
const proseRefusal = (body) => !!proseRefusalLine(body)

// A state word is silenced by a negator standing in front of it (「未触发风控」,
// 「未触发任何限流」, "no error raised") or by what its own clause says right after it
// (「超时不算」, 「频率限制未命中」, 「维护已完成」, "maintenance ended"). Both windows are small,
// and both stop at a comma as well as at a full stop: the first cut of the after
// window let a denial in the *next* clause cancel this one's refusal, so
// 「服务维护中，未发生数据丢失」, 「系统繁忙，未影响其他用户」, 「请求超时，未发生重试」 and
// "unavailable, error cleared" — a refusal followed by a reassurance — read as an
// aside (2026-12-25 review, nine bodies measured). A denial three clauses away
// cannot quiet a refusal; both windows stop at the same boundaries (see above).
const stateDeniedBefore = (text, at) =>
  // A period is an edge unless a digit follows it: 「已处理 3.5 个限流」 is one clause about a
  // count, 「未开启.限流已触发」 is two (2026-12-27 re-review — the ASCII full stop was added as
  // an edge this round and took the decimal with it).
  // The window stops at either comma, at a full stop, and at a bracket, colon or quote:
  // it used to stop only at the full-width comma, so 「未启用、频繁请求已生效」,
  // 「未开启「限流」，本次已被拦截」 and 「无权限:超时」 were silenced across a boundary the
  // after-window respected, and widening it to four characters let 「未配置: 限流」 through
  // too (2026-12-25 review).
  /(?:不|无)(?!(?!需|须|必|用)[^。，,、；;：:！？!?\n]{0,3}(?:解除|结束|完成|恢复|修复|关闭|取消|清理|剔除|排除|解决|处理|跳过))(?:[^。，,、；;：:！？!?\n（(【\[「『“"《〈.]|\.(?=[0-9])|(?<=[0-9])\.){0,4}$/.test(text.slice(Math.max(0, at - 12), at)) ||
  /(?:未|没|非|勿|别)(?!(?!需|须)[^。，,、；;：:！？!?\n]{0,3}(?:解除|结束|完成|恢复|修复|关闭|取消|清理|剔除|排除|解决|处理|跳过))(?:[^。，,、；;：:！？!?\n（(【\[「『“"《〈.]|\.(?=[0-9])|(?<=[0-9])\.){0,4}$/.test(text.slice(Math.max(0, at - 12), at)) ||
  // 「未开启《限流》」 is the negator governing a verb whose object the bracket names;
  // 「无权限（超时）」 is a completed phrase with a reason beside it, and must not reach
  // (2026-12-27 re-review: the first cut let both through)
  /(?:不|未|没|无|非|勿|别)[^。，,、；;：:！？!?.\n]{0,2}(?:开启|启动|启用|打开|设置|配置|命中|触发|检测|发现|遇到|存在|产生|出现)\s*[（(【\[「『“"《〈][^》〉）)】\]」』”"]{0,8}$/.test(
    text.slice(Math.max(0, at - 14), at),
  ) ||
  // 「已 + 结束/解除/恢复 …」 standing in front of the word says the condition is over:
  // 「系统已结束维护」, 「已解除限流」. The same disclaimer written *after* the word was
  // understood; written before it, it was not (2026-12-25 review).
  // 下线 came out of this arm rather than into `LIFT_VERBS`: adding it there would let a
  // busy system's noun take it as a lift (「网关已下线」 is the outage, not its end), and the
  // choice it changes is the expensive one, so both roads now read the same list and neither
  // treats 下线 as a lift until a live sentence says otherwise (2026-12-31 review).
  /(?:已|已经)(?:结束|完成|解除|恢复|修复|关闭|跳过|处理|解决)(?:了|过)?(?:[^。，,、；;：:！？!?\n（(【\[「『“"《〈.]|\.(?=[0-9])|(?<=[0-9])\.){0,8}$/.test(
    text.slice(Math.max(0, at - 20), at),
  ) ||
  // the disclaimer written in front of the word, read inside its own clause: this arm stopped at
  // the ASCII marks only, so a full-width 「。」 or 「：」 let one clause's negator silence this
  // clause's condition (2026-12-29 review — the same defect the tail window had been fixed for)
  // the clause around the word, not only what stands before it: 「no such restriction applies to
  // other tenants」 denies the *others*, and the head window used to read the negator in front of
  // the word as this condition's disclaimer (2026-12-31 review)
  englishExcused(negSegment(text, at), MAX_HEAD_NEG_WORDS) &&
  !OTHER_SCOPED.test(negSegment(text, at) + (text.slice(at).split(NEG_BREAK)[0] ?? ""))
// assertedTail says a clause after this one still puts the condition in effect:
// 「限流（未触发）但已触发」, 「限流正常，已触发」 and 「限流（未触发）但已命中」 all say both, and
// a lift anywhere in the sentence must not hide a verb the same sentence asserts
// (2026-12-27 re-review). A negated verb in the tail (「不会再次触发」) is not an assertion.
// The same list in both alphabets: 「触发」 and 「triggered」 are the assertion that takes a
// lift back, and an English disclaimer is only a disclaimer while nothing in the sentence
// goes on to say it fired (「（rate is not in effect but triggered）」 refuses like
// 「（未触发）但已触发」, 2026-12-28 re-review).
//
// Two lists, read on two readings, because one pass over both alphabets got both wrong:
// without a boundary the English words match *inside* unrelated ones (「whitelist」 holds 「hit」,
// 「firewall」 holds 「fire」, 「architecture」 holds 「it」-shaped verbs), and with the spaces
// stripped the English negator test cannot see its word break, so 「rate is not yet triggered」
// lost the 「not」 that excuses it (2026-12-28 re-review). Han verbs are wordless and are read on
// the space-free clause, where 「（未 触发）」 is the denial it is; English verbs are read on the
// clause with its spacing kept, which is the only text where a boundary exists.
// 突破/击穿/耗尽/超限/超标/超出 say a limit was crossed, and the compound road has read them that
// way since 2026-12-25 (「限流阈值被击穿」 refuses). The later-assertion walk not knowing them was a
// second spelling of one list: 「限流已解除，阈值被突破」 landed there while its bracket twin refused
// (2026-12-29 review). One list, read by both roads — see STATE_CONDITION_ACTED.
// the characters that turn a firing verb into the head of a noun rather than the predicate of the
// clause (触发器, 拦截规则, 命中数). A deny-list cannot enumerate the nouns, so this is a *sample* of
// noun-initial characters: every one of them carries a row of its own since 2026-12-31
// (触发规则/命中则/触发头寸/命中者/超限员工/触发机器/命中名单/命中率/命中数据/超限段/命中位图/超限单/命中表/
// 触发次数/触发器), which is what a reader should check before deleting one. 人 stays out: 人数 after a verb
// is a count of hits. The compound road reads the narrower 器头者员机 on purpose: 率/数 there
// belong to the *measure* question, and letting them veto conditionActed would land 「限流命中率高」,
// which is a refusal (2026-12-31 review)
const NOMINAL_HEAD = /^[规则头者员机名率数段位单表次器]/
const FIRED_SHARED = "触发|命中|拦截|拒绝|生效|开启|启动"
// A breach clause with no subject of its own speaks of the condition the sentence lifted: particles
// and pronouns are not a subject, 「汇率」 and 「the fuse」 are. Read together with MACHINERY over the
// sentence before the verb (2026-12-29 review)
const breachAnaphora = (head, before) => {
  const stripped = head.replace(/[ \t　]+/g, "")
  return (
    (stripped === "" ||
      /^(?:[然后接着于是再度再次又还仍已已经被也均都且并或和了的之它其该此这那他她]+)$/.test(stripped) ||
      /^(?:then|again|it|its|this|that|and|also)$/i.test(head.trim())) &&
    MACHINERY.test(before)
  )
}
// The nouns a breach verb has to stand beside: this condition's machinery, either alphabet. The Han
// half gained 请求/调用/访问/接口, which LIMIT_NOUNS had always carried and this gate had not, so
// 「限流已解除，请求超出」 — the traffic this limit exists to stop — read as somebody else's number. The
// Latin half gained its plurals (`quota` missed 「quotas exceeded」 while LATIN_LABEL below spelled it
// `quotas?`) and became whole words, because an unanchored `rate` matched 「generated」 — 「rating」 was
// never the case, it does not contain `rate` (2026-12-31 reviews)
// one Latin spelling, with the plurals: `quota exceeded` refused and `quotas exceeded` landed,
// because \b made the singular-only entry miss the s — and LATIN_LABEL just below already writes
// `quotas?`, which is the second spelling this file keeps warning about (2026-12-31 review)
const LATIN_MACHINERY = "thresholds?|limits?|rates?|quotas?|rules?|polic(?:y|ies)|windows?|counters?|lists?"
// 请求|调用|访问|接口 appear in FREQ_NOUNS too: an edit here has to be anchored on this line,
// not on the run of four nouns (2026-12-31 review).
// One member is an alias rather than coverage: 黑名单 sits behind 名单, which already matches inside it, so
// deleting it turns no row red while the row for the answer stays. 风控/频率/限频 are state words in their own
// right too — that is true of the *word* readers — but the anaphora route needs the *noun*, so
// 「风控已解除，然后超出了」 goes red with the entry gone, and those three have rows for the member (2026-12-31
// review, after a lane broke the alias claim that this comment had been written from).
const MACHINERY = new RegExp(
  // the Han half is the lift roads' own nouns: 请求/调用/访问/接口 are in LIMIT_NOUNS and were not
  // here, so 「限流已解除，请求超出」 — the traffic this limit exists to stop — landed
  // (2026-12-31 review)
  "阈值|限流|风控|限制|配额|用量|额度|上限|请求|调用|访问|接口|冷却|频率|限频|窗口|名单|黑名单|规则|策略|次数|\\b(?:" +
    LATIN_MACHINERY + ")\\b",
  "i",
)
// a subject that names somebody else's number: the machinery word may stand in the object, but if
// the clause's own subject is an exchange rate or a rating, the overshoot is not this account's
// (2026-12-31 review — 「汇率超出预期阈值」 became a breach when the gate started reading objects)
const FOREIGN_SUBJECT =
  /汇率|费用|价格|成本|评分|预算|房价|油价|水位|带宽|流量|磁盘|连接数|\b(?:rating|price|cost|budget|exchange|invoice)\b/i
// …plus the two spellings that put the value outside its range without a breach verb: 「用量在可控
// 范围外」 and 「用量不在可控范围内」 said the same thing as 「用量超出可控范围」 and landed
// (2026-12-31 review)
const BREACH_HAN =
  "突破|击穿|耗尽|超限|超标|超出" +
  "|(?:在|处于|位于|落入)[^。，,；;：:！？!?\\n]{0,6}?(?:范围|区间)(?:之外|外)" +
  "|(?:不|未|没|非)(?:在|处于|位于|落入)[^。，,；;：:！？!?\\n]{0,6}?(?:范围|区间)内?"
const FIRED_HAN = "(?:" + FIRED_SHARED + "|发生|才怪|" + BREACH_HAN + ")"
// The boundary is a letter boundary, not `\b`: an error field spelled `rate_limit_triggered` is
// one word to `\w`, so `\b` hid it (2026-12-29 re-review), and the stems tolerate the inflection
// a log line actually uses (「hitting」, 「applying」, a mistyped 「triggerd」)
// The breach verbs in the other alphabet, spelled once: the machinery gate below has to read the
// same list, or 「限流已解除，the fuse exceeded its rating」 refuses while 「限流已解除，汇率超标」
// lands — the Han gate did not reach the English half (2026-12-29 review)
const BREACH_EN = "trip(?:ped|ping|s|ed|ing)?|exceed(?:s|ed|ing)?|breach(?:es|ed|ing)?|exhaust(?:ed|ing|es)?|reach(?:ed|es)"
const FIRED_EN =
  "(?<![A-Za-z])(?:trigg[a-z]*|hit(?:s|ting)?|fir(?:e|es|ed|ing)|block(?:s|ed|ing)?|enforc(?:e|es|ed|ing)|appl(?:y|ies|ied|ying)|refus(?:e|es|ed|ing)|reject(?:s|ed|ing)?|" +
  BREACH_EN +
  "|over[ _-]limit|in\\s+effect)(?![A-Za-z])"
// What ends a negator's reach, in the two windows that ask the question. Both widths of every clause
// mark, both widths of the brackets, and every dash: the tail window stopped at the em dash only, so
// 「not – hit」 and 「not - hit」 were excused where 「not — hit」 was not, and the head window stopped
// at none of the full-width marks, so 「限流 is not。系统繁忙」 let one clause's negator silence the
// next clause's condition while the same sentence with a half-width stop did not (2026-12-29 review:
// the width of a mark was deciding the answer, on the expensive side this time). A quote is
// deliberately absent: the contraction `isn't` has to survive the walk to the verb it negates.
const NEG_STOP =
  "\\n\\r.,:;!?()\\[\\]，。；：！？、（）【】［］「」『』《》〈〉…–—―－-"
const NEG_BREAK = new RegExp("[" + NEG_STOP + "]|(?<![0-9])\\.(?![0-9])")
// The words that turn a negation into an assertion. 「not only hit」 and 「not merely hit」 hit, and
// 「is not in effect but triggered」 goes on to say so — and so does the same sentence with 「and」 or
// 「so」 in the join's place: the conjunction was not in this list, so 「rate limit is not in effect
// and triggered」 landed where 「…but triggered」 refused, one word deciding the day (2026-12-29
// review). 「so much as」 is not here: 「not so much as hit」 is a denial, the idiom the negator owns.
const NEG_VETO =
  /\b(?:but|however|although|though|whereas|instead|rather|only|just|merely|simply|and|so|or|always|usually|often|consistently)\b/i
const NEG_BREAK_ALL = new RegExp(NEG_BREAK.source, "g")
const negSegment = (text, at) => {
  let start = 0
  for (const m of text.slice(0, at).matchAll(NEG_BREAK_ALL)) start = m.index + m[0].length
  return text.slice(start, at)
}
const MAX_NEG_WORDS = 4
// The head window asks a stricter question — may a negator silence *this* state word — so its bound
// is two words, not four: 「no timeout so rate limit hit」 and 「not long after the limit hit」 are
// sentences about the limit firing, where a four-word reach let the negator of another thought
// silence it (2026-12-29 review)
const MAX_HEAD_NEG_WORDS = 2
// A verb demoted into somebody's modifier or the vendor's own bookkeeping is not an assertion; the
// compound road has read this guard since 2026-12-25 and the assertion road did not, so
// 「限流阈值超出可控范围」 landed while 「限流超出可控范围」 refused — one predicate, two answers
// (2026-12-29 review). Both roads read this one now.
const verbDemoted = (after) => {
  // 可控/正常/良好 stop being a demotion when a range follows them: 「超出可控范围」 and 「超出正常范围」
  // say the bound was crossed (2026-12-29 review, which corrected the reading the previous round
  // had pinned as a measure). A range named *inside* a containment verb is the measure again:
  // 「100% 在可控范围内」 says it stayed within, and only the spelling differed from 「100% 可控」
  // (2026-12-31 review)
  const open = /^\s*(在|处于|位于|落入)?\s*/.exec(after)
  const lead = open[1] ?? ""
  const rest = after.slice(open[0].length)
  return (
    /^(?:的|以内|以下|不超过)/.test(rest) ||
    (/^(?:可控|正常|良好)(?:$|(?![^一-龥]{0,2}(?:范围|区间)))/.test(rest) ||
      (lead !== "" && /^(?:可控|正常|良好)/.test(rest))) ||
    /^(?:核实|确认|判断|验证|统计|评估|计量)/.test(after)
  )
}
// `no one` is the one member no row can name: the `no` inside it is a negator the walk reads first, so
// 「is not in effect for no one」 refuses through the two-negator rule whichever way this list is spelled
// (2026-12-31 sweep).
// A disclaimer scoped to somebody else (「for other users」, 「for free users」) says this account is
// still in it; 「for this account」 is the denial itself (2026-12-29 review)
// 「not in effect for other users」, 「on other accounts」 and 「in the other region」 all say this
// account is still in it: the preposition is not the signal, the scoped subject is
// (2026-12-31 review — only `for` was read, so 「on other accounts」 landed)
const OTHER_SCOPED =
  /\b(?:for|on|in|to|against|among)\s+(?:the\s+)?(?:other|another|others|anyone else|anybody else|free|premium|new|vip|nobody|no one|none|everyone|everybody|all)\b/i
const NEGATORS = "\\b(?:\\w+n['\u2019]t|not|never|no|neither|nor|without|unable|cannot)\\b"
// the cancel check counts only negators that *open* a negation: 「nor」 continues the one before it
// (「neither hit nor exceeded」 is one denial, not two), so counting it made the denial itself look
// cancelled (2026-12-29 review)
const NEGATION_STARTS = "\\b(?:\\w+n['\u2019]t|not|never|no|neither|without|unable|cannot)\\b"
const negatorsIn = (t, source = NEGATION_STARTS) => (t.match(new RegExp(source, "gi")) ?? []).length
const englishExcused = (seg, maxWords = MAX_NEG_WORDS) => {
  // two negators in one clause cancel each other: 「It is not true that the rate limit was not
  // hit」 asserts the hit, and the last-negator walk used to excuse it (2026-12-29 review)
  if (negatorsIn(seg, NEGATION_STARTS) > 1) return false
  let last = null
  for (const m of seg.matchAll(new RegExp(NEGATORS, "gi"))) last = m
  if (!last) return false
  // a negator of *another* subject never excuses this one: 「no such restriction applies to other
  // tenants」 denies the others and implies this account is limited, and the head window used to
  // read it as the disclaimer (2026-12-31 review)
  if (OTHER_SCOPED.test(seg)) return false
  const between = seg.slice(last.index + last[0].length)
  // 「not so much as hit」 is the negator's own idiom — not even one hit — so the 「so」 that
  // vetoes a joined clause must not read it (2026-12-29 review)
  if (/^so much as\b/i.test(between.trim())) return true
  if (NEG_VETO.test(between)) return false
  // the bound counts words, not characters: a long adverb is still one adverb, and the character
  // bound made 「not truly hit」 land while 「not simultaneously hit」 refused (2026-12-29 review)
  return between.trim().split(/\s+/).filter(Boolean).length <= maxWords
}
const deniedJustBefore = (before) =>
  // 「未触发」, 「不会被触发」: the negator has to stand right before the verb. The Han test strips
  // the spacing so 「（未 触发）」 and 「未     触发」 are the same denial
  /(?:不|未|没|非|勿|别)[会能被有过再曾并经尚仍次]{0,3}$/.test(before.replace(/[ \t　]+/g, "")) ||
  // 「not in effect」, 「never triggered」, 「no longer fired」: the same rule in English, read inside
  // the clause the negator stands in, and excused only while no contrast or scope word and no more
  // than MAX_NEG_WORDS words stand between it and the verb
  englishExcused(before)
const assertedAt = (text, m, word = "") => {
  const before = negSegment(text, m.index)
  if (deniedJustBefore(before)) return false
  // a noun head (「拦截规则」) is not the verb: its own tail is not an assertion
  // a noun head (「拦截规则」, 「触发器」) is not the verb: its own tail is not an assertion. Missing 器
  // here made the backward look refuse 「触发器状态正常，限流已解除」, which AGENTS.md has documented as an
  // aside since 2026-12-26 (2026-12-31 review — the regression arrived with the look)
  if (NOMINAL_HEAD.test(text.slice(m.index + m[0].length))) return false
  // the same veto in the other alphabet: 「hit ratio」 and 「trigger count」 measure the thing the way
  // 「命中率」 and 「触发次数」 do. The Han test reads the character right after the verb, and the
  // English verbs are read on the spaced text, so this one steps over the space first
  // (2026-12-29 review)
  if (/^\s+(?:count|ratio|rate|number|total|score|percentage|percent|size|value|meter|metric|drill|counter)\b/.test(
    text.slice(m.index + m[0].length),
  ))
    return false
  if (verbDemoted(text.slice(m.index + m[0].length))) return false
  // the verb must be this clause's own: 「其他请求可能触发」, 「拦截规则已开启」, 「之前触发过」
  // and 「昨天曾经触发」 are about another subject, a possibility or the past (2026-12-27
  // re-review: the whole tail was scanned, so a lift three clauses away was cancelled)
  const head = text.slice(0, m.index).split(/[，,。；;：:！？!?\n]|(?<![0-9])\.(?![0-9])/).pop() ?? ""
  // a breach verb says a limit was crossed, so its clause has to name the machinery: without this
  // 「限流已解除，汇率超标」 and 「…今日费用超出预算」 read somebody else's numbers as this account's
  // breach (2026-12-29 review — the compound road has always read the head, this road did not)
  if (new RegExp("(?:(?:" + BREACH_HAN + ")|(?:" + BREACH_EN + "))").test(m[0])) {
    // the breach has to name the machinery in its own clause, or — when the clause has no subject
    // of its own — anywhere the sentence names it: 「限流已解除，然后超出了」, 「…又被击穿」,
    // 「…超出阈值」 and 「Rate limit lifted, exceeded again」 speak of the lifted limit, while
    // 「限流已解除，汇率超标」 and 「…the fuse exceeded its rating」 are somebody else's numbers
    // (2026-12-29 review; the gate's first cut read only the head clause, so the anaphora landed)
    // the state word itself is not in the tail slice the walk receives, so the anaphora looks at
    // the word it is answering (2026-12-29 review)
    // the whole clause, not only what stands before the verb: 「限流已解除，请求超出配额」 names the
    // quota *after* the verb, and the object is as much this account's machinery as the subject
    // (2026-12-31 review)
    const clause =
      head + m[0] + (text.slice(m.index + m[0].length).split(/[，,。；;：:！？!?\n]|(?<![0-9])\.(?![0-9])/)[0] ?? "")
    if (!MACHINERY.test(clause) && !breachAnaphora(head, word + text.slice(0, m.index))) return false
    // the gate reads the clause's own *subject*, so the two orders of one predicate answer
    // differently on purpose: 「流量超出上限」 is a sentence about the meter (it lands, as
    // 「汇率超出阈值」 does) while 「上限被流量超出」 is a sentence about the ceiling, with the
    // meter named as the agent of a 被 — that is this account's overshoot and it refuses
    // (2026-12-31 review, asked by a lane that read the pair as word order deciding the day;
    // AGENTS.md's rule is "a clause whose own subject is a meter of somebody else").
    if (!MACHINERY.test(head) && FOREIGN_SUBJECT.test(head)) return false
  }
  // 之后 and 以后 came out of this list: 「限流（未触发）之后阈值已触发」 is an assertion later in
  // this sentence, not one in another time. 今后 stayed with 将来 and 明天, which it names (2026-12-28
  // re-review)
  // 后天/下周/下月/明年 joined this list the day the quota window grew its own: the two roads
  // answer one question and the set is the same set of words, so 「限流已解除，配额下周才耗尽」
  // and 「…阈值下周触发」 are forecasts, not assertions — while 之后 and 以后 are not in it,
  // because an assertion later in *this* sentence is still this sentence's (2026-12-31 review,
  // test/token-rules.test.mjs holds the two spellings against each other)
  if (/(?:其他|别的|其它|之前|以前|昨天|昨日|上次|曾经|可能|或许|大概|将要|即将|将来|明天|明日|后天|下周|下月|明年|稍后|今后|下个|下次|未来|说|讲|叫|认为|以为|声称|宣称|会议|会话|机会)/.test(head)) return false
  // 会/能 are the clause's own modal only when nothing follows them but the verb: inside a
  // noun (会议, 功能, 智能拦截) they say nothing about whether it will fire (2026-12-27 re-review)
  if (/(?:会|能|将|要)(?:被|再|再次|马上|立即|再度|也|都)?$/.test(head)) return false
  return true
}
const assertedTail = (stripped, spaced = stripped, word = "") => {
  for (const m of stripped.matchAll(new RegExp(FIRED_HAN, "g"))) {
    if (assertedAt(stripped, m, word)) return true
  }
  for (const m of spaced.matchAll(new RegExp(FIRED_EN, "gi"))) {
    if (assertedAt(spaced, m, word)) return true
  }
  return false
}
// LIFT_HEAD_ADV is how a bracket's lift clause may be qualified (「均已解除」, 「已自动恢复
// 正常」); the nouns in front of a lift belong to the state word being asked about, so they
// are chosen per family inside bracketDenies (2026-12-28 re-review).
const LIFT_HEAD_ADV =
  "已|已经|均|都|还|尚|仍|完全|基本|大致|彻底|自动|手动|自行|陆续|暂时|全部|一切|当前|本次|该|本|此|今日|今天|现在|目前|状态|情况|的"
// One verb list for both roads that read it: the clause arm and the lift arm of bracketDenies.
// It was spelled three times, 发布 had reached only the clause, and the third spelling was a
// regex literal holding concatenation syntax, so it matched nothing
// (2026-12-28 re-review).
const LIFT_VERBS = "完成|结束|恢复|修复|解除|取消|关闭|跳过|处理|解决|剔除|清理|排除|移除"
// 频率 and 限频 name the limit itself, so they take the limit's nouns; 频繁 alone names a
// degree, which is why the two lists are not the same test (2026-12-28 re-review: one word
// sat in both lists and the arm below could never reach the degree family)
const LIMIT_WORDS = /限流|风控|阈值|规则|策略|拦截|防护|配额|用量|冷却|频率|限频|quota|rate|limit|frequenc/
const FREQ_WORDS = /频繁/
// The nouns a lift may speak of, per family: the limit's own machinery, the degree's own
// counts, and a busy system's own parts. The clause road and the bracket road read these same
// lists, so one sentence does not answer two ways with and without a bracket
// (2026-12-28 re-review).
const LIMIT_NOUNS =
  "限流|风控|限制|防护|风险|阈值|规则|策略|冷却|时间|窗口|期限|有效|配额|用量|触发器|黑名单|名单|通道|服务|系统|流程|平台|功能|请求|接口|次数|调用|访问"
const FREQ_NOUNS = "请求|调用|访问|次数|频率|接口|系统|服务|时间"
const BUSY_NOUNS = "系统|服务|维护|错误|超时|繁忙|拥堵|不可用|网关|接口|请求|通道|平台|流程|功能|窗口|期限|有效|时间"
const liftNouns = (word) =>
  LIMIT_WORDS.test(word) ? LIMIT_NOUNS : FREQ_WORDS.test(word) ? FREQ_NOUNS : BUSY_NOUNS
// how far a lift clause reaches back, and what it may name there: the condition's own nouns,
// its adverbs, and the digits or letters a vendor puts between them. The atom is a single
// token and the caller bounds the repetitions (2026-12-28 re-review: a star inside a star
// capped nothing), and a degree word's lift names what was frequent
// a Latin token inside a lift head is a label, never filler: the non-Han atom used to swallow
// any letter run, which is how 「系统繁忙 rate 已解除」 read as this system's release
// (2026-12-28 re-review)
const LIFT_NONHAN = "[^。；;！？!?，,、：:\n（(【\\[「『“\"《〈一-龥.a-zA-Z]|\\.(?=[0-9])|(?<=[0-9])\\."
const liftHead = (word, mustNoun = false) => {
  const atom = "(?:" + liftNouns(word) + "|" + LIFT_HEAD_ADV + "|" + labelSource(word) + "|" + LIFT_NONHAN + ")"
  return mustNoun
    ? "(?:" + LIFT_HEAD_ADV + "|" + LIFT_NONHAN + "){0,4}(?:" + liftNouns(word) + ")(?:" + atom + "){0,8}"
    : "(?:" + atom + "){0,8}"
}
// an expiry names the window of its own family: a busy system's window is its maintenance
// window, not a rate limit's cooldown (2026-12-28 re-review)
const WINDOW_WORDS = (word) =>
  LIMIT_WORDS.test(word) ? "冷却|时间|窗口|期限|有效" : FREQ_WORDS.test(word) ? "时间|频率" : "维护|时间|窗口|期限|有效"
// bracketDenies says the bracket holds nothing but this noun's denial: every segment of
// it opens with a negation (「未触发」, 「暂未触发」, 「未触发、未命中」), and none then
// asserts the verb again. 「限流（其他系统未开启）」, 「超时（客户端未设置）」 and
// 「限流（未触发，稍后重试）」 do not (2026-12-27 re-review: the first cut allowed one
// optional 已/尚 before the negator and nothing after the verb, so 「暂未触发」 refused)
// A label is version-shaped (a `v` number, a dotted number, a hyphenated suffix) or one of the
// limit family's own Latin words. The version half opens any head; the Latin half opens the
// limit's only, so 「系统繁忙（rate 已解除）」 and 「系统繁忙 rate 已解除」 stay refusals instead of
// borrowing another condition's word — in the clause as well as in the bracket, because a
// second spelling of the list is how the two roads drifted apart before (2026-12-28 re-review).
// A stem was not a word: `frequenc` matched only its own truncation. `10.10.0.1` is an address:
// a bare number carries two dots at most, while a `v` number does not, which is also why
// 「（v8 未触发）」 is read as a version — the boundary is written down rather than guessed away.
const VERSION_LABEL = "v\\d+(?:\\.\\d+)*(?:[-_][\\w-]{1,6})?|\\d+(?:\\.\\d+){0,2}"
const LATIN_LABEL = "rate[ _-]?limits?|rates?|limits?|quotas?|frequenc(?:y|ies)"
const labelSource = (word) =>
  "(?:" + VERSION_LABEL + (LIMIT_WORDS.test(word) ? "|" + LATIN_LABEL : "") + ")"
// a clause ends at a comma, a stop, a colon, a line break or a bracket. A closing mark counts
// only where a bracket was opened: a stray one (「限流冷却已过）未解除」) sat over the take-back
// that followed it and hid it (2026-12-28 re-review)
const EDGE_IN = "[，,.。；;、！!？?：:\\n（(【\\[「『“\"《〈）)】\\]」』”\"》〉]"
const EDGE_OUT = "[，,.。；;、！!？?：:\\n（(【\\[「『“\"《〈]"
const edgeClass = (opened) => (opened ? EDGE_IN : EDGE_OUT)
const bracketDenies = (tail, word = "") => {
  const m = /^[（(【\[「『“"《〈]{1,2}([^）)】\]」』”"》〉]{1,40})[）)】\]」』”"》〉]/.exec(tail)
  if (!m) return false
  // a line break that only wraps the bracket's edge is not an edge inside it: the lift arms
  // are anchored, and a trailing newline used to break a lift the clause road granted
  // (2026-12-28 re-review)
  // raw keeps single spaces for the English aside arm; segs is the space-free form the Han
  // arms read (2026-12-28 re-review)
  const rawSegs = m[1]
    .split(/[、，,；;]+/)
    .map((x) => x.replace(/^[ \t　\r\n]+|[ \t　\r\n]+$/g, " ").replace(/[ \t　]+/g, " ").trim())
    .filter(Boolean)
  const segs = rawSegs.map((x) => x.replace(/[ \t　]+/g, ""))
  if (!segs.length) return false
  return segs.every((seg, at) => {
    const raw = rawSegs[at]
    // an English aside names this condition the way the clause's does: 「（rate is not in
    // effect）」, 「（is not in effect）」, 「（rate is lifted）」 lift, while a word that is not a
    // label in front of them stays another subject (2026-12-28 re-review)
    if (
      !/(?:不|未|没|非|勿|别)/.test(raw) &&
      !OTHER_SCOPED.test(raw) &&
      new RegExp(
        // a qualifier may follow the phrase (「rate is not in effect in the log」); nothing
        // Han may, because that would be another subject inside the same bracket
        "^(?:" + labelSource(word) + " )?(?:(?:is|was|are|has|have|does|did)\\s*)?(?:(?:not|n['\u2019]t|no longer)(?: in effect)?|neither [a-z]+ nor (?:hit|trigger|block|enforc|appl|refus|reject|exceed|breach|exhaust|reach|fired|trip|in effect)[a-z]*|not so much as|(?:ended|over|resolved|completed|lifted|cleared|dismissed|fixed|skipped|ignored)(?: in effect)?)(?: [a-z0-9 .,'\u2019-]{0,24})?$",
        "i",
      ).test(raw)
    )
      return true
    // a bare 「未」 beside 「未触发」 is the same denial half written, and a segment that
    // only reassures (「限流正常」) denies the condition as plainly as the verb does
    if (/^(?:暂|还|从|均|亦|并|都|已|经|尚|仍|也|一|本|平|总|素)*(?:不|未|没(?:有)?|非|勿|别)$/.test(seg)) return true
    // The head of a lifting bracket belongs to the condition being cancelled: 「限流（冷却时间
    // 已过）」 says this limit's window passed, while 「系统繁忙（冷却时间已过）」 and
    // 「错误（名单已全部清理）」 reassure about somebody else (2026-12-28 re-review: the head was
    // a flat list first, then any eight characters, and both read across the sentence).
    const NOUNS = liftNouns(word)
    const HEAD = "(?:(?:" + NOUNS + "|" + LIFT_HEAD_ADV + ")*)"
    const HEAD_NOUN = "(?:" + LIFT_HEAD_ADV + ")*(?:" + NOUNS + ")(?:(?:" + NOUNS + "|" + LIFT_HEAD_ADV + ")*)"
    const LIFTS = "(?:已被?|被)?(?:正常|良好|无误|可控|稳定|尚可|恢复正常|(?:已|已经)?(?:" + LIFT_VERBS + "))(?:了|过)?"
    // a bare expiry verb says nothing without the thing that expired, and a word like 频繁
    // names a degree, so its bracket has to name what was frequent
    const NEEDS_HEAD = FREQ_WORDS.test(word)
    const PRE = "(?:" + labelSource(word) + ")?"
    if (
      !/(?:不|未|没|非|勿|别)/.test(seg) &&
      ((NEEDS_HEAD ? new RegExp("^" + PRE + HEAD_NOUN + LIFTS + "$") : new RegExp("^" + PRE + HEAD + LIFTS + "$")).test(seg) ||
        new RegExp("^" + PRE + HEAD_NOUN + "(?:已|已经)?(?:到期|到|过)(?:了|去)?$").test(seg))
    )
      return true
    // the bracket may name the thing it denies (「限流（风控未命中）」), but not another
    // subject (「（其他系统未开启）」, 「（客户端未设置）」, 「（网关未生效）」) (2026-12-27 re-review)
    // a version label may stand before the denial as well as after it (「（ v2.1 未触发）」,
    // 「（v2.1未触发）」): the prefix was Han-only, so a leading v2.1 read as another subject
    // (2026-12-28 re-review)
    // a version label, or this condition's own Latin word, may stand before the denial as well
    // as after it (「（ v2.1 未触发）」, 「（rate 未触发）」): the prefix was Han-only, so a leading
    // v2.1 read as another subject; a bare digit rule then read 「（http2 未触发）」 as a version,
    // and a label is not a subject, so 「（gateway 未触发）」 still refuses (2026-12-28 re-review).
    // The same label opens the lift arms below, since a version may sit beside a lift too.
    const d = new RegExp(
      "^(?:" + labelSource(word) + ")?(?:(?![\\u4e00-\\u9fff]{0,8}(?:其他|别的|其它|客户端|网关|参数|用户|账号|会员|他人|别人|数据库|下游|外部|本服务|上游|网络|带宽))[\\u4e00-\\u9fff]{1,8})?(?:暂|还|从|均|亦|并|都|已|经|尚|仍|也|一|本|平|总|素)*(?:不|未|没(?:有)?|非|勿|别)[会能被有过再曾并经尚仍次]{0,3}(?:发生|影响|命中|触发|达到?|超出?|生效|开启|启动|启用|打开|配置|设置|统计|拦截|拒绝)",
    ).exec(seg)
    if (!d) return false
    const verb = /(?:发生|影响|命中|触发|达到?|超出?|生效|开启|启动|启用|打开|配置|设置|统计|拦截|拒绝)$/.exec(d[0])?.[0] ?? ""
    const rest = seg.slice(d[0].length)
    // 「系统繁忙（未发生数据丢失）」 reassures about data loss, not about the busyness:
    // 发生/影响 are denials of the condition only when their object is short
    // 「（未发生错误）」 denies; 「（未发生数据丢失）」, 「（未影响用户）」 reassure about something
    // else entirely (2026-12-27 re-review: the length test let the short ones through)
    if ((verb === "发生" || verb === "影响") && !/^(?:错误|异常|失败|数据|限流|重试|风控)?$/.test(rest)) return false
    return !assertedTail(seg, raw, word)
  })
}
const stateDeniedAfter = (text, end, word = "") => {
  // The look is bounded by a generous cap, not by a short window: a 24- or 48-character
  // window let the length of the bracket in front of a verb decide whether that verb was
  // seen at all (「限流（rate is not in effect）…已触发」 read landed with a long bracket and
  // refused with a short one; a clause two commas away flipped the other way, 2026-12-28
  // re-review). The later-assertion walk crosses clauses on purpose (「限流未触发。才怪」 is
  // a refusal), so the tail is not cut at a stop either; the arms carry their own edges.
  const tail = text.slice(end, end + 400)
  // 「限流不触发才怪」 and 「限流正常，才怪」 are the retort that takes the sentence's own
  // reassurance back; 「限流正常，说它触发才怪」 talks about somebody else's claim instead,
  // which is what the clause-head check above is for (2026-12-27 re-review)
  // one clause's lift silences this noun unless a later clause in the same sentence
  // asserts the condition again: the two halves answer the same sentence (2026-12-27 re-review).
  // A leading bracket group used to be stripped before this look; 17 bracket shapes answered
  // identically with and without it — a negated verb inside the bracket is already not an
  // assertion, and an unnegated one is caught here — so the strip came out (2026-12-27 review)
  // spaces of any width are not an edge in a clause either: an 8-space gap or 「未 触发」 used
  // to answer one way and its bracket another (2026-12-28 re-review)
  const flat = tail.replace(/[ \t　]+/g, "")
  // an *unclosed* opening mark before the word, or one in the tail: a bracket already closed
  // by the clause (「（提示）限流冷却已过）未解除」) does not make the stray mark an edge
  const back = text.slice(Math.max(0, end - 24), end)
  const opened =
    (back.match(/[（(【\[「『“"《〈]/g) ?? []).length > (back.match(/[）)】\]」』”"》〉]/g) ?? []).length ||
    /[（(【\[「『“"《〈]/.test(flat)
  // a clause whose tail opens with a Latin word: that word has to be this condition's own label
  // (「限流 frequency 未触发」), or the sentence names another condition (「系统繁忙 rate 已解除」);
  // the Han disclaimer reads the tail without it, so the label is one token, not window filler
  // (2026-12-28 re-review)
  const lead = /^([A-Za-z][\w.-]*)/.exec(flat)?.[1] ?? ""
  const labelOk = !lead || new RegExp("^" + labelSource(word) + "$").test(lead)
  // a closing mark with no opener is not an edge and not content: it is dropped, so a lift
  // behind it (「限流正常）已解除」) is still the lift its markless twin states (2026-12-28 re-review)
  const bare = opened ? flat : flat.replace(/[）)】\]」』”"》〉]/g, "")
  const unlabel = lead ? bare.slice(lead.length) : bare
  // the English disclaimer may open with itself (「is not in effect」) or with a label
  // (「rate is not in effect」); any other Latin word in front of it is another subject, the
  // same rule the bracket arm keeps (2026-12-28 re-review)
  const latinTail = tail.replace(/^[ \t　]+/, "")
  const firstWord = /^([A-Za-z][\w.-]*)/.exec(latinTail)?.[1] ?? ""
  const latinOwn =
    /^(?:\w+n['\u2019]t|is|was|are|has|have|does|did|neither|ended|over|resolved|completed|lifted|cleared|dismissed|fixed|skipped|ignored|not|no)\b/i.test(latinTail)
  const labelFirst = !!firstWord && !latinOwn && new RegExp("^" + labelSource(word) + "$").test(firstWord)
  const latinOk = latinOwn || !firstWord || labelFirst
  // a label in front of the disclaimer is one token, however long: the eight-character window
  // could not hold 「frequency」 or 「rate limit」 before the English words (2026-12-28 re-review)
  const latinRest = latinOwn ? latinTail : labelFirst ? latinTail.slice(firstWord.length).replace(/^[ \t　]+/, "") : ""
  // a denial whose clause carries two negators is itself denied (「It is not true that the rate
  // limit was not hit」 asserts the hit), and a disclaimer scoped to somebody else implies this
  // account is still in it — the Han arm has read 「其他用户未触发」 as another subject since
  // 2026-12-27 (2026-12-29 review)
  // and the count is bounded by the clause the disclaimer stands in: 「rate limit is not triggered,
  // no data lost」 has one negator per clause, it is not a double negation (2026-12-31 review — the
  // tail was counted whole, so a reassurance two commas away cancelled the denial)
  const denialHonest =
    negatorsIn(negSegment(text, end)) + negatorsIn(latinTail.split(NEG_BREAK)[0] ?? "") < 2 &&
    !OTHER_SCOPED.test(latinRest)
  // the word list is read with and without the spaces: the Han arms need the space-free
  // clause, an English verb needs its word breaks to be tested for a negator next to it
  if (assertedTail(bare, tail, word)) return false
  // …and the look is not only behind the word: 「阈值已触发，限流已解除」 is the same two halves as
  // 「限流已解除，阈值已触发」, and reading only the tail let the order of the clauses decide the day
  // (2026-12-31 review). The state word's own clause is not in this slice, so a denial written
  // inside it (「限流未触发，限流已解除」) cannot be mistaken for an assertion
  const beforeWord = text.slice(Math.max(0, end - word.length - 400), end - word.length)
  if (assertedTail(beforeWord.replace(/[ \t　]+/g, ""), beforeWord, word)) return false
  return (
    // a lift whose head names this condition (or nothing else's): 「限流冷却时间已过」 and
    // 「维护已完成」 lift, while 「超时缓存已清理」 cleaned a cache and left the timeout standing.
    // (「错误名单已全部清理」 reads as a compound noun and never reaches this arm, 2026-12-28
    // re-review: this head was scoped in the bracket only, so one sentence answered two ways
    // with and without a bracket around it)
    new RegExp(
      "^(?:" + liftHead(word, FREQ_WORDS.test(word)) + ")(?<!(?:不|未|没|非|勿|别)[会能被有过再曾并经尚仍次完全大致基本真正彻底恢复]{0,4})(?:已被?|被)?(?:" + LIFT_VERBS + ")",
    ).test(bare) ||
    // the clause's own disclaimer: 「限流正常」, 「未触发任何限流」, 「超时不再计入」. The lift
    // words (正常/良好/可控) end the clause and the sentence's later clauses are checked
    // above, so 「限流状态正常但已触发」 refuses while 「限流正常，请放心」 stays an aside
    /^(?:[^。；;！？!?，,、：:\n（(【\[「『“"《〈.]|\.(?=[0-9])|(?<=[0-9])\.){0,8}(?:不[算计作生对相差影响]|不再|无[影响效]|^(?:[^不未没非但可无。；;！？!?，,、：:\n（(【\[「『“"《〈.]|\.(?=[0-9])|(?<=[0-9])\.){0,6}(?:不|未|没|非|勿|别)[会能被有过再曾并经尚仍次]{0,4}(?:命中|触发|达到?|超出?|生效|开启|启动|启用|打开|配置|设置|统计|拦截|拒绝|(?:影响|发生)(?:错误|异常|失败|数据|限流|重试|风控)?(?=$|[，,.。；;、！!？?：:\n（(【\[「『]))|被跳过|与(?:此|本|该[^。；;，,]{0,4})?无关)/i.test(
      labelOk ? unlabel : "",
    ) ||
    // the Latin arm keeps its word breaks: `is not in effect` has no space to lose, and
    // the leading whitespace and a label are taken off before it reads (2026-12-28 re-review)
    /^(?:[^。；;！？!?，,、：:\n（(【\[「『“"《〈.]|\.(?=[0-9])|(?<=[0-9])\.){0,8}(?:\b(?:ended|over|resolved|completed|lifted|cleared|dismissed|fixed|skipped|ignored)\b|\b(?:is|was|are|has|have|does|did)\s*(?:not|n['\u2019]t)\b|\bnot\s+in\s+effect\b|\bnot\s+so\s+much\s+as\b|\bneither\b(?:\s+[a-z]+){0,2}\s+nor\s+(?:hit|trigger|block|enforc|appl|refus|reject|exceed|breach|exhaust|reach|fired|trip|in effect)[a-z]*|\bno\s+longer\b)/i.test(
      latinOk && denialHonest ? latinRest : "",
    ) ||
    // a rest word is scoped the same way: 「限流原因已恢复正常」 names a cause, not the limit
    // (2026-12-28 re-review)
    new RegExp(
      "^(?:" + liftHead(word, FREQ_WORDS.test(word)) + ")(?<!(?:不|未|没|非|勿|别)[会能被有过再曾并经尚仍次完全大致基本真正彻底恢复]{0,4})(?:正常|良好|无误|可控|稳定|尚可|恢复正常)[^一-龥]{0,3}(?=$|" + edgeClass(opened) + ")",
    ).test(bare) ||
    // an expiry the limit itself owns, named, and at the end of its clause: 「限流冷却时间已过」
    // is that window past, while 「系统繁忙冷却已过」 is somebody else's window and
    // 「限流冷却已过未解除」 does not stop at the lift (2026-12-28 re-review)
    new RegExp(
      "^(?:" + liftHead(word, FREQ_WORDS.test(word)) + ")(?:" + WINDOW_WORDS(word) + ")(?:已|已经)?(?:到期|到|过)(?:了|过)?(?:(?:已|已经)?(?:已被?|被)?(?:" + LIFT_VERBS + "|恢复正常)(?:了|过)?)?(?=$|" + edgeClass(opened) + ")",
    ).test(bare) ||
    // a rest word with another rest word or a lift behind it states the same lift
    // (「限流正常已解除」, 「限流正常）已解除」 once a stray mark is dropped, 2026-12-28 re-review)
    new RegExp(
      "^(?:" + liftHead(word, FREQ_WORDS.test(word)) + ")(?<!(?:不|未|没|非|勿|别)[会能被有过再曾并经尚仍次完全大致基本真正彻底恢复]{0,4})(?:正常|良好|无误|可控|稳定|尚可|恢复正常)"
        + "(?:(?:已|已经)?(?:已被?|被)?(?:" + LIFT_VERBS + "|恢复正常)|(?:正常|良好|无误|可控|稳定|尚可|恢复正常))(?:了|过)?(?=$|" + edgeClass(opened) + ")",
    ).test(bare) ||
    // …or nothing but its denial, written as the noun's own clause: the negation opens
    // the bracket (「限流（未触发）」 is 「限流未触发」), while 「限流（其他系统未开启）」,
    // 「超时（客户端未设置）」 and 「限流（未触发，稍后重试）」 name someone else or continue
    // the sentence and still refuse (2026-12-27 re-review)
    bracketDenies(tail, word)
  )
}
// The tier that names a *condition* (风控, 频繁, 限流, 频率, 维护, 系统繁忙, 不可用,
// 错误, 异常, 拒绝, 无效, 超时, busy, maintenance, rate limit …) is read through
// stateDeniedBefore/stateDeniedAfter, so a clause that disclaims the condition is not
// a refusal: 「签到成功，无效时段不计入」, 「未触发风控」, 「超时不算」, 「频率限制未命中」,
// 「维护已完成」, "maintenance ended" (2026-12-25 review — each of these read as a
// failed check-in beside a card row that said 今天已领). The tier that names *this
// request's* result (失败, did not succeed, `fail`) stays unconditional: nothing in a
// sentence turns a stated failure into an aside.
// A condition word inside a *noun* is not the sentence predicating the condition of
// this request: 「今日签到成功，错误率 0%」 talks about an error rate, 「系统繁忙度较低」
// about a busyness measure, 「不存在的用户」 about a class of users, and
// "speedai.com/maintenance" is a path. The first cut read the word wherever it sat, so
// every one of these refused the day (2026-12-25 review, seven bodies).
const STATE_COMPOUND_HEAD = /^[率度值量码性时间额次数期窗口名单阈值公告器段]/
const stateIsCompound = (text, at, end) => {
  const before = text[at - 1] ?? ""
  if (/[\/.\-_]/.test(before) && !/[\u4e00-\u9fff]/.test(text.slice(at, end))) return true
  if (!STATE_COMPOUND_HEAD.test(text.slice(end, end + 2))) return false
  // …unless the clause then says the compound did something. 「限流阈值已触发」,
  // 「风控名单已命中」, 「超时次数过多」, 「服务不可用时长超标」 and 「系统维护窗口期间无法签到」 name a
  // threshold, a list, a count, a duration — and then assert it fired. Stopping at the
  // noun read all five as a sentence about a measure and settled a refused day as
  // claimed (2026-12-25 review: the most expensive direction there is). The same rule
  // leaves 「限流阈值已提升」, 「风控名单已更新」 and 「异常值已剔除」 the asides they are.
  return !conditionActed(text, end)
}
const STATE_CONDITION_ACTED = new RegExp(
  "过多|过高|上升|升高|导致|停止|无法|不能|不可|失败|过久|100\\s*%|百分之百|" + BREACH_HAN + "|" + FIRED_SHARED,
  "g",
)
// The clause that decides whether the compound *did something*: it ends where every
// other window in this file ends. Reading ten characters straight across a comma or a
// bracket let an unrelated clause lend the verb, so 「风控名单已更新，拦截已停止」,
// 「错误率已确认，无法核实」, 「超时时间已调整，不可忽略」 and 「限流阈值已提升（未停止重试）」
// refused an aside (2026-12-26 review, nine bodies). A verb that is itself denied
// (「风控名单未被命中」, 「限流阈值不会命中」) or nominalised (「限流阈值触发器状态正常」) says
// nothing either.
const CLAUSE_EDGE = /[，,。、；;：:！？!?\n]|(?<![0-9])\.(?![0-9])/
const actedIn = (seg) => {
  for (const m of seg.matchAll(STATE_CONDITION_ACTED)) {
    // a negator that governs the verb: 「不会被触发」, 「并没有被触发」, 「未曾触发」. Reading
    // *any* negator earlier in the clause instead silenced 「限流阈值不低但已触发」 and
    // 「风控名单未更新但已命中」, where 不 and 未 belong to another predicate entirely
    // (2026-12-27 re-review: the widest cut of this rule turned six refusals into asides)
    if (/(?:不|未|没|非|勿|别)[会能被有过再曾并已经尚仍不没未]{0,3}$/.test(seg.slice(0, m.index))) continue
    const after = seg.slice(m.index + m[0].length, m.index + m[0].length + 6)
    // nominalised (「限流阈值触发器状态正常」) …
    if (/[器头者员机]/.test(after.slice(0, 1))) continue
    // … or demoted to a modifier of another thing (「错误率 100% 的样本已剔除」), or aimed at
    // the vendor's own bookkeeping (「错误率已确认：无法核实」, 「超时时间已调整，不可忽略」):
    // one guard, read here and by the assertion road — two spellings of one list is how the
    // roads drifted apart before (2026-12-29 review)
    if (verbDemoted(after)) continue
    return true
  }
  return false
}
const conditionActed = (text, end) => {
  // The clause that says whether the compound *did something*. A wrapping pair is not a
  // clause boundary at all — 「限流阈值（已触发）」 and 「限流阈值「已生效」」 say the threshold fired,
  // exactly as 「限流阈值已触发」 does. Reading them as boundaries dropped the predicate, and the
  // square-bracket twin refused only because that character happened not to be in the
  // class: a character choice, not a reading (2026-12-26 review; the loop that skipped
  // these characters was dead once the class stopped splitting on them, and it went first).
  const raw = text.slice(end, end + 24)
  const edge = raw.match(CLAUSE_EDGE)
  const first = edge ? raw.slice(0, edge.index) : raw
  if (actedIn(first)) return true
  // across a colon that stands right behind the noun, and nothing else: a comma two
  // clauses on still belongs to the other clause
  if (edge && /^[：:]$/.test(edge[0]) && edge.index <= 3)
    return actedIn((raw.slice(edge.index + 1).split(CLAUSE_EDGE)[0] ?? "").slice(0, 12))
  return false
}
// wordRefusal is the question, answered once: outcome words anywhere, state words
// only where the sentence does not disclaim them. (The exported refusalOf reads the
// answer's *codes*; this one reads its words.)
// refusalAtText is the same question with the answer's position: where, if anywhere,
// the words refuse. A reader that has to compare the refusal against something else in
// its own clause — the send road checking whether a validity note comes first — needs
// this, and going back through a boolean would mean walking the list twice with two
// different answers (2026-12-26 review).
const refusalAtText = (text) => {
  const outcome = REFUSAL_OUTCOME.exec(text)
  let state = -1
  for (const m of text.matchAll(REFUSAL_STATE_ALL)) {
    if (stateIsCompound(text, m.index, m.index + m[0].length)) continue
    if (stateDeniedBefore(text, m.index) || stateDeniedAfter(text, m.index + m[0].length, m[0])) continue
    state = m.index
    break
  }
  if (outcome) return state >= 0 ? Math.min(outcome.index, state) : outcome.index
  return state
}
const wordRefusal = (text) => refusalAtText(text) >= 0
export const refusalAt = (words) => refusalAtText(scrubbedWords(words))

// ADVICE_WORDS is the "try again later" half of a refusal: on its own it is a
// suggestion, so only failureSaid (the road that already knows the day did not
// land) reads it, never refusalSaid.
const ADVICE_WORDS = /稍后再试|稍后重试|稍后再来|\b(?:retry later|please retry|try later|please wait|wait a moment|try again later|please try again(?!\s+(?:tomorrow|next time|the next day|then)))\b/i
export const refusalSaid = (words) => wordRefusal(scrubbedWords(words))
export const failureSaid = (words) => {
  const text = scrubbedWords(words)
  return wordRefusal(text) || ADVICE_WORDS.test(text)
}

// failureSaidWithin is the failure sentence anywhere in the answer, read at
// every node of the wrapper chain and in every field a sentence can sit in —
// not only saidBy's first non-blank string, which let a top-level message
// shadow a refusal one level down and missed a refusal two levels down
// (2026-12-19 review). The send refused a deep refusal through refusalWithin
// for codes and let the same sentence through as sent; the check-in settled
// a day beside an error.message of 失败. Both endpoints read this walk.
//
// The words inside an error or a detail object are read with the same descent
// (error:{detail:{message}} is the gateway's own wrapping): a walk that
// stopped one level in missed that refusal as well (2026-12-20 review). The
// depth is bounded, because a body that wraps itself is a loop.
const sentencesIn = (v, depth, out) => {
  if (typeof v === "string") {
    out.push(v)
    return
  }
  if (!v || typeof v !== "object" || Array.isArray(v) || depth <= 0) return
  // `data` too: a refusal wrapped as error:{data:{message}} is a refusal, and
  // the chain walk reads `data` at the node level, so an error object that
  // carries one is read the same way (2026-12-20 review).
  for (const inner of [v.message, v.msg, v.error, v.detail, v.data]) sentencesIn(inner, depth - 1, out)
}
const sentenceFields = (node) => {
  const out = []
  // Four levels from the error/detail object, matching deepSaid's five from
  // the node: an error.error.error.error.message was no sentence to this
  // walk while the check-in's failure line read it (2026-12-20 review).
  for (const v of [node?.message, node?.msg, node?.error, node?.detail]) sentencesIn(v, 4, out)
  return out
}
const saidWithin = (r, test) => {
  let node = r
  for (let i = 0; i < 9 && node && typeof node === "object" && !Array.isArray(node); i++) {
    for (const s of sentenceFields(node)) if (test(s)) return true
    node = node.data
  }
  return false
}
export const failureSaidWithin = (r) => saidWithin(r, failureSaid)
// refusalSaidWithin is the same walk without the "try again later" half: for the
// readers that must know a body refused, not merely suggested waiting (the card's
// check-in row, 2026-12-25 review).
export const refusalSaidWithin = (r) => saidWithin(r, refusalSaid)
// DAY_CLAIMED is the day-stated half of ALREADY_CLAIMED: the wording that says *this
// day* landed, which is what the card's row may draw 今天已领 from. Its older note —
// that the subject is what the card needs where the check-in does not — still holds for
// the rule branches: a check-in's answer is about today by construction (the vendor's
// measured wording, 「24小时内仅可领取一次」, names no day), while a status body's prose can be
// about a reward or yesterday — 「昨天已签到」 is not a claim that today's is gone
// (2026-12-24 re-review). The Chinese branch keeps a bare 领 (「今日已领」 is what the card
// itself says) with the same noun blacklist the day-open list uses, and the English
// branch carries `already` next to a claim verb.
// negatedAt is the negation walk around a match, moved here from the check-in hook so
// the card's row can use the same one: a Chinese negator in front of the word, or an
// English one anywhere in the same sentence, contractions and split forms alike
// (「I haven't checked in today」, 「You have not yet checked in today」). The hook owned
// this walk alone, which is how the row drew 今天已领 for a sentence the vendor had just
// negated (2026-12-26 review: one claim core, one negation walk, two readers).
export const negatedAt = (words, at, next = false) => {
  const text = String(words)
  const before = text.slice(Math.max(0, at - 64), at)
  if (/(?:不|未|没|无|勿|别)(?:[^。，,、；;：:！？!?\n（(【\[「『“"《〈.]|\.(?=[0-9])|(?<=[0-9])\.){0,3}$/.test(before)) return true
  const sentence = (before.split(/(?<![0-9])[.!?;！？。](?![0-9])/).pop() ?? "").replace(NO_ERRORS, "").replace(/\bno\s+(?:need|needed)\b/gi, "")
  if (/\b(?:\w+n['\u2019]t|not|never|no|without|unable|cannot)\b/i.test(sentence)) return true
  if (!next) return false
  const after = text.slice(at).replace(NO_ERRORS, "")
  return (
    /[.!?;！？。](?![0-9])\s*(?:(?:no[,\u2019，]*\s+)?not\s+yet(?!\s+(?:credited|added|applied|reflected|received|arrived|processed|updated|counted|recorded|granted|到账|发放|计入))|nope|尚未(?!\s*(?:到账|发放|计入|入账|到帐|收到|入包))|还没有(?!\s*(?:到账|发放|计入|入账|到帐|收到|入包))|没有(?:领取|签到|领过|领到|签过)?(?=[，,。.!?！？]|$)|否(?![一-龥])|不(?=$|[，,。；;、！!？?]|\s*(?:是|行)(?:[的呀啊了吧嘛呢])*(?![一-龥]))|\bno\b(?=[\s,，.。!！?？;；]*$))/i.test(after) ||
    /[,，:：]\s*(?:不(?=$|[，,。；;、！!？?]|\s*(?:是|行)(?:[的呀啊了吧嘛呢])*(?![一-龥]))|否(?![一-龥])|\bno\b(?=[\s,，.。!！?？;；]*$))/.test(after)
  )
}
// DAY_CLAIMED is the card's reader for "the day's claim has landed": CLAIM_DAY, with
// the shared negation walk applied — so a wording the hook reads one way the row reads
// the same way (2026-12-26 review: 「今日已领」, 「已经领取过了」, 「Today is claimed.」 and
// 「I haven't checked in today」 each split the pair in turn; the round before had made
// DAY_CLAIMED a copy of the hook's whole list, CLAIM_RULE included, which read a cap
// stated as a rule as if today had landed).
const DAY_CLAIMED = CLAIM_DAY
// the /g twins, for the scan above: matchAll needs one, and `.test` on a global
// pattern would carry lastIndex between calls
const DAY_CLAIMED_ALL = new RegExp(DAY_CLAIMED.source, "gi")
const ALREADY_CLAIMED_ALL = new RegExp(ALREADY_CLAIMED.source, "gi")
// firstClaimAt is the hook's question with the row's scan: the first claim the sentence
// does not negate, over the whole list including the cap branches. The hook used to take
// the bare first match, so 「不能重复领取，今日已领」 — a negated rule ahead of a stated day —
// answered the day open while the row drew 今天已领 (2026-12-27 re-review: one list, one
// scan, and the disagreement came back through the reader that asked it)
export const firstClaimAt = (words) => firstClaim(words, ALREADY_CLAIMED_ALL)
// dayClaimSaid and dayOpenSaid are the two directions of the same question, read by
// the card's check-in row and the check-in hook off one pair of lists. The row used
// to decide from the four boolean spellings alone, so `{isSigned:true,
// message:"今天还没有签到"}` drew 「今天已领」 beside the check-in's own `failed` for that
// sentence, and `{isSigned:false, message:"今天已签到"}` offered a claim the vendor had
// just stated as gone (2026-12-24 re-review: two readers, one question). A sentence
// that states the other direction is not evidence at all: ALREADY_CLAIMED outranks
// NOT_CLAIMED inside one sentence, as it does in claimDenied.
// The ordering is claimDenies's and it is the same in both directions: a sentence
// that states the day's claim is not cancelled by a denial sitting in the same body
// (the claim is what the vendor closed), and a denial is only a denial where no claim
// was stated. The first cut had it backwards on the card — DAY_CLAIMED was vetoed by
// ANY NOT_CLAIMED hit in the same sentence — so `{isSigned:false, message:"今天还没有领
// 取，今天已签到"}` drew 还没领 while check-in answered `done` for the same body
// (2026-12-25 review: two readers, one ordering).
const firstClaim = (words, list) => {
  const text = String(words)
  for (const m of text.matchAll(list)) if (!negatedAt(text, m.index, true)) return m
  return null
}
export const dayClaimMatch = (words) => firstClaim(words, DAY_CLAIMED_ALL)
// negatedDayClaim is the denial written with the day's own claim as its subject:
// 「You have not already claimed today」. A *rule* negated the same way (「不能重复领取」)
// is a cap stated in the negative, which says nothing about whether today landed, so the
// hook asks for the day shape here (2026-12-27 re-review)
export const negatedDayClaim = (words) => {
  const text = String(words ?? "")
  for (const m of text.matchAll(DAY_CLAIMED_ALL)) if (negatedAt(text, m.index, true)) return true
  return false
}
// answeredByNext is the day's question asked and answered inside one body — 「Signed in
// today? Not yet.」 — where the claim's own clause is clean and the sentence after it
// denies, so `negatedAt`'s next branch is what says so. The row used to fall back on
// `isSigned:true` there and draw 今天已领 for a day the vendor had just closed in words,
// while the hook answered `failed` (2026-12-27 re-review: the open-day reader asks this
// too; the claim reader does not need it, since firstClaim already skips a negated match).
const answeredByNext = (words) => {
  const m = DAY_CLAIMED.exec(String(words))
  return Boolean(m) && negatedAt(words, m.index, true) && !negatedAt(words, m.index, false)
}
export const dayClaimSaid = (r) => saidWithin(r, (words) => Boolean(dayClaimMatch(words)))
// successDeniedIn is the vendor's success word negated in the next sentence or clause
// (「签到成功？否」, "check-in successful? not yet"): the check-in answers it as a failure,
// and the card's row drew 今天已领 off `isSigned:true` for the same body (2026-12-27
// re-review). One reader, asked by both.
export const successDeniedIn = (r, successRe) => {
  for (const s of sentencesWithin(r)) {
    const t = String(s ?? "")
    const m = successRe.exec(t)
    if (!m) continue
    // A negator standing in front of the word is the vendor calling the attempt a failure
    // (「并没有领取成功」, 「not successfully checked in」 are all failure sentences too), so this
    // reader has nothing left to say about it (2026-12-27 re-review: the branch that asked
    // whether such a sentence carried no failure word measured inert over the whole corpus)
    if (negatedAt(t, m.index, false)) {
      // 「别想签到成功」 and 「勿签到成功」 are denials the failure list does not carry, so the
      // sentence's own negator still decides here; every form the list does carry
      // (「并没有领取成功」, 「not successfully checked in」) stays its business
      // (2026-12-27 re-review: the branch measured inert over the suite's literals)
      if (!failureSaid(t)) return true
      continue
    }
    // …while the denial written *after* the word answers it, whoever spoke beside it:
    // 「稍后再试：签到成功？否」 drew 今天已领 on the card beside a check-in that failed
    // (2026-12-27 re-review)
    if (negatedAt(t, m.index, true)) return true
  }
  return false
}
export const dayOpenSaid = (r) =>
  saidWithin(
    r,
    // negatedDayClaim is the hook's question about a claim it then took back: a body
    // that says 「没有今日已签到」 is open on the check-in road and must not draw 今天已领
    // on the card (2026-12-27 re-review: one reader asked, the other did not)
    (words) =>
      (NOT_CLAIMED.test(String(words)) || answeredByNext(String(words)) || negatedDayClaim(String(words))) && !dayClaimMatch(String(words)),
  )

// sentencesWithin is every sentence the answer carries: each field that can
// hold one, at every node of the wrapper chain. saidBy answers with the first
// non-blank string of a node, so a sentence in a second field was invisible to
// the readers that used it (2026-12-20 review): a denial in error.message was
// read by the failure walk and not by the denial walk, and the day's wording
// in a second field was not read at all. One list, read the same way.
export const sentencesWithin = (r) => {
  const out = []
  let node = r
  for (let i = 0; i < 9 && node && typeof node === "object" && !Array.isArray(node); i++) {
    for (const s of sentenceFields(node)) out.push(s)
    node = node.data
  }
  return out
}

export const expiredWord = (word) =>
  typeof word === "string" && /^(?:invalid_token|token_expired|token_invalid|unauthorized)$/i.test(word.trim())

export const clientGated = (word, said) =>
  (typeof word === "string" && word.toLowerCase() === "client_not_supported") ||
  /client_not_supported|login credential is restricted to Codar|Use an API key for other clients/i.test(typeof said === "string" ? said : "")

// gateWithin is the client gate anywhere in the wrapper chain. The gateway is
// free to keep its success word on the envelope and put the refusal under
// `data` — a shape read as a claim settled a check-in that never landed and
// drew a balance card for an account chat refuses. Every node the walk reaches
// is judged the way the flat answer is: its own word code, or its sentence.
export const gateWithin = (r) => {
  let node = r
  for (let i = 0; i < 9 && node && typeof node === "object" && !Array.isArray(node); i++) {
    if (clientGated(errorCodeOf(node), saidBy(node))) return true
    // Every field a sentence can sit in, not `saidBy`'s first non-blank one:
    // an answer that keeps 「查询成功」 outside and the gate's sentence in
    // `detail.message` was the gate when the sentence was the node's own
    // message and a success otherwise — the same content read differently by
    // which slot it sat in, the defect class this file keeps closing
    // (2026-12-22 review; the rule is the one the day-word walks got on
    // 2026-12-20).
    for (const s of sentenceFields(node)) if (clientGated("", s)) return true
    node = node.data
  }
  return false
}

// restrictedWithin is the account restriction's word anywhere in the wrapper
// chain. When an answer states both this and the client gate, the restriction
// speaks: its fix is the vendor's support, and it is the order both balance
// readers keep.
export const restrictedWithin = (r) => {
  let node = r
  for (let i = 0; i < 9 && node && typeof node === "object" && !Array.isArray(node); i++) {
    // every field of the node, with `detail`/`error` read before its own
    // `code`: `{code:"already_claimed", detail:{code:"account_restricted"}}`
    // is a refused account, and reading the business word first settled the
    // day instead (2026-11-26 review)
    for (const c of [node?.detail?.code, node?.error?.code, node?.code]) {
      const word = typeof c === "string" ? c.trim() : ""
      if (word && restrictedWord(word)) return true
    }
    // And the word one wrapper deeper (error.detail.code): a restriction
    // read at one depth and missed at the next is the same split the
    // numeric codes had (2026-12-20 review).
    for (const c of deepCodes(node)) if (c.word && restrictedWord(c.word)) return true
    // The restriction's sentence in any field it can sit in, for the same
    // reason as the gate above: a body whose outer message is 「签到成功」
    // hid 「api access is restricted」 in `detail.message` from this walk
    // (2026-12-22 review).
    for (const s of sentenceFields(node)) if (restrictedSaid(s)) return true
    node = node.data
  }
  return false
}

// policyRefusal is the two vendor policy refusals every reader of an answer
// keeps: the account restriction first (its fix is the vendor's support), then
// the client gate — wherever the words or the word-code sit, not only beside
// a refusal code. A 200 that carries the policy sentence in `detail.message`
// beside a stale token, scene, list or claim is no success to any reader; the
// check-in, the send and the balances already ask this, and a reader that
// reads the payload anyway decides the same question the other way
// (2026-12-22 re-review). Returns the sentence to show, or "" for an answer
// that names neither policy.
export const policyRefusal = (r) =>
  restrictedWithin(r) ? ACCOUNT_RESTRICTED : gateWithin(r) ? CLIENT_GATED : ""

// retryAfterOf is a Retry-After header as seconds: the header says either a
// number of seconds or an HTTP date, and only a value this calendar can turn
// into a wait is used. A value that is neither is not read at all: parsing
// a non-date with Date.parse is how "3600.5" became the year 3600 and a
// wait of 31 years. A wait past a week is not one the check-in can name
// (MAX_CHECKIN_WAIT_SECS) — the day is a rolling 24 hours — so it is treated
// as "we cannot use this", the same answer checkinWaitSecs gives, rather
// than clamped to a week and reported as if the vendor had said it. 0 when
// the header said nothing usable.
export const retryAfterOf = (v) => {
  const said = typeof v === "string" ? v.trim() : ""
  if (!said) return 0
  let secs = 0
  if (/^[0-9]+$/.test(said)) secs = Number(said)
  else if (/[A-Za-z]/.test(said)) {
    // an HTTP date always carries letters (a month name); a bare number or a
    // fractional one does not, and is not a date.
    const at = Date.parse(said)
    if (Number.isFinite(at)) secs = Math.ceil((at - Date.now()) / 1000)
  }
  if (!Number.isFinite(secs) || secs <= 0 || secs > MAX_CHECKIN_WAIT_SECS) return 0
  return Math.floor(secs)
}

// whyOf is the message to show for an error, without the token it might name.
export const whyOf = (e) => (e instanceof Error ? e.message : String(e ?? ""))

// controlChars would break a card's line, reorder what follows it, or ride
// along invisibly: a vendor string is shown as one line, never as a control
// sequence. C0 and C1 controls, the zero-width marks, the bidi overrides and
// isolates (a right-to-left override reverses the text after it), the line
// and paragraph separators, a byte-order mark.
export const controlChars =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\ufff9-\ufffb]/g

// cut is a string clipped to at most n code points: never longer than the card
// reads, and never ending in half a character. The length check is the UTF-16
// one first — when that already fits, no cut is needed and the array work is
// skipped — then the clip walks code points, so a string that ends on an emoji
// is not broken into a lone surrogate (JSON.stringify writes one as \ud83d and
// the host's decoder reads it as U+FFFD). A vendor name and a vendor message
// both come through here, so they break at the same place.
//
// The walk is over s.slice(0, 2 * n), not the whole string: n code points take
// at most 2n UTF-16 units, so nothing that belongs in the answer is past 2n,
// and a vendor's 8 MB sentence costs a 2n-unit array rather than an 8M-entry
// one (measured before this: 156 ms and 76 MB of heap for 8 MB). A surrogate
// pair straddling the 2n boundary becomes a lone surrogate — always after the
// n code points taken, so it never reaches the answer.
export const cut = (s, n) => (s.length <= n ? s : Array.from(s.slice(0, 2 * n)).slice(0, n).join(""))

// hasSurrogate is a string that holds a lone surrogate: a vendor field the
// JSON parser handed over as one (an escape half of a pair). Written back out
// it becomes that escape in the file, and a reader of the file gets half a
// character; such a value is not written at all.
const hasSurrogate = (s) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s)

// cleanText is a vendor string as a card can show it: control characters
// out, one line (runs of spaces folded), and never longer than a card reads.
// Only the first MAX_SCRUB_CHARS characters are cleaned: a card shows 120,
// and folding the runs of a multi-megabyte name cost seconds in a host every
// plugin shares (measured 2026-11-03: 2.5 s for an 8 MB name of newlines and
// control characters). The cut below drops the rest anyway, so the tail is
// never read — a 120-character answer needs at most 120 characters of input
// plus whatever folding removes, and 8k leaves room for a vendor that pads.
export const cleanText = (s) => cut(String(s).slice(0, MAX_SCRUB_CHARS).replace(controlChars, " ").replace(/\s{2,}/g, " ").trim(), 120)

// jwtShape is a credential as a server might quote it back. Every Codar token
// is a JWT, and every JWT segment is base64url. A server can wrap the token
// at any column or insert whitespace anywhere in the message; the shape must
// match both intact tokens and the same token split with spaces/newlines.
//
// The first alternative is the token itself: an eyJ-started segment, then
// dot-separated segments, whitespace allowed inside either (so the whole
// token cuts regardless of where lines were inserted). The second is the same
// token with its eyJ head eaten — a message that swallowed the first letter
// ("…ror: bGciOiJIUzI1NiJ9.eyJzdWIi…") still leaves a usable credential, and
// it is dot-separated base64url just the same; the 16-character floor on both
// segments keeps host names and file names out of it. The third is a
// signature segment quoted on its own: 40+ base64url characters (a HS256
// signature is 43) carrying an upper case, a lower case and a digit, which
// words and all-lowercase hex hashes do not. A real JWT requires two dots; we
// allow 1–2 extra segments for safety, and prose that happens to fit these
// shapes will be cut too — acceptable in an error message, where failing
// closed (removing more rather than less) matters.
export const jwtShape =
  /eyJ[\w-]*(?:\s+[\w-]+)*(?:\s*\.\s*[\w-]+(?:\s+[\w-]+)*){0,2}|(?<![\w-])[\w-]{16,}(?:\s*\.\s*[\w-]{16,}){1,2}(?![\w-])|(?<![\w-])(?=[\w-]{40})(?=[\w-]{0,39}\d)(?=[\w-]{0,39}[A-Z])(?=[\w-]{0,39}[a-z])[\w-]{40,}(?![\w-])/g

// KNOWN_JWT is the token every JWT starts with: its header for HS256, which
// is what a Codar token is. The keyless shape pass decodes with it to find
// an encoded copy of a token it was not given.
const KNOWN_JWT = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${"A".repeat(64)}.${"A".repeat(43)}`

// configPath is where the Codar app keeps its own config. The app takes
// CODAR_HOME over the home directory when it is set (its sidecar's
// `codar config path` says so), so the file is looked for in the same
// place the app would have written it — value verbatim, not trimmed:
// `CODAR_HOME="  /tmp/x  "` answers `  /tmp/x  /config.json` from the
// sidecar (measured against the installed app), so a plugin that trimmed
// would read a file the app never wrote. An empty value is the app's
// "not set" and falls back to ~/.codar.
// safeHome is os.homedir() with its failure mode made into a value. It can
// throw (ENAMETOOLONG from a very long HOME, ENOBUFS on some shells), and both
// callers sit outside the sign-in's own try, so the raw SystemError escaped the
// hook as a rejection and the person saw nothing (2026-11-29 review).
const safeHome = () => {
  try {
    return homedir()
  } catch {
    return ""
  }
}

export const configPath = () => {
  const home = String(process.env.CODAR_HOME ?? "")
  // The value is used as the app uses it, whitespace and all: an absolute path
  // with a trailing space is still that path, and a relative one is what the
  // app was measured to answer. A value this function rewrote would read a file
  // the app never wrote (2026-11-29 review).
  return join(home || join(safeHome(), ".codar"), "config.json")
}

// shownPath is a local path as a sign-in message may say it: under the home
// directory the home part is written ~, so a dialog read off a screenshot or
// pasted into an issue carries no account name. Any other path is the user's
// own choice (CODAR_HOME, a test's temp dir) and is said as it is.
export const shownPath = (file) => {
  const home = safeHome()
  if (!home) return file
  const rel = relative(home, file)
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? `~${sep}${rel}` : file
}

// appToken reads the token the Codar desktop app keeps, for the "read from
// this machine" sign-in: provider.speedai.token in ~/.codar/config.json
// (%USERPROFILE%\.codar\config.json on Windows, as the app's own docs say;
// on macOS/Linux the home directory is the same place). Read only — the file
// is the app's, and the plugin never writes it. A failure says why in words
// the sign-in dialog can show, since this runs where no card exists yet.
// MAX_CONFIG_BYTES caps how much of the app's config is read: the file is
// the app's own, but a damaged one (a FIFO, a directory, a runaway write)
// must not hang or exhaust the reader. 1 MiB is ~20x a real config.
export const MAX_CONFIG_BYTES = 1024 * 1024
// readConfigText reads the app's config with that cap. A path that is not a
// regular file is refused from the descriptor it was opened on — a FIFO would
// block a plain read for ever — and a file past the cap is refused by its
// size, before its bytes are pulled into the host process. The error carries
// a code the callers turn into their own sentence (ENOENT, EFBIG, EFTYPE).
export const readConfigText = (file) => {
  // One open decides the shape and reads the bytes, as the sweep's own ready
  // read does: a stat of the path and then a read of the path let a same-user
  // process swap the config for a FIFO between them, and this hook runs in
  // the one host process every plugin shares — the read would block it for
  // ever. O_NONBLOCK makes the open of a FIFO answer instead of waiting, and
  // the descriptor's own fstat refuses it; O_NOFOLLOW is left out on purpose,
  // so a person who keeps ~/.codar/config.json behind a link still reads it.
  //
  // A read that a rewrite raced retries once before it is reported: Codar
  // rewrites this file when it renews a token, which is exactly when a card
  // read is likely, and asking the person to retry a normal login for a
  // microsecond window is worse than reading it again.
  const attempt = () => {
    let fd
    try {
      fd = openSync(file, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0))
    } catch (e) {
      // A unix socket answers open() with a platform errno instead of bytes
      // (macOS reports -102, Linux ENXIO), so the descriptor check below never
      // runs; it is the same "not a regular file" answer as that check, not a
      // permissions problem the caller should send the person to fix.
      // A permission answer is not a shape answer: a link to a file this
      // process may not read answers EACCES, and calling that "not a regular
      // file" sends the person to the wrong fix.
      if (e?.code !== "ENOENT" && e?.code !== "EACCES" && e?.code !== "EPERM") {
        let named = null
        try {
          named = lstatSync(file)
        } catch {
          named = null
        }
        if (named && !named.isFile()) throw Object.assign(new Error("not a regular file"), { code: "EFTYPE" })
      }
      throw e
    }
    try {
      const st = fstatSync(fd)
      if (!st.isFile()) throw Object.assign(new Error("not a regular file"), { code: "EFTYPE" })
      if (st.size > MAX_CONFIG_BYTES) throw Object.assign(new Error("file is larger than the cap"), { code: "EFBIG" })
      const bytes = Buffer.alloc(st.size)
      let off = 0
      // a file still being written may answer short: read until the size the
      // descriptor stated is filled, and take what arrived if it shrank
      while (off < st.size) {
        const n = readSync(fd, bytes, off, st.size - off, off)
        if (!n) break
        off += n
      }
      // The size and the write time must be the ones the descriptor stated
      // before the read: a file truncated while it is read hands back a prefix,
      // and a prefix of a config file can still be valid JSON with a token in
      // it. EAGAIN says "read it again", which is what the caller's sentence
      // asks the person to do once the retry below has also failed.
      // A short read is the same answer: the descriptor stated a size and the
      // bytes did not fill it, so what is in hand is a prefix (which can still
      // parse as JSON with a token in it) — read it again rather than hand it on.
      if (off < st.size) throw Object.assign(new Error("file changed while it was read"), { code: "EAGAIN" })
      const after = fstatSync(fd)
      if (after.size !== st.size || after.mtimeMs !== st.mtimeMs) {
        throw Object.assign(new Error("file changed while it was read"), { code: "EAGAIN" })
      }
      return bytes.subarray(0, off).toString("utf8")
    } finally {
      closeSync(fd)
    }
  }
  try {
    return attempt()
  } catch (e) {
    if (e?.code !== "EAGAIN") throw e
    return attempt()
  }
}

export function appToken(file = configPath()) {
  // The error text says ~/.codar/config.json rather than the full local path:
  // the sign-in dialog shows up in screenshots, screen recordings and issues,
  // and the home-directory part carries the user name. A path the user built
  // himself can carry a credential-shaped segment too (CODAR_HOME is read
  // verbatim); the shape rules blank it like they would in any other line.
  const shown = scrubShapes(shownPath(file), "")
  let text
  try {
    text = readConfigText(file)
  } catch (e) {
    // "Does not exist" and "cannot be read" are different things: telling
    // someone to "sign in to Codar once" does not fix a permissions problem,
    // and sending them there is a wasted trip.
    if (e?.code === "ENOENT") return { error: `没找到 ${shown}，先在这台机器上登录一次科搭，或在「科搭令牌（留空读本机）」里粘贴一个令牌` }
    if (e?.code === "EFBIG") return { error: `读不了 ${shown}（文件太大，超过 1 MB），不是科搭的配置；在「科搭令牌（留空读本机）」里粘贴一个令牌` }
    if (e?.code === "EFTYPE") return { error: `读不了 ${shown}（不是一个普通文件），不是科搭的配置；在「科搭令牌（留空读本机）」里粘贴一个令牌` }
    if (e?.code === "EAGAIN") return { error: `读不了 ${shown}（文件在读取时被改动），再试一次，或在「科搭令牌（留空读本机）」里粘贴一个令牌` }
    return { error: `读不了 ${shown}（${e?.code ?? whyOf(e)}），检查文件权限后重试，或在「科搭令牌（留空读本机）」里粘贴一个令牌` }
  }
  let token = ""
  try {
    // A config written on Windows may carry a BOM, and JSON.parse refuses
    // the whole file over it — the same leading character request() strips
    // from a vendor answer.
    // Only a string is a key. `String(["eyJ…"])` is the token itself, so the
    // first cut of this read a one-element list in the app's file as a credential
    // while the sibling reader of the same field (`tokenOf`, and the rule this
    // file states for a key: "only a string is a key") refuses it (2026-12-31
    // review — two readers of "is this field a key", one answer each).
    const said = JSON.parse(text.replace(/^\uFEFF/, ""))?.provider?.speedai?.token
    token = typeof said === "string" ? said.trim() : ""
  } catch {
    return { error: `${shown} 读不出 JSON，可能损坏了；在「科搭令牌（留空读本机）」里粘贴一个令牌` }
  }
  if (!token) return { error: `${shown} 里没有 provider.speedai.token；先在这台机器上登录一次科搭，或改用粘贴` }
  if (!tokenOf({ type: "api", key: token })) return { error: `${shown} 里的令牌无法识别；在「科搭令牌（留空读本机）」里粘贴一个令牌` }
  // every call this plugin makes sends the account name from the token's
  // own claims; one without it would be saved and then fail on the card
  if (!usernameOf(token)) return { error: `${shown} 里的令牌没有账号名；打开一次科搭重新登录，或在「科搭令牌（留空读本机）」里粘贴一个令牌` }
  if (expired(token)) return { error: `${shown} 里的令牌已过期；打开一次科搭让它续期，再试一次` }
  return { token }
}

// saidBy is what an answer says in words, read the way the vendor's own client
// reads it (app.asar's vo): the first non-blank string among the top-level
// message/msg/error/detail and the same four under `data`. Read as `message`
// alone, a refusal the vendor spelled in `msg`, and an "already claimed" note
// under `data`, both came out as no text at all — the check-in then reported a
// failure where the day was simply already claimed, and the card dropped what
// the vendor said about every other refusal.
// deepCodes is what a node says about itself when its own fields are silent:
// the code a refusal carried one or two wrappers down. The refusal walk finds
// a refusal five levels down (refusalWithin's codesUnder), and the readers
// that name it read one level, so the same body was a refusal to one reader
// and an empty answer to another — a card with no reason, and a dead sign-in
// that was not marked expired (2026-12-20 review).
//
// The order is the family's: a node's error and its detail speak before the
// node's own code, because that is what keeps a restriction named beside a
// business word — `{code:"already_claimed", detail:{code:"account_restricted"}}`
// is an account restriction, not a claim (the 2026-11-26 rule, and the pin at
// test/plugin.test.mjs:923). Reading the node's own code first at depth made
// the deep spelling of that body answer like the day's word while the
// spelling one level up answered like the restriction (2026-12-20 review).
export const deepCodes = (node, depth = 5) => {
  const out = []
  const code = (v) => {
    const raw = v?.code
    // A string is a word only when codeOf cannot read it as a number:
    // "1e999" is Infinity — a code — and was read as a business word while
    // codeOf read it as a number (2026-12-20 review).
    const word = typeof raw === "string" && raw.trim() && Number.isNaN(Number(raw)) ? raw.trim() : ""
    const num = word ? NaN : codeOf(raw)
    const number = typeof num === "number" && !Number.isNaN(num) ? num : NaN
    if (!word && Number.isNaN(number)) return null
    return { number, word, said: typeof raw === "string" && raw.trim() ? raw.trim() : "", message: typeof v?.message === "string" ? v.message : "" }
  }
  const walk = (v, left, skipOwn) => {
    if (!v || typeof v !== "object" || Array.isArray(v) || left <= 0) return
    // The node's own level is read before its subtree: the error and the
    // detail beside a node's code speak first (the family's order, the pin at
    // test/plugin.test.mjs:923), and the codes under them are read after, so
    // a refusal one level down is not buried under a business word two levels
    // down — the client gate at error.detail.code is the refusal, and the
    // day's word inside it is not (2026-12-20 review).
    //
    // A child's own code was pushed by its parent's loop above; its walk
    // skips it so one code is not stated twice (2026-12-20 review).
    for (const inner of [v.error, v.detail]) {
      const got = code(inner)
      if (got) out.push(got)
    }
    if (!skipOwn) {
      const own = code(v)
      if (own) out.push(own)
    }
    walk(v.error, left - 1, true)
    walk(v.detail, left - 1, true)
    walk(v.data, left - 1, false)
  }
  walk(node, depth, false)
  return out
}

// deepSaid is the sentence a node carries when its own fields are silent: the
// message one or two wrappers down (error.detail.message). The check-in's
// failure line said "HTTP 400" where the vendor said 失败, while the day's
// statement read the same sentence fine (2026-12-20 review).
const deepSaid = (node, depth = 5) => {
  const out = []
  const walk = (v, left) => {
    if (!v || typeof v !== "object" || Array.isArray(v) || left <= 0) return
    for (const key of ["message", "msg"]) {
      if (typeof v[key] === "string" && v[key].trim()) out.push(v[key])
    }
    for (const inner of [v.error, v.detail, v.data]) walk(inner, left - 1)
  }
  walk(node, depth)
  return out
}

export const saidBy = (body) => {
  if (!body || typeof body !== "object") return ""
  // `detail` is an object in the vendor's own refusals — the gateway answers
  // `{"detail":{"code":"account_restricted","message":"…"}}` — so an entry is
  // read for the words inside it as well as for being words itself.
  const words = (v) => {
    if (typeof v === "string" && v.trim()) return v
    if (v && typeof v === "object") {
      for (const inner of [v.message, v.msg, v.error, v.detail]) if (typeof inner === "string" && inner.trim()) return inner
    }
    return ""
  }
  const data = body.data && typeof body.data === "object" ? body.data : null
  for (const said of [body.message, body.msg, body.error, body.detail, data?.message, data?.msg, data?.error, data?.detail]) {
    const got = words(said)
    if (got) return got
  }
  // One wrapper deeper than the fields above: the sentence inside
  // error.detail, which the failure line lost while the day's statement read
  // it fine (2026-12-20 review).
  return deepSaid(body)[0] ?? ""
}

// errorCodeOf is the business code a vendor's refusal carries, where it
// carries one: top-level `code` when it is a word, else `detail.code`. The
// plugin's own messages are not built from a bare status, so a refusal that
// says `account_restricted` can say so instead of "sign in again".
// DAY_WORD is the day's own statement in the vendor's code spelling: the
// one word that is not a refusal, so a refusal beside it (or inside it) is
// the refusal the reader must name (2026-12-20 review).
const DAY_WORD = /^already[\s_-]*claimed$/i
// isDayWord is the one word that is not a refusal, in the case and spacing
// variants the vendor's gateway has been seen to rewrite: the check-in's
// readers and refusalWithin compared the literal spelling, so "Already_Claimed"
// was a refusal to one reader and the day's statement to another
// (2026-12-20 review).
export const isDayWord = (w) => typeof w === "string" && DAY_WORD.test(w.trim())

// dayClaimNode is the node whose *code* states the day's claim, as deep as the
// wrapper chain goes: the check-in read the claim wording and the word code as two
// separate questions, so `{code:200, data:{code:"already_claimed", message:"今天还没有
// 领取"}}` was settled 「今天已领」 by the card's row and `failed` by the hook, which then
// re-asked a day the vendor had closed (2026-12-25 review). Both roads ask this one
// walk, and a code answer outranks a sentence the way an ALREADY_CLAIMED sentence
// does in claimDenied — it is the same ordering, not a second one.
export const dayClaimNode = (r) => {
  let node = r
  for (let i = 0; i < 9 && node && typeof node === "object" && !Array.isArray(node); i++) {
    if (isDayWord(errorCodeOf(node))) return node
    node = node.data
  }
  return null
}

// wordList is every word code a body states, in the family's order: the
// shallow fields first, then the deep walk. errorCodeOf and refusalOf read
// the same list, so a restriction beside a refusal is named by both.
const wordList = (body) => {
  const out = []
  // At each level the error and the detail speak before the node's own code,
  // as deepCodes reads them: `{code:"rate_limited", detail:{code:"client_not_supported"}}`
  // is the client gate, not the rate limit (2026-12-20 review). A string
  // codeOf can read as a number is not a word, "1e999" included.
  for (const c of [body?.error?.code, body?.detail?.code, body?.code, body?.data?.error?.code, body?.data?.detail?.code, body?.data?.code]) {
    const text = typeof c === "string" ? c.trim() : ""
    if (text && Number.isNaN(Number(text))) out.push(text)
  }
  for (const c of deepCodes(body)) if (c.word) out.push(c.word)
  return out
}

export const errorCodeOf = (body) => {
  // A code that is a word, wherever the vendor put it: top-level `code`,
  // `error.code` (the vendor wraps refusals there too), `detail.code`, or the
  // same under `data` — including `data.error.code`, the wrapped shape of the
  // `error.code` refusal. A numeric code is not a business code word —
  // returning "401" here put a status where a word belongs, and callers that
  // want the number read codeOf — so only a code carrying a non-digit is kept.
  // A numeric string with surrounding space or a decimal/exponent spelling
  // (" 200 ", "200.0", "2e2") is a number codeOf reads as 200: testing the raw
  // text treated the spaces and the dot as "a word", refused a healthy catalog,
  // dropped the check-in status row, and masked a real account_restricted
  // behind a " 200 " envelope. Number.isFinite is the same reader codeOf uses.
  //
  // The order is the answer's own fields first, then the wrapper's — with the
  // wrapper's `detail`/`error` ahead of its `code`, which is what keeps a
  // restriction named beside a business word: `{data:{code:"already_claimed",
  // detail:{code:"account_restricted"}}}` is an account restriction, not a
  // claim. Reading the wrapper's `code` first (a walk that stopped each node at
  // its own `code`) turned that body into 「今天已领」 over a refused account —
  // the 2026-11-26 review's own defect class, introduced by this walk and
  // reverted here.
  // Deeper than the shallow fields: the word a refusal carried one wrapper
  // further down (error.detail.code), which nobody read — the check-in
  // answered 「签到成功」 over an account_restricted it was not told about
  // (2026-12-20 review).
  //
  // The day's own word is the exception, not a refusal: a refusal beside it
  // is the refusal, and so is a refusal one level inside it. The same
  // content must not read differently depending on which slot it sits in,
  // and the same content in `error.detail` and in `data.data` used to answer
  // differently — the day's word won one slot and lost the other (2026-12-20
  // review).
  const words = wordList(body)
  const refusal = words.find((w) => !DAY_WORD.test(w))
  return refusal ?? words[0] ?? ""
}
// MAX_ANSWER_BYTES is how much of a vendor's answer request() reads before it
// gives up. Every endpoint this plugin calls answers in kilobytes (the whole
// catalog is tens of them); a body past this is not an answer we could use,
// and holding it costs the host — one process shared by every plugin — memory
// in the size of whatever the vendor sends. 8 MiB is ~200× the catalog.
export const MAX_ANSWER_BYTES = 8 * 1024 * 1024

// readAnswer is a Response's body as text, refusing one larger than
// MAX_ANSWER_BYTES. The read goes through the body stream so the limit is
// applied while reading rather than after: res.text() holds the whole answer
// first, whatever its size. A Response that offers no stream (a stub in a
// test) falls back to text().
export const readAnswer = async (res) => {
  const stream = res.body
  if (!stream || typeof stream.getReader !== "function") {
    // No stream to count through. Check what the answer says about its own
    // size first: a Content-Length past the cap is refused without reading
    // it. What is left — a Response with neither a stream nor a length, a
    // stub in a test — is read whole and then measured, so the cap holds on
    // every path rather than only the one with a readable body.
    //
    // A compressed body is a different number on the wire and after the
    // fetch's own decompression, but every transport hands back the decoded
    // bytes (Bun's and Node's fetch decode, and the Go proxy's client is
    // given Accept-Encoding by net/http and decodes what it asked for): the
    // stream below yields decompressed chunks, so the cap counts what a
    // decompression bomb would actually cost. An answer is not refused for
    // stating a Content-Encoding — the vendor started gzipping the QR
    // endpoint and every sign-in failed on a header that no longer described
    // the bytes.
    const stated = Number(res.headers?.get?.("content-length"))
    if (Number.isFinite(stated) && stated > MAX_ANSWER_BYTES) throw new ApiError(`厂商应答超过 ${MAX_ANSWER_BYTES / 1024 / 1024} MB，已放弃`, 0, { code: "answer_too_large" })
    const text = await res.text()
    if (Buffer.byteLength(text, "utf8") > MAX_ANSWER_BYTES) throw new ApiError(`厂商应答超过 ${MAX_ANSWER_BYTES / 1024 / 1024} MB，已放弃`, 0, { code: "answer_too_large" })
    return { text }
  }
  const reader = stream.getReader()
  // Decoded as it arrives, not into a contiguous copy at the end: an 8 MiB
  // answer held the chunk array and the copy at the same moment, 16 MiB of
  // arrayBuffers inside the shared host at the ceiling this cap exists for
  // (2026-12-13 review, measured). The streaming form keeps multi-byte
  // characters whole across chunk boundaries, which is why the old code
  // deferred decoding at all.
  const decoder = new TextDecoder()
  let text = ""
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > MAX_ANSWER_BYTES) {
      // telling the server to stop; an implementation that cannot is not a
      // reason to fail differently
      try {
        await reader.cancel()
      } catch {}
      throw new ApiError(`厂商应答超过 ${MAX_ANSWER_BYTES / 1024 / 1024} MB，已放弃`, 0, { code: "answer_too_large" })
    }
    text += decoder.decode(value, { stream: true })
  }
  // the tail (and any character a chunk boundary left half-read)
  text += decoder.decode()
  return { text }
}

// headerWaits holds a 2xx answer's Retry-After header, keyed by the answer
// object request() returns (see request): the header lives on the Response,
// which is gone once the body is handed back, and a 200 whose *business* code
// refuses (a 429/503 stated in the body) is exactly the case where the
// gateway's Retry-After is the only wait on the wire. WeakMap, so the entry
// dies with the answer.
const headerWaits = new WeakMap()
export const headerWaitOf = (r) => (r && typeof r === "object" ? headerWaits.get(r) ?? 0 : 0)

// givenTimeouts is the timeout each request was handed, newest last, kept for
// the suite (testables.givenTimeouts). A test that measures the budget used to
// read it off a global setTimeout spy, which also recorded whatever a runtime
// socket or another test scheduled in the same window — under a randomized
// order a stranger's number landed first and the assertion read that
// (2026-12-05 test review). This is the value this code computed, from this
// code's own call. Bounded: the last 16.
const givenTimeouts = []
// givenSeq counts every request, not just the ones the ring still holds: a
// test reads "the values since my mark", and a ring's own length stops growing
// once it is full (which made every reading after the sixteenth request empty).
let givenSeq = 0
const givenTimeoutsOf = () => ({ seq: givenSeq, values: [...givenTimeouts] })

export async function request(url, { method = "GET", body, token, timeoutMs = TIMEOUT_MS, fetchImpl = fetch, ua = UA_DESKTOP, businessCodes = false, signal: outer } = {}) {
  const ctl = new AbortController()
  givenTimeouts.push(Number(timeoutMs))
  givenSeq++
  if (givenTimeouts.length > 16) givenTimeouts.shift()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  // A caller's own signal (the sign-in page's, closed with its listener) ends
  // the request as its timeout would: the call is abandoned, not awaited to
  // the vendor's pace, and the AbortError is read below as the abandonment it
  // is.
  const onOuter = () => ctl.abort()
  if (outer?.aborted) ctl.abort()
  else outer?.addEventListener?.("abort", onOuter, { once: true })
  try {
    // The sidecar's own transport answers the vendor's catalog, check-in and
    // points (native.mjs): those leave through the desktop's Go client, with
    // its TLS fingerprint and headers rather than Bun's. A transport that
    // cannot answer — no binary for this platform, the proxy did not start —
    // answers null, and the request is this same fetch it always was. A test
    // names its own transport through testables.nativeFetch (see withFetch).
    // Endpoints that take no credential (the QR sign-in asks for its code and
    // polls it anonymously, as the vendor's web client does) must not be sent
    // a made-up one: `Bearer undefined` is not a token, and it tells the
    // vendor this request came from something other than its own client.
    const said = typeof token === "string" ? token.trim() : ""
    const init = {
      method,
      headers: {
        ...(said ? { Authorization: `Bearer ${said}` } : {}),
        "Content-Type": "application/json",
        "User-Agent": ua,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctl.signal,
      // the same cap readAnswer applies, so the native transport refuses an
      // answer that large while it arrives instead of after holding it whole
      maxBytes: MAX_ANSWER_BYTES,
    }
    const native = await nativeFetchOf()
    let res = null
    if (native) {
      try {
        res = await native(url, init)
      } catch (e) {
        // Only a transport that could not run falls back here; an answer
        // from the vendor, even a refusal, is not asked for twice.
        if (e?.name !== "NativeUnavailable") throw e
      }
    }
    // A copy, not the same object: a body already handed to the native
    // transport has been read, and a fetch handed a used stream refuses it.
    // The fetch is guarded: the proxy refuses to follow a redirect off its own
    // origin, and so does this one (guarded.mjs), which is where the answer
    // says so when the proxy is not there.
    res ??= await guardedFetch(url, { ...init }, { transport: fetchImpl })
    // A leading BOM would make JSON.parse refuse the whole body. Node's and
    // Bun's network fetch drop it from text(), but the fetch the host hands
    // in need not, so it is dropped here too: one line, one guarantee less
    // that depends on which fetch answered.
    const text = (await readAnswer(res)).text.replace(/^\uFEFF/, "")
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }
    if (!res.ok) {
      // Retry-After is the vendor saying how long the refusal lasts: a 429
      // carries one today, and passing it on (instead of a bare "HTTP 429")
      // is what lets the card say "wait a moment" rather than "something is
      // wrong". Seconds or an HTTP date, as the header allows.
      const ra = retryAfterOf(res.headers?.get?.("retry-after"))
      // The body's own retry_after is the business layer's number and wins
      // over the gateway's header; the header is stated only when the body
      // says none (see the check-in's catch, which would otherwise see the
      // header's wait already in the message and keep it).
      const stated = checkinWaitSecs(data?.data?.retry_after) || checkinWaitSecs(data?.retry_after)
      // A proxy's own refusal is plain text ("codar-proxy: host not allowed"),
      // and reading only JSON left the card with "HTTP 502": the sentence that
      // says which gate refused was in the body the whole time
      // (2026-11-29 review).
      // The proxy's own sentences are shown, and one of them quotes what it
      // could not parse: `failed to parse Location header "https://…?code=…"`
      // carried a one-time code and an address onto the card. It is our text, not
      // the vendor's, and a person cannot act on a net/url error either — so it
      // goes through the same shape scrub every other echoed sentence goes through
      // (2026-12-31 review; AGENTS.md's rule that a sink printing a sentence uses
      // scrubLine, not the raw string).
      const plain = data === null && text && text.length <= 300 ? scrubLine(cutQuoted(text.trim())) : ""
      const said = saidBy(data) || plain || `HTTP ${res.status}`
      throw new ApiError((stated || ra) ? `${said}（约 ${humanSecs(stated || ra)}后可重试）` : said, res.status, { code: errorCodeOf(data), retryAfter: ra, body: data })
    }
    if (data === null) throw new ApiError("接口返回的不是 JSON")
    // a 2xx answer's Retry-After is kept beside the body (see headerWaits)
    const wait = retryAfterOf(res.headers?.get?.("retry-after"))
    if (wait && typeof data === "object") headerWaits.set(data, wait)
    // The vendor's business code on a 200: a refusal can arrive as
    // {"code":401,"message":"Invalid token"} with HTTP 200 (measured
    // 2026-10-27 on the points endpoints, and again on the sign-in's refresh,
    // which answers {"code":401,"message":"Token has expired"} for a token
    // past its exp). Callers that read balances do their own gate; a sign-in
    // and a renewal must not read that answer as a new token, so they ask for
    // it with businessCodes and get the ApiError a 4xx would have been.
    const status = codeOf(data?.code)
    if (businessCodes && typeof data === "object" && refusedCode(status)) {
      throw new ApiError(saidBy(data) || `code ${status}`, 200, { code: String(status), body: data })
    }
    return data
  } catch (e) {
    // An abort is the caller giving up, not the vendor being slow: the two are
    // told apart so a card can say which happened. A request that was still
    // waiting on a write may have landed anyway — the wording below says so.
    if (e?.name === "AbortError") throw Object.assign(new ApiError(outer?.aborted ? "请求已取消" : "请求超时", 0), { cancelled: Boolean(outer?.aborted) })
    // The native transport's own bounds arrive as plain errors with a code:
    // the deadline is the same "the vendor did not answer" a timer would say,
    // and a stream past its ceiling is the transport's refusal, not a vendor
    // one. Left as they were, the card showed "codar-proxy: no answer in time"
    // (2026-11-29 review).
    if (e?.code === "no_answer" && e?.name !== "AbortError") throw new ApiError("请求超时", 0)
    if (e?.code === "answer_too_large") throw new ApiError(String(e?.message ?? "") || "回答超过大小上限", 0, { code: "answer_too_large" })
    throw e
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener?.("abort", onOuter)
  }
}

// LOGIN_PATH and REFRESH_PATH are the account endpoints behind a sign-in.
// They are the desktop client's own (electron main / the web app's bundle,
// both on api.kuaipaper.com): POST /v1/login {username, password} answers
// {token, username}; POST /v1/token/refresh with the token as a bearer
// answers a fresh one. The client refreshes on its own schedule; here the host
// does (see auth.refresh below), because a token that has run out cannot be
// refreshed — the vendor answers it with code 401, "Token has expired"
// (measured 2026-11-11) — so a renewal is only ever made before expires.
export const LOGIN_PATH = "/v1/login"
export const REFRESH_PATH = "/v1/token/refresh"
// CODE_PATH asks for the SMS code a phone sign-in needs. The vendor's other
// code type, "ip_verify", belongs to the second half of a sign-in its IP risk
// check stopped (POST /v1/user/verify_ip with the refusal's temp token); the
// plugin does not run that step — the person finishes it in Codar's own app —
// so neither the path nor the type is named here any more.
const CODE_PATH = "/v1/verification-code"

// login exchanges an account's name and password for its token. The password
// is sent once and never kept: what the caller returns to the host is the
// token alone. A refusal the vendor states on a 200 (code !== 200) or a 4xx
// throws the ApiError request() made; the two answers worth telling apart are
// read by the caller (see signInFailure).
export async function login(username, password, opts = {}) {
  let r
  try {
    r = await request(`${ACCOUNT}${LOGIN_PATH}`, { method: "POST", body: { username, password }, ...opts, businessCodes: true })
  } catch (e) {
    // A 201 is a refused sign-in at the business gate, but it is the IP check's
    // own answer: read it as one before letting the thrown refusal through, so
    // the person is told the check has to be finished in Codar's own app
    // instead of seeing a bare refusal.
    const risk = ipCheckOf(e?.body)
    if (risk) throw ipCheckError(risk)
    throw e
  }
  // A refusal can sit inside the wrapper, at any depth: `{"code":200,
  // "data":{"code":201,"status":"ip_verify_required","token":…}}` passes the
  // top-level business gate, and its token is a temp one good for
  // /v1/user/verify_ip alone — saved as a finished sign-in it would fail
  // every request. A refusal whose data still holds a token (an inner 401
  // beside a stale one) was read the same way, because unwrapped() walks past
  // it to the fields. Every node of the chain is read.
  //
  // The IP check is read first, and as the instruction it is: a sign-in the
  // vendor stopped for an SMS check is not a refusal with a token to throw
  // away nor a success to save. The error body hands its fields to index.mjs's
  // verifyPendingOf (which still reads `body`), and without a temp token and a
  // name there is nothing that page could finish, so the error says so instead.
  const risk = ipCheckOf(r)
  if (risk) throw ipCheckError(risk)
  // the two policy refusals are refusals wherever their words sit: a 200
  // carrying 「登录成功」 outside and the restriction sentence in detail.message
  // handed its token over (2026-12-22 re-review)
  if (restrictedWithin(r)) throw new ApiError(ACCOUNT_RESTRICTED, 200, { code: "account_restricted", body: r })
  if (gateWithin(r)) throw new ApiError(CLIENT_GATED, 200, { code: "client_not_supported", body: r })
  // and so is the body's own sentence: `{code:200,message:"登录成功",data:{msg:"登录失败",token}}`
  // handed the host a credential the vendor's own body had just denied, and the hook wrote it to
  // plugin-auth.json. The prose gate went onto the poll and the catalog last round and never onto
  // the two roads that save this credential (2026-12-31 review).
  const disowned = proseRefusalLine(r)
  if (disowned) {
    const said = refusalOf(r, 200)
    throw new ApiError(scrubLine(disowned || said.message || "登录被厂商否认，请重新登录"), 200, {
      code: said.code || "signin_refused",
      body: r,
    })
  }
  const refusedNode = refusalWithin(r)
  if (refusedNode) {
    const refused = refusalOf(refusedNode, 200)
    throw new ApiError(refused.message, 200, { code: refused.code, body: refusedNode })
  }
  const body = unwrapped(r)
  const said = typeof body?.token === "string" ? body.token.trim() : ""
  if (!said) {
    // The vendor's own sentence when it stated one: a refusal that carries no
    // code this reader counts (a sentence-only refusal) still says why, and
    // "there was no token in the answer" describes the symptom to someone who
    // needs the reason (2026-12-02 review). A stated 0 is no longer such a
    // case: it refuses at every node and is named by its code (2026-12-20
    // review).
    const why = saidBy(body).trim()
    throw new ApiError(why || "登录响应里没有令牌", 200, { code: "no_token", body: r })
  }
  const token = keptToken(said)
  if (!token) throw new ApiError("登录返回的令牌无法使用（含不可见字符或已过期）", 200, { code: "unusable_token", body: r })
  // The card reads the account name from the token's own claim. A name the
  // vendor echoes beside the token, or the one the person typed, is not that
  // claim: saving such a token only moves the failure to the next card read.
  const name = cardNameOf(token, "登录返回的令牌里没有账号名，请重新登录")
  if (name.why) throw new ApiError(name.why, 200, { code: name.code, body: r })
  return { token, username: name.name }
}


// WECHAT_QR_PATH and WECHAT_STATUS_PATH are the vendor's QR sign-in. Neither
// carries a credential: the code is the vendor's own, and the status answer is
// what hands over the token once the phone confirms (packages/web index-*.js:
// Rg → POST /v1/wechat/login/qrcode {scene, qr_url}; w5 → POST
// /v1/wechat/login/status {scene}).
export const WECHAT_QR_PATH = "/v1/wechat/login/qrcode"
export const WECHAT_STATUS_PATH = "/v1/wechat/login/status"

// SCENE_MAX bounds a code's name, and sceneOf is the one place it is read. The
// page posts the name back on every poll and its listener reads only a
// page-sized body: a vendor answer carrying a scene of tens of kilobytes made
// every poll a 413 the page retried forever, the sign-in neither ending nor
// redrawing (2026-12-22 review). A name past the bound is not a name a status
// request can ask with, so the answer is read as no code at all and the page
// falls back to the road that needs none.
export const SCENE_MAX = 256
export const sceneOf = (said) => {
  const s = typeof said === "string" ? said.trim() : ""
  return s && s.length <= SCENE_MAX ? s : ""
}

// wechatQrOf reads the code's answer ({scene, qr_url}). qrUrl is the page's
// image src, so it is held to what an image can be: an https URL on the
// vendor's own hosts (see officialHost), no userinfo, no port. The page runs in
// a browser beside the person signing in, and an unchecked src is a request
// that browser makes — a hostile answer could point it at a loopback service or
// a scheme it never means to visit. A code whose image is not one is no code.
//
// The refusal walk here is the family's own, with no day-word exemption: a
// scene answer is not the check-in, so `already_claimed` under it is a refusal
// the same way every other reader takes it — with the exemption, a gateway that
// echoed that word beside a live scene let the page draw and poll a code the
// vendor had already settled (2026-12-21 review).
export const wechatQrOf = (body) => {
  if (policyRefusal(body)) return null
  if (refusalWithin(body, { all: true })) return null
  // a scene the answer's own sentence denied is no scene: the page drew it, showed it and polled
  // a code the vendor said was never generated, while its sibling poll refused the same shape
  // (2026-12-31 review)
  if (proseRefusal(body)) return null
  const data = unwrapped(body)
  const scene = sceneOf(data?.scene)
  const said = typeof data?.qr_url === "string" ? data.qr_url.trim() : typeof data?.qrUrl === "string" ? data.qrUrl.trim() : ""
  return scene && qrImageURL(said) ? { scene, qrUrl: said } : null
}

// qrImageURL is said when it is an image this page may display: https, no
// userinfo, no port, and one of the vendor's hosts (the desktop's own
// OFFICIAL_HOSTS, less the gateway, which serves no images — the page is
// served by codar-web and the web client loads its assets from there).
//
// The vendor answered the code with WeChat's own image endpoint, measured
// 2026-11-21: `https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=…`. That
// one path is allowed there and nothing else on the host: the answer names
// where the code is displayed, not a page the local sign-in page may load.
const qrImageHosts = new Set(["codar-web.speedai.com", "api.kuaipaper.com", "test.api.kuaipaper.com"])
const WECHAT_QR = { host: "mp.weixin.qq.com", path: "/cgi-bin/showqrcode" }
export const qrImageURL = (said) => {
  let u
  try {
    u = new URL(String(said ?? ""))
  } catch {
    return false
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false
  const host = u.hostname.toLowerCase()
  return qrImageHosts.has(host) || (host === WECHAT_QR.host && u.pathname === WECHAT_QR.path)
}

// wechatStatusOf reads one status answer as the page's own five states.
// The walk is the family's own, with no day-word exemption: this
// endpoint's business is the sign-in, not the day's claim, so an
// `already_claimed` spelled anywhere in it is a refusal the way every
// other reader takes it — with the exemption, a gateway that echoed
// that word beside a live `SUCCESS` body finished the page on a token
// the vendor had already settled (2026-12-21 review). The
// vendor speaks in words the web app upper-cases (uu) and compares against
// three success words, "expired", "scanned", the phone-required ones and the
// IP-check ones; a business code 404 is its other way of saying the code
// expired. Anything else is "waiting", which is what the app shows too.
const WECHAT_DONE = new Set(["SUCCESS", "AUTHORIZED", "COMPLETED"])
// the app's own lists (index-*.js: VS/FS both want a phone, US/$S both want an
// IP check), spelled the way its upper-cased comparison reads them
const WECHAT_BIND = new Set(["REQUIRED_BIND_PHONE", "BIND_PHONE_REQUIRED", "BIND_PHONE", "REQUIRE_PHONE_BINDING"])
const WECHAT_IP = new Set(["REQUIRED_IP_VERIFY", "IP_VERIFY_REQUIRED", "IP_VERIFY", "REQUIRE_IP_VERIFY"])
export const wechatStatusOf = (body) => {
  const data = unwrapped(body)
  const said = typeof data?.status === "string" ? data.status.trim().toUpperCase() : ""
  // The vendor's sentence is shown on the page and kept by the host as the
  // failure, so a credential it quotes is cut here, at the source: whatever
  // reads this state is handed words with no token in them.
  const message = scrubShapes(saidBy(body), "")
  // a policy refusal wherever its words sit is no status: a 200 off the
  // vendor's POSIX gateway that kept 「查询成功」 outside and the gate word
  // beside a stale SUCCESS used to finish the sign-in (2026-12-22 re-review)
  const policy = policyRefusal(body)
  if (policy) return { state: "error", message: policy }
  // A 404 is the vendor's other way of saying the code is gone, and it counts
  // wherever a gateway put it — the envelope's own code, or one under a `data`
  // wrapper (where the success word and the token sit). The walk is the same
  // wrapper chain the rest of the file reads, so a 404 in the middle is not
  // missed by a reader that only looked at the deepest node.
  const expired = said === "EXPIRED" || (() => {
    for (let node = body, i = 0; i < 9 && node && typeof node === "object" && !Array.isArray(node); i++, node = node.data) {
      // the 404 may sit in `error.code` or `detail.code` as well as the
      // node's own `code`: a gateway that wraps the vendor's answer is the
      // same expiry, and reading only `code` finished a sign-in on the stale
      // SUCCESS body beside it (2026-11-26 review). deepCodes reads those
      // fields at every depth, so error.detail.code and error.error.code are
      // the same expiry (2026-12-20 review).
      for (const c of deepCodes(node)) if (c.number === 404) return true
    }
    return false
  })()
  // A refusal is no status: a gateway answering 500 (or success:false, or a
  // word code) beside a stale `data.status:"SUCCESS"` used to finish the
  // sign-in with the token inside that refusal. The 404 expiry is the
  // vendor's other way of saying "this code is gone" and is read below.
  const refused = !expired ? refusalWithin(body, { all: true }) : null
  if (refused) {
    // the refusal's own status, not the envelope's (see pointsOf)
    const rCode = Number(refusalOf(refused, 0).code)
    const isExpired = expiredWord(errorCodeOf(refused) ?? "")
    return { state: "error", message: scrubShapes(saidBy(refused), "") || (rCode === 401 || rCode === 403 || isExpired ? "登录已过期，请重新登录" : "扫码登录失败") }
  }
  if (WECHAT_BIND.has(said)) return { state: "error", message: message || "该微信还没有绑定科搭账号：请先登录科搭并绑定手机号，再回来扫码" }
  if (WECHAT_IP.has(said)) return { state: "error", message: message || "该账号当前网络需要短信安全验证：请改用「科搭OAuth登录」里的手机号登录" }
  if (said === "FAILED") return { state: "error", message: message || "扫码登录失败" }
  // A code the vendor calls expired is no sign-in, whatever a stale body
  // beside it says: `{code:404, data:{status:"SUCCESS", token:…}}` is a code
  // that ran out, and finishing the page on the token it carries saved a
  // sign-in that never happened. The 404 is read before the success word, and
  // after the states that ask the person to DO something (bind a phone, pass
  // the IP check, retry): those are the vendor's instructions about this
  // account, not a stale success, and answering them "expired" hid the fix.
  if (expired) return { state: "expired", message: "" }
  // A stated business code that is not 200 is not an answer. This endpoint's
  // own answers are 200, measured
  // 2026-12-13 on both halves of it: {"code":200,"message":"生成成功"} for the
  // scene and {"code":200,"message":"查询成功","data":{"status":"pending"}} for
  // the poll. Read as "no code", a stated 0 (or the null/false/[] that codeOf
  // folds to it) beside a stale `data.status:"SUCCESS"` finished the sign-in
  // with the token in that body (2026-12-12 review, decided by this
  // measurement rather than by guessing).
  // The same rule at every node of the wrapper chain, not only the envelope:
  // the top level refused a stated 0 while `{code:200, data:{code:0,
  // status:"SUCCESS", token}}` finished the sign-in with the token inside it
  // (2026-12-20 review). This endpoint's answers are 200 at every level it has
  // been measured at, so a 0 (or the null/false that codeOf folds to it) one
  // wrapper down is the refusal the top level already refuses.
  let statedNot200 = false
  for (let node = body, i = 0; i < 9 && node && typeof node === "object" && !Array.isArray(node); i++, node = node.data) {
    const c = codeOf(node?.code)
    if (!Number.isNaN(c) && c !== 200) statedNot200 = true
  }
  if (statedNot200) {
    return { state: "error", message: message || "扫码登录失败" }
  }
  // A done the answer's own sentence denies is not one. Every gate above reads codes and
  // flags — this endpoint's measured answers carry no refusal at any depth — but a gateway
  // that writes 「登录失败」 or 「该二维码已失效」 beside `status:SUCCESS` was allowed to finish
  // the page and save the token, which is the most expensive landing this repository knows:
  // a credential the vendor just disowned, written to `plugin-auth.json` (2026-12-31 review;
  // the 2026-12-20 note blocked the stale *code* beside a SUCCESS and left the stale sentence).
  if (proseRefusal(body)) return { state: "error", message: message || "扫码登录被厂商否认，请重新登录" }
  if (WECHAT_DONE.has(said)) {
    const token = keptToken(typeof data?.token === "string" ? data.token : "")
    if (token) {
      // The name the card reads back is the token's own claim — the same rule
      // login, verify_ip and a renewal keep. A `username` echoed beside the
      // token used to finish the page on a token the usage hook then refused
      // with "令牌里没有账号名"; the page would have to be reopened to fix it.
      const name = cardNameOf(token, "扫码登录返回的令牌里没有账号名，请改用手机号登录")
      if (name.why) return { state: "error", message: name.why }
      return { state: "done", token, username: name.name, message: "" }
    }
    // A "done" is not one unless its token is one the plugin can keep: the
    // same gate login, verify_ip and a renewal pass, so a malformed or spent
    // token is refused here rather than saved and then unreadable on the card.
    if (typeof data?.token === "string" && data.token.trim()) {
      return { state: "error", message: message || "扫码登录返回的令牌无法使用（含不可见字符或已过期）" }
    }
    // a "done" that carries no token is not one either: the page would close on
    // a sign-in that never happened
    return { state: "error", message: message || "扫码登录没有返回令牌" }
  }
  if (said === "SCANNED") return { state: "scanned", message: "" }
  // A code that is still waiting answers with the vendor's own "查询成功"
  // (measured 2026-11-11), which is a sentence about the poll, not about the
  // sign-in: the page says "请使用微信扫码" and this would replace it with a
  // word that tells the person nothing. Only a sentence the vendor wrote for
  // an unusual state is passed on.
  const waiting = /^(?:查询成功|成功|ok|success)$/i.test(message.trim()) ? "" : message
  return { state: "waiting", message: waiting }
}

// refreshToken asks the vendor for the next token in place of one that has not
// run out yet. It throws ApiError with signIn "expired" when the vendor says
// the token is no longer one it will renew, so the host marks the account
// signed out instead of asking again on a schedule.
export async function refreshToken(token, opts = {}) {
  // The account the token names, read before the call: a renewal that answers
  // with another account's token would be merged back into this account's
  // slot by the host, so the answer is checked against it before it is
  // returned (2026-11-28 review).
  const owner = usernameOf(token)
  let r
  try {
    r = await request(`${ACCOUNT}${REFRESH_PATH}`, { method: "POST", token, ...opts, businessCodes: true })
  } catch (e) {
    // 401 is the vendor's "not a token I renew" (expired, revoked, signed in
    // elsewhere) — the same answer every other endpoint gives a dead sign-in.
    // It arrives as the HTTP status or as the business code of a 200 body
    // ({"code":401,"message":"Token has expired"}); the same classifier the
    // inner-refusal path below uses reads either, so the mark depends on what
    // was refused rather than on how deeply the refusal was wrapped.
    // The classifier reads the refusal out of the body/status the same way the
    // wrapped branch below does, and its answer is what the host keeps: the
    // code actually stated (not the envelope's) and the expiry mark only when
    // the refusal says the sign-in is over.
    const refused = refusalOf(e?.body ?? null, e?.status ?? 0)
    if (refused.code) e.code = refused.code
    if (refused.signIn) e.signIn = refused.signIn
    throw e
  }
  // A refusal can sit inside the wrapper, at any depth: `{"code":200,"data":
  // {"code":401,"message":"Token has expired"}}` passes the top-level business
  // gate and then has no token, which was reported as "the answer had no
  // token" — a failure the host retries forever instead of the expired
  // sign-in it is; an inner refusal whose data still holds a token was read
  // as a renewed one. Every node of the chain is read.
  // as login: the policy sentences are refusals wherever their words sit, and
  // they are never an expiry a renewal could mark the account signed out by
  // (2026-12-22 re-review)
  if (restrictedWithin(r)) throw new ApiError(ACCOUNT_RESTRICTED, 200, { code: "account_restricted", body: r })
  if (gateWithin(r)) throw new ApiError(CLIENT_GATED, 200, { code: "client_not_supported", body: r })
  // the renewal is the same credential road, so it reads the same sentence first
  const disowned = proseRefusalLine(r)
  if (disowned) {
    const said = refusalOf(r, 200)
    const e = new ApiError(scrubLine(disowned || said.message || "续期被厂商否认，请重新登录"), 200, {
      code: said.code || "signin_refused",
      body: r,
    })
    if (said.signIn) e.signIn = said.signIn
    throw e
  }
  const refusedNode = refusalWithin(r)
  if (refusedNode) {
    const refused = refusalOf(refusedNode, 200)
    const e = new ApiError(refused.message, 200, { code: refused.code, body: refusedNode })
    if (refused.signIn) e.signIn = refused.signIn
    throw e
  }
  const body = unwrapped(r)
  const said = typeof body?.token === "string" ? body.token.trim() : ""
  const expiryWord = SAID_EXPIRED.test(saidBy(body))
  if (!said) {
    if (expiryWord && !restrictedWithin(r)) {
      const e = new ApiError("登录已过期，请重新登录", 200, { code: "token_expired", body: r })
      e.signIn = "expired"
      throw e
    }
    const why = saidBy(body).trim()
    throw new ApiError(why || "续期响应里没有令牌", 200, { code: "no_token", body: r })
  }
  const next = keptToken(said)
  if (!next) throw new ApiError("续期返回的令牌无法使用（含不可见字符或已过期）", 200, { code: "unusable_token", body: r })
  // A renewed token the card cannot read is no renewal: handing it over only
  // moves the same "令牌里没有账号名" to the next usage read, after the host
  // has already dropped the token that worked.
  const renewed = usernameOf(next)
  if (!renewed) throw new ApiError("续期返回的令牌里没有账号名，请重新登录", 200, { code: "no_username", body: r })
  if (owner && renewed !== owner) {
    throw new ApiError("续期返回的令牌不属于这个账号，请重新登录", 200, { code: "wrong_account", body: r })
  }
  return next
}

// humanSecs says a number of seconds the way a card wants it. A number no
// calendar can say (a vendor's Infinity, a NaN, a wait past year 9999) is
// said as nothing rather than as "Infinity 天" or "1.15e+303 天": the caller
// leaves it out. Neither is a value that is not a number at all (see numOf):
// Number(true) would be said as "1 秒", and the vendor said no such thing.
export function humanSecs(secs) {
  const raw = numOf(secs)
  if (!isFinite(raw) || raw > MAX_WAIT_SECS) return ""
  // A positive wait under half a second rounds to 0, and the card read
  // "0 秒后可再领" — a window the vendor opened almost now, said as no wait
  // at all. Rounded up instead: retry_after 0.4 is said as "1 秒".
  const n = raw > 0 ? Math.max(1, Math.round(raw)) : 0
  if (n < 60) return `${n} 秒`
  const m = Math.round(n / 60)
  if (m < 60) return `${m} 分钟`
  const h = Math.floor(m / 60)
  const rest = m % 60
  if (h < 24) return rest ? `${h} 小时 ${rest} 分钟` : `${h} 小时`
  const d = Math.floor(h / 24)
  const rh = h % 24
  return rh ? `${d} 天 ${rh} 小时` : `${d} 天`
}

// balanceOf is a vendor field as a balance: a number, or a string that says
// one (numOf). A made-up 0 is a balance the account does not have — routing
// would read the account as spent. A negative is not a balance either: the
// host clamps a wallet reading to 0, so passing one on would put "-5 点" on
// the card beside a routing figure of 0.
// The one question the two balance roads ask of a body's sentence, spelled once.
const saidBalanceRefusal = (r) => {
  const said = String(saidBy(r) ?? "").trim()
  return refusalSaid(said) || refusalSaid(said.replace(/[_-]+/g, " "))
}
// A balance is a decimal figure, not whatever `Number` will swallow: `0x10` is 16
// to JS and `1e3` is 1000, so a vendor field of that shape drew points the account
// never had; a full-width 「１０００」 is the same figure spelled in the other digit
// set, which the reader used to throw on while the agent road answered null
// (2026-12-31 review — one shape, two answers, both wrong).
const FULLWIDTH_DIGITS = /[\uff10-\uff19]/g
const foldDigits = (v) => v.replace(FULLWIDTH_DIGITS, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
export const balanceOf = (v) => {
  const raw = typeof v === "string" ? foldDigits(v.trim()) : v
  const n = numOf(raw)
  // Points are whole: the vendor's own client shows them as integers, and a
  // float that got here is a different field read as a balance. Drawing
  // "2348.5 点" is a number the account does not have (2026-11-29 review).
  return (
    Number.isFinite(n) && n >= 0 && exactlyWhole(n) && (typeof raw !== "string" || /^\+?\d+(?:\.0+)?$/.test(raw))
      ? n
      : null
  )
}

// pickOf reads each field by trying the vendor's own names in the order its
// client does (app.asar's Dn), and takes the first that says a balance.
export const pickOf = (body, names) => {
  for (const name of names) {
    const n = balanceOf(body?.[name])
    if (n != null) return n
  }
  return null
}

// unwrapped is the body the vendor's client reads: `data` when that is an
// object, the answer itself otherwise (app.asar's Gt). The live points body
// is flat ({code, token, agent_token, rewrite_token}); a wrapped one is what
// that client prefers if the vendor starts sending it.
export const unwrapped = (r) => {
  // One wrapper is today's shape ({code, data:{…}}); a refusal carried two
  // levels in ({code:200, data:{code:200, data:{code:500}}}) is read the
  // same way, to a stop: a body that wraps itself is a loop.
  let out = r
  for (let i = 0; i < 8 && out?.data && typeof out.data === "object" && !Array.isArray(out.data); i++) out = out.data
  return out
}

// refusalWithin is the first node of the wrapper chain (the answer, then each
// object under its `data`) that states a refusal, or null. A wrapper's code
// 200 does not make the object under it an answer: an inner 401 beside a
// token, or an inner success:false beside yesterday's balance, is the refusal
// it is, and unwrapped() walks past it to the fields. The day's own
// `already_claimed` word is the caller's to read, so it is not a refusal here
// unless the caller asks for every word to count.
export const refusalWithin = (r, { all = false, zeroOk = false } = {}) => {
  // the word code a node states about itself: errorCodeOf also reads `data`,
  // which here would make the envelope look like the refusal and hand its 200
  // back as the code
  const wordHere = (node) => {
    // The refusal word first: the day's own word beside it is the exception,
    // not a refusal — the answer's first word used to be the day's word, and
    // the refusal beside it was read as no refusal at all (2026-12-20
    // review).
    const words = []
    // The wrapper's error and detail speak before its own code, as wordList
    // and deepCodes read them (2026-12-20 review).
    for (const c of [node?.error?.code, node?.detail?.code, node?.code]) {
      const text = typeof c === "string" ? c.trim() : ""
      if (text && Number.isNaN(Number(text))) words.push(text)
    }
    // The word one wrapper deeper (error.detail.code), so a refusal in
    // words is a refusal at every depth the numbers are (2026-12-20 review).
    for (const c of deepCodes(node)) if (c.word) words.push(c.word)
    return words.find((w) => !isDayWord(w)) ?? words[0] ?? ""
  }
  // The deepest node that names the sign-in's death (an expiry or a
  // restriction) is the refusal to report: an outer `success:false` beside an
  // inner 401 is the flag a refusal carries along, and returning the outer
  // node would hand the caller a 200 code and a generic sentence exactly where
  // the expired sign-in and its fix are the answer. Any other refusal is the
  // first one met.
  // the numeric codes an error or a detail object carries, at any depth: the
  // walk the check-in's nestedRefusalCode makes, so the family reads the same
  // shape the same way ({code:200, error:{detail:{code:0}}} was a refusal to
  // the check-in and the send and nothing to the catalog and the free model,
  // 2026-12-20 review).
  const codesUnder = (v, depth, out) => {
    if (!v || typeof v !== "object" || Array.isArray(v) || depth <= 0) return out
    const c = codeOf(v.code)
    if (typeof c === "number" && !Number.isNaN(c)) out.push(c)
    codesUnder(v.error, depth - 1, out)
    codesUnder(v.detail, depth - 1, out)
    codesUnder(v.data, depth - 1, out)
    return out
  }
  // the numeric status a node states about itself, in any of the three fields
  // a refusal can arrive in: a gateway that answers `{code:200,
  // error:{code:401}}` was read as "no refusal at all" while the login POST
  // handed its token to the caller (2026-11-26 review).
  const statusHere = (node) => {
    // the refusal outranks the envelope: `{code:200, error:{code:401}}` is a
    // refusal, and answering 200 was the login POST handing its token to the
    // caller. An expiry answers first, then any client/server error, then the
    // envelope's own number (a 400 beside a 200 still says the request failed).
    // Infinity is a code too: `1e999` is legal JSON and a refusal that stated
    // it was read as one that stated no code at all (the catalog, activities,
    // free model, balances and check-in were served from answers that had just
    // refused them), so the filter keeps every number but NaN.
    //
    // A 0 anywhere — a wrapper's own field or one under error/detail — is a
    // business code that is not 200, and a refusal: the catalog and the
    // free-model read served {code:200, data:{code:0}} and {code:200,
    // error:{code:0}} while the check-in and the send refused them
    // (2026-12-20 review). A null or false that codeOf folds to 0 is the same
    // rule (lib/internal.mjs's "a stated 0 ... is not a claim").
    //
    // Only the SMS send asks for the own 0 to be kept (zeroOk): its measured
    // success word is 0 at any depth. Login, refresh, the QR status and
    // scene, the catalog, the balances and the check-in all refuse a
    // top-level 0, so an inner 0 was the one spelling that let a refusal
    // carry a stale token through (2026-12-20 review).
    //
    // The rule is the family's, so it is the whole family's cost: if the
    // vendor ever answers a success with error:{code:0} — the "no error"
    // idiom — the catalog, the balances and the sign-in would refuse it too.
    // Nothing of that shape has been seen: the vendor's public catalog answer
    // is {config_version, data, object, schema_version}, with no code, no
    // error and no detail at all (measured 2026-12-20). AGENTS.md holds the
    // check to run when a live credential can answer the question.
    const own = codeOf(node?.code)
    // Five levels, the depth deepCodes reads: an error.error.error.error.code
    // was a refusal to refusalOf and nothing to this walk, so the same answer
    // was a list to the catalog and a claim to the check-in (2026-12-20
    // review).
    const nested = [...codesUnder(node?.error, 5, []), ...codesUnder(node?.detail, 5, [])]
    const nums = [own, ...nested]
      .map((n, i) => (i === 0 && n === 0 && zeroOk ? NaN : n))
      .filter((n) => typeof n === "number" && !Number.isNaN(n))
    if (!nums.length) return NaN
    for (const want of [401, 403]) if (nums.includes(want)) return want
    const bad = nums.find((n) => n >= 400)
    // A refusal outranks the envelope's own 200: {code:200, error:{code:0}}
    // states a refusal beside its 200.
    return bad ?? nums.find((n) => n !== 200) ?? nums[0]
  }
  const endsSignIn = (node) => {
    const code = statusHere(node)
    return code === 401 || code === 403 || expiredWord(wordHere(node)) || restrictedWord(wordHere(node))
  }
  let first = null
  let deepest = null
  let node = r
  // The root and every node under a `data` wrapper unwrapped() would hand
  // back — eight wrappers. Reading one node less left a refusal at the last
  // wrapper unread, and freeModelOf claimed a campaign the answer had just
  // refused.
  for (let i = 0; i < 9 && node && typeof node === "object" && !Array.isArray(node); i++) {
    const wordCode = wordHere(node)
    if (saidNo(node.success) || refusedCode(statusHere(node)) || (wordCode && (all || !isDayWord(wordCode)))) {
      first ??= node
      if (endsSignIn(node)) deepest = node
    }
    node = node.data
  }
  return deepest ?? first
}

// nestedRefusalCode is the refusal the vendor numbered under error/detail at
// any node of the wrapper chain. The envelope's own code is the caller's to
// read — the daily check-in's 400 is the day's own statement — but a numeric
// non-200 under error or detail is a refusal wherever it sits: the send
// refused {code:200, message:"签到成功", error:{code:500}} while the check-in
// claimed the same body (2026-12-19 review). `refusedCode` is the check-in's
// own reading of a code (0 is a refusal there; the send's success word is 0
// and it reads its codes through refusalWithin).
const refusedUnder = (v, depth) => {
  if (!v || typeof v !== "object" || Array.isArray(v) || depth <= 0) return false
  if (refusedCode(codeOf(v.code))) return true
  return refusedUnder(v.error, depth - 1) || refusedUnder(v.detail, depth - 1) || refusedUnder(v.data, depth - 1)
}
export const nestedRefusalCode = (r) => {
  let node = r
  for (let i = 0; i < 9 && node && typeof node === "object" && !Array.isArray(node); i++) {
    // Five levels, matching deepCodes and the refusal walk's codesUnder.
    if (refusedUnder(node.error, 5) || refusedUnder(node.detail, 5)) return true
    node = node.data
  }
  return false
}

// cardNameOf is the account name the card will read back from a token. Every
// entrance that hands a token to the host uses it: a name echoed beside the
// token (or taken from the credential the person typed) is not the claim the
// usage hook reads, and saving such a token only turns a sign-in into a card
// that says "令牌里没有账号名，请重新登录" on the next read. The refusal
// carries its own code so callers can tell it from a malformed or spent token.
const cardNameOf = (token, message) => {
  const name = usernameOf(token)
  return name ? { name } : { why: message, code: "no_username" }
}

// refusalOf reads a vendor refusal the same way at every wrapping depth. The
// code it names is the one actually stated — the refusal field the walk found,
// not the envelope's 200 beside it — because answering "200" there said a
// refused renewal had succeeded. A restriction spoken beside a 401/403 is
// about the account, not the sign-in, so it never earns the expired mark.
const SAID_EXPIRED = /\b(?:token\s+(?:has\s+)?expired|invalid\s+token)\b|登录已过期|登录已失效/i
export const refusalOf = (node, status = 0) => {
  const word = errorCodeOf(node)
  // The numbers the node states, one level and deeper: the refusal walk
  // finds a refusal five levels down, and this reader named the code of the
  // node it was handed — so the same body was refused with no code, no
  // sentence and no expired mark (2026-12-20 review).
  // A stated 0 is a business code that is not 200 and is the code this refusal
  // states — dropping it answered a refusal with no code and no sentence
  // ({code:200, error:{code:0}}); Infinity is a legal JSON code too, and
  // dropping it answered an empty refusal for `1e999` (2026-12-20 review).
  const nums = [...[node?.code, node?.error?.code, node?.detail?.code].map((c) => codeOf(c)), ...deepCodes(node).map((c) => c.number)].filter((n) => typeof n === "number" && !Number.isNaN(n))
  const numeric = Number.isFinite(status) && status >= 400
    ? status
    : nums.find((n) => n === 401) ?? nums.find((n) => n === 403) ?? nums.find((n) => n >= 400) ?? nums.find((n) => n !== 200) ?? NaN
  const said = saidBy(node)
  // A restriction is about the account, not the sign-in: it names the refusal
  // even beside a 401 or another word, and it never earns the expired mark.
  const restrictedRefusal = restrictedWord(word) || restrictedWithin(node) || restricted({ code: word, message: said })
  const restrictedNamed = restrictedRefusal ? wordList(node).find((w) => restrictedWord(w)) : ""
  // A 401/403 outranks a day-statement word: the sign-in is dead wherever the
  // gateway put it, and the check-in's own reader says so (expiryInChain
  // reads the numbers, not the word). A day's word riding along in the
  // wrapper did not make the sign-in alive — and the balance, refresh and QR
  // readers lost the status the host marks the account signed out by when the
  // word won (2026-12-20 review).
  const dead = restrictedRefusal ? NaN : nums.find((n) => n === 401) ?? nums.find((n) => n === 403)
  const code = restrictedNamed || (dead ? String(dead) : word || (Number.isNaN(numeric) ? "" : String(numeric)))
  // A code the reader turned into Infinity (a JSON `1e999`) used to produce
  // "code Infinity" even when the answer carried the spelling as a string;
  // that spelling is kept instead. A code the JSON parser already turned
  // into the number Infinity has lost its spelling by the time a reader
  // sees it, and stays "Infinity" (2026-12-21 review).
  const statedCode = () => {
    for (const c of [node?.code, node?.error?.code, node?.detail?.code]) {
      if (typeof c === "string" && c.trim() && !Number.isFinite(Number(c))) return c.trim()
    }
    for (const c of deepCodes(node)) {
      if (c.said && !Number.isFinite(Number(c.said))) return c.said
    }
    return ""
  }
  const shown = code && code === String(numeric) && !Number.isFinite(numeric) ? statedCode() || code : code
  // A policy refusal's sentence is the card's, not the envelope's success
  // word: a body that kept 「登录成功」 outside and the gate word beside it
  // answered "登录成功" as its error (2026-12-22 re-review).
  const gatedRefusal = clientGated(word, said) || gateWithin(node)
  const message = restrictedRefusal ? ACCOUNT_RESTRICTED : gatedRefusal ? CLIENT_GATED : said || (shown ? `code ${shown}` : "")
  // The same word list every reader uses: a sixth copy lived here, so a
  // word added to expiredWord would not reach a refused renewal's signIn
  // mark and the card would show a generic failure where a re-login is the
  // fix (2026-12-19 review).
  // A client gate is not an expiry (re-login does not fix it), and neither is
  // a bare 403: the vendor refuses a renewal with 401 and its 403s are policy
  // (the client gate, a restriction), so the words tell a dead sign-in from a
  // restricted one (the pin at test/token-rules.test.mjs:134).
  const expiredRefusal = !restrictedRefusal && !gatedRefusal && (code === "401" || expiredWord(word) || SAID_EXPIRED.test(message))
  return { code, message, signIn: expiredRefusal ? "expired" : "" }
}

// WANTS_IP_CHECK is the vendor's word for a sign-in it stopped for an SMS
// check. It is a status word (looked at in any case) as well as the 201 code,
// because one wrapping states it only as `status`.
const WANTS_IP_CHECK = (node) => codeOf(node?.code) === 201 || /^\s*ip_verify_required\s*$/i.test(String(node?.status ?? ""))

// ipCheckOf reads that answer at any wrapper depth. The fields are taken from
// the same response chain as the intent — the node that says the check and the
// nodes under it first, then the wrappers above — so a name from somewhere
// else on the answer is not read as this answer's account. Nothing spends the
// temp token any more: the check is finished in Codar's own app, and the
// message says so.
const ipCheckOf = (r) => {
  const chain = []
  for (let node = r; node && typeof node === "object" && !Array.isArray(node) && chain.length < 9; node = node.data) chain.push(node)
  const at = chain.findIndex(WANTS_IP_CHECK)
  if (at < 0) return null
  const ordered = [...chain.slice(at), ...chain.slice(0, at)]
  const field = (...names) => {
    for (const node of ordered) {
      for (const name of names) {
        const v = typeof node?.[name] === "string" ? node[name].trim() : ""
        if (v) return v
      }
    }
    return ""
  }
  const node = chain[at]
  return {
    code: codeOf(node.code) === 201 ? "201" : "",
    status: typeof node.status === "string" && node.status.trim() ? node.status.trim() : "ip_verify_required",
    token: field("token", "tempToken"),
    username: field("username"),
    phone: field("phone"),
    message: saidBy(node),
  }
}

// ipCheckError turns that read into the error index.mjs consumes. Its body
// carries the code, status and message; the temp token, name and phone are
// read above but deliberately not passed on, because nothing spends them and
// the page the person is sent to is Codar's own app.
const ipCheckError = (risk) => {
  // The temp token stays out of the error body: nothing spends it any more
  // (the check is finished in Codar's own app), so keeping it here would only
  // be a credential in memory waiting for the next caller to serialise the
  // error (2026-11-28 review). The status word is what the card reads.
  const said = risk.message || "该账号当前需要短信安全验证"
  return new ApiError(said, 200, { code: risk.code || "201", body: { code: risk.code || "201", status: risk.status, ...(risk.message ? { message: risk.message } : {}) } })
}

// GENERAL_POINTS_NAMES / AGENT_POINTS_NAMES are the names the vendor's own
// client reads each balance by (app.asar's am → Dn(n, […])); the live body
// says `token` and `agent_token`, and the rest are the spellings it hedges on.
const GENERAL_POINTS_NAMES = ["token", "remaining_points", "points", "balance"]
const AGENT_POINTS_NAMES = ["agent_token", "agentToken", "agent_points", "agentPoints"]

// pointsOf reads the account's two balances. `token` is the general points,
// `agent_token` the agent ones; both are integers the server keeps. A refusal
// comes back as HTTP 200 with a body code (measured 2026-10-27: {"code":401,
// "message":"Invalid token"}); left as "two fields we cannot read", the card
// came out blank with no error and no expired mark.
export const pointsOf = async (token, username, opts) => {
  const r = await request(`${ACCOUNT}${POINTS_PATH}`, { method: "POST", body: { username, token: 0 }, token, ...opts })
  // Any node of the wrapper chain can state a refusal — an inner 401 beside a
  // stale token included — and unwrapped() walks past it to the fields.
  const refusedNode = refusalWithin(r)
  if (refusedNode) {
    // The status is the refusal's own, not the envelope's `code`: refusalWithin
    // hands back the node the refusal sits in, which for `{code:200,
    // error:{code:401}}` is the envelope — so reading `refusedNode.code` gave
    // 200 for a dead sign-in, the caller's signedOut() never saw a 401, and
    // magpie was never told the account had expired. refusalOf walks
    // code/error.code/detail.code, which is what the login, check-in and
    // refresh readers already do (2026-12-02 review).
    const refused = refusalOf(refusedNode, 0)
    const rCode = Number.isFinite(Number(refused.code)) && refused.code !== "" ? Number(refused.code) : NaN
    const rWord = errorCodeOf(refusedNode)
    const said = saidBy(refusedNode).trim()
    // A restriction or a client gate elsewhere in the chain speaks before
    // this node's expiry: the envelope can hold the account's word while the
    // refusal walk takes a deeper 401, and reading that 401 as an expiry sent
    // the user to re-login a restriction would not fix — the order the
    // check-in path keeps (restrictedWithin, then gateWithin) and the one this
    // file's own note says both balance readers hold.
    if (restrictedWithin(r)) throw new ApiError("账号 API 访问受限（account_restricted），请联系科搭支持", Number.isFinite(rCode) ? rCode : 0, { code: "account_restricted" })
    if (gateWithin(r)) throw new ApiError(CLIENT_GATED, Number.isFinite(rCode) ? rCode : 0, { code: "client_not_supported" })
    if (restrictedWord(rWord)) throw new ApiError("账号 API 访问受限（account_restricted），请联系科搭支持", Number.isFinite(rCode) ? rCode : 0, { code: "account_restricted" })
    if (clientGated(rWord, said)) throw new ApiError(CLIENT_GATED, Number.isFinite(rCode) ? rCode : 0, { code: "client_not_supported" })
    const isExpired = expiredWord(rWord ?? "")
    const why = rCode === 401 || rCode === 403 || isExpired
      ? restricted({ message: said }) ? "账号 API 访问受限（account_restricted），请联系科搭支持" : "登录已过期，请重新登录"
      : said || (Number.isFinite(rCode) ? `点数查询失败（code ${rCode}）` : "点数查询失败")
    // a word that names the sign-in's death carries the same status its
    // numeric spelling would: the usage hook marks the account signed out by it
    throw new ApiError(why, Number.isFinite(rCode) ? rCode : isExpired ? 401 : 0, { code: rWord })
  }
  // The restriction is read here, before the gate and as the refusal branch
  // above ranks it: it is a refusal wherever its words sit, not only where a
  // code says the answer was refused. A 200 whose `message` says 「签到成功」
  // and whose `detail.message` says 「API access is restricted」 was read by
  // the check-in and the send as the account's restriction and by this reader
  // as a wallet — the same body answered two ways (2026-12-22 review). A body
  // that names both policies is the restriction's, as it is to the check-in
  // and the send.
  if (restrictedWithin(r)) throw new ApiError("账号 API 访问受限（account_restricted），请联系科搭支持", 0, { code: "account_restricted" })
  // The gate anywhere in the chain, read after the refusal node so an
  // account_restricted word keeps its words: a success word outside with the
  // refusal under `data` was read as a balance.
  if (gateWithin(r)) throw new ApiError(CLIENT_GATED, 0, { code: "client_not_supported" })
  // …and the family's own condition words do the same: a 200 whose sentence says
  // the quota ran out was read by this road as a wallet of 0 while the check-in
  // called the same body a refusal — 「0 点」 on a funded account, which is the
  // reading the note above this block was written against (2026-12-31 review).
  // The status road's silence about the prose is the card's day row's rule; here
  // the number *is* the claim, and a refusal sentence beside it says the vendor
  // answered nothing.
  // A code shoved into a sentence (`msg:"quota_exceeded"`) is the same shape: the
  // family reads these words with a letter boundary, and an underscore is a word
  // character, so the road tries the sentence with its joins opened — here only,
  // where the alternative is printing a number the vendor did not give. The day
  // readers keep the boundary (2026-12-31 review).
  if (saidBalanceRefusal(r)) throw new ApiError(`点数查询失败：${cleanText(saidBy(r).trim())}`, 0, { code: "points_refused" })
  // the vendor's own client (app.asar's ft) refuses any answer whose code is
  // a number other than 200 — Number(e.code) as it reads it — and only then
  // reads the balances. Only `>= 400` was refused here, so a refusal spelled
  // with a smaller code ({code: 1, token: 0}) read as a balance of 0 and the
  // card said the account was spent.
  //
  // codeOf, not Number: Number({toString:1}) calls the object's toString and
  // Number({valueOf:…}) calls valueOf, so a vendor answering {"code":{…}}
  // threw out of the hook — no card, no message, just a failed read. codeOf
  // reads what the client's Number() reads without calling into an object,
  // and answers NaN for an object, which the isFinite guard below treats as
  // "no code", as the vendor's own client does when the field is missing.
  const code = codeOf(r?.code)
  // The business code is read before the numeric one: a body whose code is the
  // word account_restricted answers 200 as readily as 403, and a 200 with no
  // numeric code used to fall through to "no balance in the answer" — the
  // card then said the points read failed (or worse, drew the agent figure
  // and said nothing at all) instead of naming the restriction.
  if (restrictedWord(errorCodeOf(r))) throw new ApiError("账号 API 访问受限（account_restricted），请联系科搭支持", Number.isFinite(code) ? code : 0, { code: "account_restricted" })
  // Any other business code in words is a refusal too ({"code":"invalid_token"}):
  // read as "no code", the body's token:0 and agent_token:0 became a balance
  // of zero the account does not have. An invalid token is the sign-in's.
  const word = errorCodeOf(r)
  if (word) {
    const isExpired = expiredWord(word)
    if (clientGated(word)) throw new ApiError(CLIENT_GATED, Number.isFinite(code) ? code : 0, { code: "client_not_supported" })
    throw new ApiError(isExpired ? "登录已过期，请重新登录" : saidBy(r).trim() || "点数查询失败", isExpired ? 401 : 0, { code: word })
  }
  if (refusedCode(code)) {
    // A refusal's words are read the way the vendor's client reads them
    // (app.asar's vo): the first of message/msg/error/detail, and the same
    // four under data, that has text — reading message alone drops words the
    // vendor put in msg or data, and the card then reports a bare code.
    const said = saidBy(r).trim()
    // A restriction can be spelled in the words beside a 401/403 rather than
    // in a code: telling the user to sign in again is then the wrong fix
    // (restricted() exists for that), and `signIn: "expired"` marks the
    // account expired in magpie.
    const why = code === 401 || code === 403
      ? restricted({ message: said }) ? "账号 API 访问受限（account_restricted），请联系科搭支持" : "登录已过期，请重新登录"
      : said || `点数查询失败（code ${code}）`
    throw new ApiError(why, code, { code: errorCodeOf(r) })
  }
  // `success: false` is the vendor's explicit refusal, whatever the code says:
  // a 200 beside it is "the HTTP layer says yes, the business layer says no",
  // and reading its fields as a balance is how a refusal became "0 点".
  // The wrapper carries the same refusals one level in (`{data:{code:401,…}}`,
  // `{data:{success:false,…}}`), and the gates above ran on the envelope only;
  // without these, a wrapped refusal was read as a balance of 0.
  const wrapped = unwrapped(r)
  if (wrapped !== r) {
    const wCode = codeOf(wrapped.code)
    if (restrictedWord(errorCodeOf(wrapped))) throw new ApiError("账号 API 访问受限（account_restricted），请联系科搭支持", Number.isFinite(wCode) ? wCode : 0, { code: "account_restricted" })
    if (clientGated(errorCodeOf(wrapped), saidBy(wrapped))) throw new ApiError(CLIENT_GATED, Number.isFinite(wCode) ? wCode : 0, { code: "client_not_supported" })
    if (refusedCode(wCode)) {
      const said = saidBy(wrapped).trim()
      const why = wCode === 401 || wCode === 403
        ? restricted({ message: said }) ? "账号 API 访问受限（account_restricted），请联系科搭支持" : "登录已过期，请重新登录"
        : said || `点数查询失败（code ${wCode}）`
      throw new ApiError(why, wCode, { code: errorCodeOf(wrapped) })
    }
    if (saidNo(wrapped.success)) throw new ApiError(saidBy(wrapped).trim() || "点数查询失败", 0, { code: errorCodeOf(wrapped) })
  }
  if (saidNo(r?.success)) throw new ApiError(saidBy(r).trim() || "点数查询失败", 0, { code: errorCodeOf(r) })
  const body = unwrapped(r)
  const general = pickOf(body, GENERAL_POINTS_NAMES)
  const agent = pickOf(body, AGENT_POINTS_NAMES)
  // a 200 whose body names no balance at all is a read we cannot use: said
  // as an error, the card says why, instead of drawing nothing
  if (general == null && agent == null) throw new ApiError("点数查询没有返回余额", 0)
  return { general, agent }
}

// AGENT_BALANCE_NAMES is the vendor's own list for the second endpoint
// (app.asar's cm → Dn(n, […])) plus the name today's answer actually uses:
// measured 2026-11-02 it answers {data:{"username":…,"agent_balance":N}}, and
// neither that client's list nor ours named `agent_balance` — so neither of
// us could read it. `balance`/`points` keep their place at the front, as that
// client has them.
const AGENT_BALANCE_NAMES = ["balance", "points", "agent_balance", "agent_token", "agentToken", "agent_points", "agentPoints", "remaining_points"]

// agentPointsOf reads the account's agent points from the vendor's second
// balance endpoint. Its own client keeps this read beside the one above and
// falls back across the two (app.asar's S0: allSettled over /v1/gettoken,
// /v1/agent/balance and /api/user/self), so a dead /v1/gettoken still leaves
// the agent figure readable.
//
// It does not read /api/user/self, the third path: that one answers a
// different pot (measured the same day: its quota is 0 while the points are
// 2348). Reported as this account's wallet it would put "0 点" on the card
// and route a funded account as spent — the one thing every read here
// refuses to do.
export const agentPointsOf = async (token, username, opts) => {
  const r = await request(`${ACCOUNT}${AGENT_POINTS_PATH}`, { method: "POST", body: { username }, token, ...opts })
  // Any node of the wrapper chain can state a refusal, as in pointsOf.
  const refusedNode = refusalWithin(r)
  if (refusedNode) {
    // the refusal's own status, not the envelope's (see pointsOf)
    const refused = refusalOf(refusedNode, 0)
    const rCode = Number.isFinite(Number(refused.code)) && refused.code !== "" ? Number(refused.code) : NaN
    const rWord = errorCodeOf(refusedNode)
    const said = saidBy(refusedNode).trim()
    // the chain's restriction and client gate speak before this node's
    // expiry, as in pointsOf and on the check-in path
    if (restrictedWithin(r)) throw new ApiError("账号 API 访问受限（account_restricted），请联系科搭支持", Number.isFinite(rCode) ? rCode : 0, { code: "account_restricted" })
    if (gateWithin(r)) throw new ApiError(CLIENT_GATED, Number.isFinite(rCode) ? rCode : 0, { code: "client_not_supported" })
    if (restrictedWord(rWord)) throw new ApiError("账号 API 访问受限（account_restricted），请联系科搭支持", Number.isFinite(rCode) ? rCode : 0, { code: "account_restricted" })
    if (clientGated(rWord, said)) throw new ApiError(CLIENT_GATED, Number.isFinite(rCode) ? rCode : 0, { code: "client_not_supported" })
    const isExpired = expiredWord(rWord ?? "")
    const why = rCode === 401 || rCode === 403 || isExpired
      ? restricted({ message: said }) ? "账号 API 访问受限（account_restricted），请联系科搭支持" : "登录已过期，请重新登录"
      : said || (Number.isFinite(rCode) ? `点数查询失败（code ${rCode}）` : "点数查询失败")
    // a word that names the sign-in's death carries the same status its
    // numeric spelling would: the usage hook marks the account signed out by it
    throw new ApiError(why, Number.isFinite(rCode) ? rCode : isExpired ? 401 : 0, { code: rWord })
  }
  // the restriction's words first, for the reason pointsOf states (2026-12-22 review)
  if (restrictedWithin(r)) throw new ApiError("账号 API 访问受限（account_restricted），请联系科搭支持", 0, { code: "account_restricted" })
  if (gateWithin(r)) throw new ApiError(CLIENT_GATED, 0, { code: "client_not_supported" })
  // the second balance road reads the prose the same way as the first, or one
  // card line refuses and the other counts (2026-12-31 review)
  if (saidBalanceRefusal(r)) throw new ApiError(`Agent 点数查询失败：${cleanText(saidBy(r).trim())}`, 0, { code: "points_refused" })
  const code = codeOf(r?.code) // an object code must not throw (see pointsOf)
  // the word code first, as in pointsOf: an answer may carry it beside a 200
  if (restrictedWord(errorCodeOf(r))) throw new ApiError("账号 API 访问受限（account_restricted），请联系科搭支持", Number.isFinite(code) ? code : 0, { code: "account_restricted" })
  if (clientGated(errorCodeOf(r), saidBy(r))) throw new ApiError(CLIENT_GATED, Number.isFinite(code) ? code : 0, { code: "client_not_supported" })
  // Any other business code in words is a refusal here as it is in pointsOf
  // (`already_claimed` included): the day's own word says nothing about a
  // wallet, and reading it as "no code" drew the agent figure from an answer
  // the vendor had refused — the one shape the two balance readers still
  // answered differently (2026-12-22 review).
  const word = errorCodeOf(r)
  if (word) {
    const isExpired = expiredWord(word)
    // the gate was asked one line above, on this same word: a second question
    // here could only answer the same way (2026-12-22 review)
    throw new ApiError(isExpired ? "登录已过期，请重新登录" : saidBy(r).trim() || "点数查询失败", isExpired ? 401 : 0, { code: word })
  }
  if (refusedCode(code)) {
    const said = saidBy(r).trim()
    // A restriction can be spelled in the words beside a 401/403 rather than
    // in a code: telling the user to sign in again is then the wrong fix
    // (restricted() exists for that), and `signIn: "expired"` marks the
    // account expired in magpie.
    const why = code === 401 || code === 403
      ? restricted({ message: said }) ? "账号 API 访问受限（account_restricted），请联系科搭支持" : "登录已过期，请重新登录"
      : said || `点数查询失败（code ${code}）`
    throw new ApiError(why, code, { code: errorCodeOf(r) })
  }
  // the explicit refusal flag, as in pointsOf
  if (saidNo(r?.success)) throw new ApiError(saidBy(r).trim() || "点数查询失败", 0, { code: errorCodeOf(r) })
  // the wrapped shape's refusals, as in pointsOf: read without them,
  // `{data:{code:401,agent_balance:0}}` answered a refused read as 0.
  const wrapped = unwrapped(r)
  if (wrapped !== r) {
    const wCode = codeOf(wrapped.code)
    if (restrictedWord(errorCodeOf(wrapped))) throw new ApiError("账号 API 访问受限（account_restricted），请联系科搭支持", Number.isFinite(wCode) ? wCode : 0, { code: "account_restricted" })
    if (clientGated(errorCodeOf(wrapped), saidBy(wrapped))) throw new ApiError(CLIENT_GATED, Number.isFinite(wCode) ? wCode : 0, { code: "client_not_supported" })
    if (refusedCode(wCode)) {
      const said = saidBy(wrapped).trim()
      const why = wCode === 401 || wCode === 403
        ? restricted({ message: said }) ? "账号 API 访问受限（account_restricted），请联系科搭支持" : "登录已过期，请重新登录"
        : said || `点数查询失败（code ${wCode}）`
      throw new ApiError(why, wCode, { code: errorCodeOf(wrapped) })
    }
    if (saidNo(wrapped.success)) throw new ApiError(saidBy(wrapped).trim() || "点数查询失败", 0, { code: errorCodeOf(wrapped) })
  }
  return pickOf(wrapped, AGENT_BALANCE_NAMES)
}

// tokensOf is a vendor's token count — a context window, a reply ceiling —
// as a non-negative whole number. A negative or an infinite one is not a
// size anyone can plan with, and it would reach magpie's list as written, so
// it becomes "not stated" (0). Neither is a value that is not a number at
// all (see numOf).
function tokensOf(v) {
  const n = numOf(v)
  // an upper bound as well as a lower one: 1e15 is a valid JSON number but no
  // context window, and written into magpie's list it would plan for a context
  // the vendor does not have. MAX_TOKENS is far above the largest window the
  // vendor lists today (2M), so a real one is never cut.
  return Number.isFinite(n) && n > 0 && n <= MAX_TOKENS ? Math.floor(n) : 0
}

// baseURL is an address as it is written down: the surrounding whitespace
// and the trailing slashes off, the vendor's gateway when nothing is said.
// magpie joins a request path onto the base as written, so a base kept as
// ".../v1//" would ask ".../v1//chat/completions" — and one with a newline
// in it is a URL no client can send. One rule for both places an address is
// written: the config entry (which magpie reads as cfg.api), and the base a
// live refresh writes on each model.
export const baseURL = (v) => {
  const said = typeof v === "string" ? v.trim().replace(/\/+$/, "") : ""
  if (!said) return `${API}/v1`
  // an address magpie will join a path onto must be an absolute http(s) URL:
  // `//host/v1` joins onto no scheme, `file://` sends a chat request at a
  // file, and a hand-edited config that mistyped a scheme would otherwise carry
  // the account's key to something that is not an HTTP origin at all. A value
  // that is not one falls back to the vendor's gateway rather than being used.
  //
  // What this does *not* do is screen hosts, and the sentence used to claim more
  // than that (2026-12-31 review, from the lane that fed it
  // `http://169.254.169.254/latest/meta-data` and `http://127.0.0.1:9/v1` and was
  // answered both times with the address it was given). The rule is deliberate:
  // `provider.api` exists so a person can point this provider at a relay of their
  // own, a row at `plugin.test.mjs` pins a loopback base as "the user's own
  // choice", and the bearer is handed to exactly the host that person wrote down.
  // A denylist of private ranges would break the relay case to protect against a
  // threat the same file cannot: magpie runs every plugin's `config` hook over one
  // shared object, and any plugin there can read this one's credential directly.
  try {
    const u = new URL(said)
    // A host is what makes it an address to send a key to. WHATWG reads
    // "https:///v1" as host "v1" with no path — but nobody writes an empty
    // authority on purpose; they meant the path, and the address would send
    // the account's key to a host named after the first path segment. An
    // authority written empty is not used.
    const authority = said.replace(/^[a-z][a-z0-9+.-]*:/i, "").replace(/^\/\//, "")
    if ((u.protocol === "https:" || u.protocol === "http:") && u.hostname && authority && !authority.startsWith("/")) return underV1(said)
  } catch {}
  return `${API}/v1`
}

// underV1 is the address a request's "/v1" is joined under, and it follows
// one rule for the vendor's gateway and a user's own address alike: an
// address whose path already ends in "/v1" is left as it is, and any other
// has "/v1" appended to its path. The vendor writes its gateway without
// "/v1" and means the API under it (the loader's comment says why an OpenAI
// and an Anthropic client alike need it there); a user who re-points the
// provider at a proxy writes the proxy's address the same way, and the base
// magpie joins onto is the same base.
//
// The query and the fragment are dropped, not moved: magpie (plugins.go's
// pluginFetch) and both clients join the endpoint by string concatenation,
// so a base ending "?route=chat" would put "/chat/completions" inside the
// query value, and one ending "#frag" inside the fragment. A base with
// either is not a base a request path can be joined onto — the query the
// user wrote would be sent with every request rather than as one path's
// parameters — so the address is read by its scheme, host and path.
const underV1 = (said) => {
  const u = new URL(said)
  const path = u.pathname.replace(/\/+$/, "")
  // The authority as written, credentials included: a user's own proxy may
  // sit behind a name and password, and the URL parser keeps them apart from
  // the origin, which never carries them.
  const authority = u.host ? `${u.username ? `${u.username}${u.password ? `:${u.password}` : ""}@` : ""}${u.host}` : ""
  return `${u.protocol}//${authority}${/\/v1$/.test(path) ? path : `${path}/v1`}`
}

// apiBase is where this provider's requests go: the address the host already
// resolved for it — the user's own setting when they made one, else the
// vendor's gateway. host.js builds a config model's api.url as
// `m.provider?.api ?? cfg.api ?? …`, so a provider handed to the models hook
// already carries the user's choice on its own api and on each model's; the
// hook has to keep it, because magpie picks the base as
// `firstOf(o.BaseURL, m.URL, pp.API, …)` — a model-level URL wins over the
// provider's, so a hard-coded gateway on every model sends a user's own
// proxy nowhere the moment a live refresh succeeds.
// GATEWAY is the address this plugin writes onto a model row when the person
// named no provider of their own: modelOf's base, in every spelling it can
// give it — bare for a chat model or with "/v1" on the front of an Anthropic
// one, over http or https (baseURL allows either), with or without a trailing
// dot on the host. Compared as URLs, not as two literal strings: a row spelled
// http://api.claw.speedai.com or https://api.claw.speedai.com./v1 is the same
// gateway to a resolver, and reading it as the person's own address pinned the
// plugin's row to an old gateway after the provider was re-pointed
// (2026-12-22 re-review).
const GATEWAY_HOST = (() => {
  try {
    return new URL(API).hostname.replace(/\.$/, "").toLowerCase()
  } catch {
    return ""
  }
})()
const isGatewayURL = (said) => {
  if (typeof said !== "string" || !said.trim()) return false
  let u
  try {
    u = new URL(said.trim())
  } catch {
    return false
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false
  if (u.username || u.password || u.port || u.search || u.hash) return false
  const host = u.hostname.replace(/\.$/, "").toLowerCase()
  const path = u.pathname.replace(/\/+$/, "")
  return host === GATEWAY_HOST && (path === "" || path === "/v1")
}
// addressIsOurs says a row's address is the gateway this plugin writes. Anything
// else is the person's own proxy and keeps its place above the provider's
// address, which is what the rule is for. One limit: a person who writes
// exactly the gateway's own address on a model row cannot be told from the
// plugin that wrote it, and that row follows the provider — a model row has no
// provenance bit to tell the two apart (recorded 2026-12-22 re-review).
export const addressIsOurs = (entry) => {
  const url = entry && typeof entry === "object" && !Array.isArray(entry) ? entry.api?.url : undefined
  return isGatewayURL(url)
}
export const apiBase = (provider, id) => {
  const perModel = id ? provider?.models?.[id]?.api?.url : ""
  const named = typeof perModel === "string" && perModel.trim() ? perModel : ""
  // A model-level address the plugin wrote is not the person's override: the
  // row carries it because the config hook put it there, and reading it first
  // sent the vendor's traffic to the gateway past the proxy the person set on
  // the provider — the models hook's rows and the config file's both kept it
  // there for as long as the table round-tripped (2026-12-22 review).
  const ours = named !== "" && addressIsOurs(provider?.models?.[id])
  const said = !ours && named ? named : provider?.api ?? named
  return baseURL(said)
}

// KINDS are the modalities magpie knows, in the order a card lists them.
const KINDS = ["text", "image", "audio", "video", "pdf"]

// modalitiesOf is a vendor modality list as the record keeps it: the kinds we
// know, strings only, in the vendor's order, and "text alone" when it names
// none (the same reading kindsOf gives, kept here so the catalog a record is
// written from holds nothing else). A list is otherwise the one place a
// vendor's arbitrary value — an object, a credential — could ride into the
// committed catalog.mjs and into the model list the host persists.
const modalitiesOf = (v) => {
  const known = Array.isArray(v) ? v.filter((k) => typeof k === "string" && KINDS.includes(k)) : []
  return known.length ? known : ["text"]
}

// kindsOf is a vendor modality list as the kinds we know. An answer that
// names none of them — an empty list, or names this host does not know
// (a rename, a case change) — is read as "text alone", not as "takes
// nothing": every model here is a chat model, and a model that takes no
// text at all would be asserted onto magpie's catalog (host.js's imageSaid
// turns a stated `image: false` into a fact), taking every input away over
// a name we merely failed to translate. A missing field reads the same way,
// so "not said" has one meaning everywhere.
export const kindsOf = (v) => {
  const known = Array.isArray(v) ? KINDS.filter((k) => v.includes(k)) : []
  return known.length ? known : ["text"]
}

// protocolOf is a vendor record's protocol as its own catalogue names it. The
// vendor's schema has three (its sidecar's protocol.type enum:
// openai_chat_completions | openai_responses | anthropic_messages, the last
// two posted to /v1/responses and /v1/messages). A record keeps the vendor's
// own word: flattened to the chat one, the fallback list would say a protocol
// we cannot serve is one we can, and a regeneration would write that lie into
// catalog.mjs.
const PROTOCOLS = new Set(["openai_chat_completions", "openai_responses", "anthropic_messages"])
export const protocolOf = (m) => {
  // a record states the protocol as an object ({type}) or, in some answers,
  // as the bare string; both are read, and a protocol the vendor names but
  // this host does not know still reads "" either way.
  const p = m?.protocol
  const said = typeof p === "string" ? p : p?.type
  // a protocol the vendor *named* with a value that is not a string — a
  // number, an object — is a shape we cannot read, not "no protocol stated":
  // reading it as chat is the one answer this function must not give.
  if (typeof said !== "string" && p != null && (typeof p !== "object" || Object.hasOwn(p, "type"))) return ""
  // a record that states no protocol is a chat one (every record before the
  // vendor named protocols was); one that states a protocol this host cannot
  // serve is "" — not chat. Flattening it to chat is what the catalog's own
  // comment warns about: the fallback would say a wire we cannot send is the
  // one we use, and a regeneration would write that lie into catalog.mjs.
  if (typeof said === "string" && said) return PROTOCOLS.has(said) ? said : ""
  return "openai_chat_completions"
}

// modelOf is one catalog record as magpie's provider list has it. `base` is
// the provider's address (apiBase), the vendor's gateway when nothing else
// says otherwise.
//
// An Anthropic model states base + "/v1" as its own URL; a chat model states
// the base itself. magpie sends a request at `base + rest`, where base is the
// loader's address, else the model's own URL, else the provider's, after
// taking the SDK's own "/v1" off `rest` for an Anthropic request (the loader's
// comment at index.mjs's config hook says what it measured). The address the
// loader answers already ends in "/v1" (baseURL's rule), so both protocols
// arrive at ".../v1/...": a chat request carries its own "/v1"
// (base + "/chat/completions"), and an Anthropic one's "/messages" joins onto
// the same base.
export function modelOf(m, base = `${API}/v1`) {
  const anthropic = m?.protocol === "anthropic_messages"
  // The provider's bare address, whichever form the caller passes: the
  // config hook writes .../v1 there, the models hook resolves it from the
  // provider, and the loader answers that same address (see the config hook).
  // modelOf's own URL is built from it with "/v1" put back by hand, so it is
  // taken off here; the loader's baseURL is not (the host joins under it).
  const bare = String(base ?? "").trim().replace(/\/+$/, "").replace(/\/v1$/, "")
  const url = anthropic ? `${bare}/v1` : bare || `${API}/v1`
  const npm = anthropic ? CLAUDE : OPENAI
  const reasons = Boolean(m?.reasoning)
  const input = kindsOf(m?.input)
  const output = kindsOf(m?.output)
  const takes = (list) => Object.fromEntries(KINDS.map((k) => [k, list.includes(k)]))
  return {
    id: m.id,
    name: m.name || m.id,
    // host.js resolves a config model's SDK as m.provider?.npm ?? cfg.npm ??
    // … (the `m.provider?.npm ?? cfg.npm ?? was?.api.npm` line): api.npm is
    // not read on that path. Without provider.npm the fallback list gave
    // every model the provider-level openai-compatible, so Claude models
    // lost the anthropic protocol whenever the vendor's catalog could not
    // be fetched.
    provider: { npm },
    api: { id: m.id, url, npm },
    limit: { context: tokensOf(m.context), output: tokensOf(m.maxOutput) },
    // the credits a request costs, as the vendor lists them (catalog.mjs's
    // rate): magpie shows it by the model; 0 is "not listed". Only the
    // models hook reads this — the config hook's model path does not — so the
    // hook returns every model here, the embedded catalog's included.
    rate: Number.isFinite(numOf(m.rate)) && numOf(m.rate) > 0 ? numOf(m.rate) : 0,
    // The vendor prices in CNY per million tokens; magpie's cost column is
    // US dollars, and inventing an exchange rate here would put a wrong
    // number on the Usage page. Left at 0, which magpie shows as unpriced
    // where no catalog knows the model's maker price.
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    // The model's abilities are read from two places, and only together do
    // they cover both paths a model takes into magpie: the config hook's
    // list is merged from these top-level fields (`m.reasoning`,
    // `m.attachment`, `m.tool_call`, `m.modalities`), while the list the
    // models hook returns is read through `capabilities` (`m.capabilities?
    // .reasoning`, `kinds(m.capabilities?.input)`). The config path alone
    // had neither reasoning nor image.
    reasoning: reasons,
    tool_call: true,
    attachment: input.includes("image"),
    modalities: { input, output },
    capabilities: { temperature: true, toolcall: true, reasoning: reasons, input: takes(input), output: takes(output) },
    headers: {},
  }
}

// A repeated id keeps the *later* record — the answer `Object.fromEntries` gives, the answer
// `recordsOf` gives, and the answer the table row documents. A round of mine tried to make this
// reader keep the first record instead, which only made the two readers answer the same list two
// ways; that is the defect this file names, so the two agree here and the row says so
// (2026-12-31 review, corrected the same day the split was introduced).
export const modelsOf = (list, base) => {
  // A repeated id keeps the *later* record, because that is what a keyed run of
  // the same list does (`Object.fromEntries` and the provider's own map both let
  // the last write win) and `recordsOf` says so in its own row. This reader used
  // to keep the last as well; a round of mine put a first-wins `seen` set here,
  // which is the defect this file keeps naming — two readers, one question, two
  // answers (2026-12-31 review, corrected the same day it was introduced).
  const out = []
  // One filter for both roads that read a model list. `catalogOf` has dropped a
  // record that is not a plain object since 2026-12-24, and this reader — the one
  // fed by `lib/catalog.mjs`, a *file* that travels in a tarball, survives a
  // partial install, is rewritten by a regeneration and whose own gate tells a
  // person to edit it by hand once confirmed — assumed instead. A lane deleted a
  // record and left its comma, which is valid ESM and invalid JSON, and the
  // elision arrived as `undefined`: the `config` hook threw a TypeError out of
  // itself and magpie's startup lost this provider with no sentence to show
  // (2026-12-31 review). A bare string is the other half of the same shape: it has
  // no id, and the row keyed `undefined` would be served to the host.
  for (const m of list) {
    if (!m || typeof m !== "object" || Array.isArray(m) || typeof m.id !== "string" || !m.id) continue
    out.push([m.id, modelOf(m, typeof base === "function" ? base(m.id) : base)])
  }
  return Object.fromEntries(out)
}

// mergeModel is the user's own model entry folded onto the catalog's, field by
// field at every depth: what the user set wins, and the fields they did not
// touch stay. A plain spread kept the catalog's fields only at the top level —
// a user who set just `provider.api` lost `provider.npm` with it, and the
// host, reading m.provider?.npm ?? cfg.npm, built a Claude model on the
// provider-level openai-compatible: it went out over the chat protocol. The
// same loss hit `limit` (an entry saying only `{ output: 4096 }` dropped the
// context window). Values that are not maps (a name, a number, a list such as
// variants or modalities.input) are taken as the user wrote them.
//
// Keys that name properties of every object (`__proto__`, `constructor`,
// `prototype`) are never folded in: writing out["__proto__"] = … sets the
// merged entry's prototype instead of a field, so a hand-written entry could
// put inherited getters under m.name/m.provider; the rest would ride along
// as own keys the host copies into the model it builds. No model has a field
// by those names, so dropping them loses nothing.
export const MAGIC_KEYS = new Set(["__proto__", "constructor", "prototype"])

// noMagicKeys drops the keys that name properties of every object from a map
// about to be handed to the host as a model list. `Object.fromEntries` and
// object spread both create own data properties — a record whose id is
// `__proto__` becomes an own key without touching the prototype — but the
// host's next step on that list is `out.models[key] = { … }`, a bracket
// assignment, and that one sets the prototype: the model would vanish from
// `Object.keys` and its fields would answer for the map itself. No model is
// named any of these, so dropping them costs nothing.
export const noMagicKeys = (map) => {
  for (const k of MAGIC_KEYS) if (Object.hasOwn(map, k)) delete map[k]
  return map
}
export const mergeModel = (ours, theirs) => {
  if (!plain(ours) || !plain(theirs)) return theirs
  const out = { ...ours }
  for (const [k, v] of Object.entries(theirs)) {
    if (MAGIC_KEYS.has(k)) continue
    out[k] = Object.hasOwn(ours, k) ? mergeModel(ours[k], v) : v
  }
  return out
}

// shapeCuts says a vendor string is not one to serve: a lone surrogate (the
// host would throw on it), the account's key in any form that reassembles
// (plain, folded, encoded, split across the list, or encoded past what a fold
// walk sees), or a credential shape a model id and name cannot legitimately
// wear (an `sk-` key, a Bearer, a JWT, a run of hex, a field that names itself
// one). The card's mixed-token rule is deliberately not asked of a catalog
// field: it cuts any 24+ run carrying a digit and a letter, and a vendor names
// model ids exactly like that ("a1b2c3d4e5f6a7b8c9d0e1f2"), so a field is
// judged by how a credential is written instead of by the prose rule's
// fail-closed answer (a card loses a word; a catalog loses the record). On the
// generator path there is no key: every string there was already cut by
// cutKey, and the shape pass over prose would cut a vendor name that merely
// looks long. (Ids are still held to the key-independent credential shapes in
// catalogOf, so a keyless read drops what the generator's own gate drops;
// 2026-12-24 re-review: keyless catalogOf served a U+00A0-folded sk- id.)
const shapeCuts = (said, key, list = [said]) =>
  hasSurrogate(String(said ?? "")) ||
  (Boolean(key) && (echoesIn(list, key) || modelCredential(said)))
// credentialMarks is the question for a vendor field before the shape pass:
// does this string hold anything a credential is written with (a JWT's head
// or segment shape, an sk- key, a Bearer, a fullwidth letter, a JSON escape,
// a dot between characters, a separator inside a word, a run of hex, a word
// that names itself one, a long mixed-case run with a digit)? An ordinary
// model name ("able translator") and an ordinary id
// ("a1b2c3d4e5f6a7b8c9d0e1f2", "DeepSeekR1DistillQwen32BInstruct") are none
// of these, which is what keeps the card's mixed-run rule from dropping the
// record. The full shape pass is expensive, and the pass over every name of
// a 2000-record catalog is what made the hook slow, so this cheap question
// goes first (credentialish).
const credentialMarks = (text) => (
    /eyJ|(?:sk|pk|rk)[-_]|Bearer|[\uff01-\uff5e]|\\+u[0-9a-fA-F]{4}|[A-Za-z0-9_-](?:[.][A-Za-z0-9_-]){4,}|[A-Za-z0-9._-][^A-Za-z0-9._-\s]/.test(text) ||
    // a run with an upper case, a lower case and a digit, long enough to be a
    // key's body: how a credential is written ("Ab3xY9Qw\u2026"), and not how a
    // vendor names a model (an id is lower case, all one case, or words \u2014
    // wordish exempts those, as the shape pass itself does)
    (text.match(/[A-Za-z0-9_-]{24,}/g) ?? []).some((run) => /\d/.test(run) && /[A-Z]/.test(run) && /[a-z]/.test(run) && !wordish(run)) ||
    /(?<![0-9A-Za-z])(?:0x)?[0-9a-fA-F]{32,}(?![0-9A-Za-z])/.test(text) ||
    /(?:^|[^A-Za-z0-9])(?:access|token|secret|key|auth|bearer|credential|api)[_-]/i.test(text) ||
    text.search(jwtShape) >= 0
  )

// credentialish is the cheap pre-filter catalogOf runs before the expensive
// shape pass, so it is deliberately a subset of that pass's question: a
// spelling whose separators are invisible characters survives it and is cut
// per record by the shape check that follows (modelCredential, shapeCuts),
// which is the reader that decides a record. What the two must never disagree
// on is the answer they give, not the work they do first (2026-12-23 review:
// a folded spelling was kept by this filter and cut by that pass, which is the
// ordering this filter exists for; the record still does not reach the card).
const credentialish = (said) => {
  // as in echoesKey: the run match above threw RangeError (V8 recurses on a
  // global match) on an 8 MB vendor field, in a hook
  const saidText = String(said ?? "")
  const clip = saidText.length > MAX_SCRUB_CHARS ? saidText.slice(0, MAX_SCRUB_CHARS) : saidText
  return credentialMarks(clip)
}
// catalogCredentialShaped is the key-independent half of the catalog's shape
// gate: the credential forms a model id or name can never legitimately carry
// (an sk-/pk-/rk- key, a Bearer run, a JWT's three segments, a bare digest),
// whatever credential the reader happens to hold. The catalog generator needs
// it: it calls catalogOf without a key, and on an anonymous or expired-token
// read there is no token for the echo tests to work from, so a planted id was
// written into the committed fallback the plugin ships while the live reader
// refused the same answer (2026-12-23 review).
export const catalogCredentialShaped = (said) => {
  const text = String(said ?? "")
  const reach = text.length > MAX_SCRUB_CHARS ? text.slice(0, MAX_SCRUB_CHARS) : text
  // modelCredential is asked un-prefiltered, because it is what catalogOf
  // already asks with a token in hand, and a separator that \s matches — a
  // non-breaking space — is invisible to the prefilter below (2026-12-24
  // review: the keyed reader cut 「Fine\u00a0Name」 and the keyless one served it).
  if (modelCredential(reach)) return true
  if (!credentialish(reach)) return false
  // search, not test: jwtShape is global, and test() advances lastIndex, so
  // every other credential asked right after a match read as clean (2026-12-24
  // re-review; measured two distinct JWTs alternating true/false).
  // The third term is the shape pass itself, asked with no token: the keyed
  // reader reaches it through shapeOnly, and the list written out here fell
  // behind (2026-12-24 review — a bare 32+ hex run and a 24+ mixed-case
  // non-wordish run were cut with a key and kept without one, so the generator
  // could write an id the live reader drops; measured on a 40-hex id: keyed
  // loses the record, keyless served it). Asking scrubShapes keeps one shape
  // definition for both readers instead of a second copy that drifts.
  return reach.search(jwtShape) >= 0 || scrubShapes(reach, "") !== reach
}

// unservableRow is the one question both roads over the model table ask: does
// this row carry a credential as its id or its display name, or is it long
// enough that the shape rules cannot see past what is in front of it. The
// config road asked it from 2027-01-01; the live road (provider.models, which
// is what magpie renders) asked only echoesIn, which never reads
// modelCredential and has no length bound, so a key past the 8192-character
// reach — and an AWS-shaped one at any length — was served whole there while
// the same row was dropped here (2027-01-01 review). One function, so the two
// roads cannot answer one table two ways again.
export const MAX_SERVED_FIELD_CHARS = 512
// It is asked of every name the row can be served *by*, which includes the object's own
// key: the re-review of this round's fix handed `config` a table whose key was a JWT and
// whose `id` was clean, and the credential was served as the map key on both roads while
// the row's own fixture (key === id) could not fail to see it (2027-01-01).
export const unservableRow = (...fields) =>
  fields.some((field) => {
    const text = String(field ?? "")
    return text.length > MAX_SERVED_FIELD_CHARS || catalogCredentialShaped(text)
  })

// Every shape arm is anchored: a credential has to sit at a token boundary, or the pass
// reads it as part of a longer word and leaves it alone (that is what keeps a base64 blob,
// a hash or `myAKIAfoo` from being cut). So a key *glued inside* an unbroken run the width
// of a paragraph is not something this road can see whole at any reach — the re-review
// measured a JWT pasted into 8186 filler characters and the pass returned it untouched
// (2027-01-01). The road therefore refuses to ship what it cannot bound: a run longer than
// a served field that still carries a credential marker anywhere inside it answers with the
// refusal sentence instead of the bytes. Cheap side on purpose — at a 403/429 nobody asked
// for the payload, and the expensive side is the key.
// GLUED is the same set of credential bodies the shape pass cuts, with the anchors taken
// off and the tails left just as demanding. It exists because an anchored arm cannot see a
// key glued to a word — `mmm…AKIAABCDEFGHIJKLMNOP…zzz` is one run of letters to every
// `(?<![0-9A-Za-z])` in the file — and no amount of filler changes that (2027-01-01: the
// first cut at this used a 513-character run floor, which a 300-character run walks under
// with the key in it; the floor was the wrong question). So the road asks the shapes, not
// the lengths: a match whose neighbour on either side is a letter or a digit is a credential
// the pass is forbidden to see, and the body is not shipped.
// A row in test/style.test.mjs checks each of these bodies still appears, anchored, in
// `scrubShapes` below — the list is one table, and drift reddens a row rather than drifting.
const ALNUM = /[0-9A-Za-z]/
// One entry per body the pass cuts, boundaries removed, judge kept: `keep` is the very test
// the pass applies before cutting (a hyphenated model name is left readable by `scrubShapes`,
// so the guard must not drop a body for it either). The tails are the pass's own — `{8,}`,
// not a guess at a width — the issuer bodies come out of `ISSUER_KEYS` itself, and the JWT
// body is `jwtShape.source`, which is the one arm that never had boundaries to lose (its
// first alternative is deliberately unanchored, so a JWT inside a run is *not* a leak the
// guard has to catch: the pass already cuts it — measured 2027-01-01).
// The JWT arm is NOT in this list, and that is a measured decision, not an omission:
// `jwtShape` has no boundary on its first alternative, so a token glued into a word is cut
// by the pass itself (measured at this commit: `qqq…eyJhbGciOi…zzz` comes back 「qqq…」).
// A body whose only credential is a JWT is therefore rewritten and shipped, which is the
// answer every other refusal road gives. Adding it here would have made the guard fire on a
// match that *swallowed the filler* — the neighbour test cannot see a glued key once the arm
// is greedy enough to eat the padding around it (also measured), which is the same reason the
// pass's bare hex and mixed-run arms are not here either: see `runBounded` below, which
// answers that case about the quote instead.
const GLUED = [
  // the pass's body, plus the one thing a bounded `sk-` run does not need to be a secret:
  // its tail carries a digit or an upper-case letter. Without that the guard reads
  // 「high-risk-activity」 as a key glued into a word — the pass does not, because the arm is
  // anchored and "risk" ends mid-word (measured while writing this row) — and drops an
  // ordinary English refusal whole.
  { re: new RegExp(SK_MARK + "(?=[A-Za-z0-9_-]*[0-9A-Z])" + SK_RUN, "g"), keep: (run) => skModelish(run) },
  ...ISSUER_KEYS.map((k) => ({ re: new RegExp(k.body, "g") })),
  { re: new RegExp(ASSIGN_BODY, "gi") },
  { re: new RegExp(BEARER_BODY, "g") },
]
export const gluedShape = (text) => {
  const reach = String(text ?? "").slice(0, MAX_REFUSAL_BODY)
  for (const { re, keep } of GLUED) {
    re.lastIndex = 0
    let hit
    while ((hit = re.exec(reach))) {
      // glued to a letter or a digit: no boundary arm in the file can see this span whole
      const unbounded = ALNUM.test(reach[hit.index - 1] ?? "") || ALNUM.test(reach[hit.index + hit[0].length] ?? "")
      // a run the pass would leave readable is not a hidden credential here either
      if (unbounded && !(keep && keep(hit[0]))) return hit[0].length
      if (re.lastIndex === hit.index) re.lastIndex += 1
    }
  }
  return 0
}

// runBounded says a text may be *quoted* without carrying a run the shape pass was
// forbidden to see. The pass reads a credential as a token, so a run that survives it inside
// a longer word is one no arm bounded. Quoting such a run is the expensive side: the sentence
// that replaces a dropped body is the road's own words, and 120 characters is long enough to
// hold a whole key (2027-01-01 re-review, measured — a 48-character hex key glued between
// letters reached the card *inside* the sentence that said the body was not read, because
// `gluedShape` names bodies that carry a literal marker and a bare run has no marker).
// So it asks the one markerless case the pass itself gives a width for: a run of 32+
// hexadecimal characters (sixteen bytes — the pass's own "a hex spelling decodes to a
// credential" bound) still sitting in the text after the shape pass ran. A bounded one was
// already rewritten to an ellipsis, so a surviving one was hidden by its neighbours. A digest
// a label introduces (「sha256 9f86…」) is left alone exactly as the pass leaves it alone: a
// fault report has to be able to name its own hash.
// It does, without a label rule of its own: the label ends the run with a space or a colon, so
// the span `HEX_RUN` reads is the hex itself, and the pass cuts a bare span of that width on
// sight. An earlier cut at this carried a `DIGEST_LABEL` exemption; the re-review tried to
// delete it and nothing reddened, which is the arm saying it is unreachable (measured
// 2027-01-01), so it is gone rather than kept behind a comment that no input can falsify.
// What is NOT covered, said rather than guessed: a markerless non-hex run — a mixed token
// glued between words that `wordish` happens to read as words. Telling that apart from a
// vendor naming a model is not decidable from the run's shape (measured at this commit:
// 「claude-sonnet-4-5-20250929」 is a maximal run the pass leaves whole, and so is a glued
// key), and the 2027-01-01 lesson was that a length floor is the wrong question. That case is
// a known unknown in AGENTS.md, not a fourth guess here.
// Cost of the rule: a quote carrying an unlabelled 32+ hex run is replaced by the generic
// sentence, so the person loses the vendor's wording on a card whose body was already dropped.
const HEX_RUN = /[0-9A-Za-z_-]{32,}/g
const BARE_HEX = /[0-9a-fA-F]{32,}/
export const runBounded = (text) => {
  const said = String(text ?? "")
  HEX_RUN.lastIndex = 0
  let hit
  while ((hit = HEX_RUN.exec(said))) {
    const run = hit[0]
    HEX_RUN.lastIndex = hit.index + run.length
    if (!BARE_HEX.test(run)) continue
    // the pass cut it, so there is nothing left to hide. The limit is stated as the run's
    // own length on purpose: `scrubShapes`'s default reach is a *line*'s 8192 characters, and
    // comparing a longer run against a truncated answer reads as "the pass rewrote it" when
    // all that happened was the cut (measured: a 16 KB filler run came back "bounded" and the
    // hex key inside it was shipped — the same off-by-reach mistake this file made in 2026-12-31).
    if (scrubShapes(run, "", run.length) !== run) continue
    return false
  }
  return true
}

// The road that rewrites a whole refusal body reads it in ONE pass or not at all.
// MAX_SCRUB_CHARS was written for a line a card cuts to 120 characters; applying it to a
// body cut a 20 KB plain-text refusal to 8192 characters and announced the remainder under
// a content-type that no longer parsed, and windowing the pass to get the length back put
// a token straddling a boundary back together whole (2027-01-01 review, both measured). So
// the body road widens the reach to this, and anything past it is answered with a sentence
// instead of bytes — the caller cannot rewrite what it has not read.
export const MAX_REFUSAL_BODY = 256 * 1024

// modelCredential finds in a model id or name the credential shapes the
// scrubber cuts that a catalog entry cannot legitimately carry.
const modelCredential = (said) => {
  const text = String(said ?? "")
    .replace(INVISIBLE_BETWEEN, " ")
    .replace(SK_SHAPE_RE, (run) => (skModelish(run) ? run : "…"))
    .replace(BEARER_SHAPE_RE, "…")
    .replace(/(?<![0-9A-Za-z])0x?[0-9a-fA-F]{64,}(?![0-9A-Za-z])/g, "…")
    // Keys that name their issuer. `sk`/`pk`/`rk` above are the shapes this vendor was
    // seen using; a re-review (2027-01-01) walked the config-table gate with other
    // providers' published prefixes and it served them whole — a GitHub, Slack, AWS or
    // Google key pasted into a model field is the same accident as an `sk-` one, and
    // each prefix here is a literal the vendor's own documentation spells out, not a
    // character class that could eat an ordinary name.
    .replace(ISSUER_KEYS_RE, "…")
  return text !== String(said ?? "")
}

// catalogOf is the vendor's answer as our catalog records: the same fields
// catalog.mjs keeps, so both paths build the same entries. Vendor text is
// cleaned: a control character would break the card it lands on, and an id
// that has to be cleaned is not an id a request can ask for, so that record
// is left out rather than renamed. A record that is not a plain object is
// left out too.
export function catalogOf(body, key = "") {
  // The shared refusal walk first, so the three fields a refusal arrives in
  // (`code`, `error.code`, `detail.code`) are read the same way here as
  // everywhere else. The numeric gate below reads only the envelope's own
  // code, so `{code:200, error:{code:500}, data:[…]}` — the wrapper this file
  // already pins as real for login and refresh — was served as a model list
  // while freeModelOf answered null for the identical body (2026-12-02
  // review).
  // the two policy refusals wherever their words sit come first (the
  // restriction before the gate), as every reader of the family keeps them
  if (policyRefusal(body) || policyRefusal(body?.catalog)) return null
  if (refusalWithin(body)) return null
  // the nested catalog object is the same answer one field over: a numeric
  // refusal under its error/detail (or its own 0) was invisible to the walk
  // above, which follows `data`, and the stale list was served (2026-12-20
  // review).
  if (refusalWithin(body?.catalog)) return null
  // …and a refusal written in prose is the only channel this endpoint has: the public
  // catalog answer carries no wrapper at all (AGENTS.md, measured 2026-12-20 — no `code`,
  // no `error`, no `detail`), so every gate above reads a field the vendor does not send.
  // Serving a list the answer denied also caches it for five minutes, which hides the
  // refusal from the next read (2026-12-31 review).
  if (proseRefusal(body) || proseRefusal(body?.catalog)) return null
  // an answer whose business code refuses is no list, even when it carries
  // one: `{code: 500, data: [...]}` from a gateway, or an expired-token answer
  // that still echoes a stale list, is a refusal the vendor's own client
  // checks first (app.asar's ft). Read as a list it would replace every model
  // with whatever that refusal carried.
  const code = codeOf(body?.code)
  if (refusedCode(code)) return null
  // a business code stated in words (`{"code":"account_restricted"}`, the
  // shape the vendor's own refusals use) is a refusal too: the numeric gate
  // above reads it as "no code" and would serve whatever list the refusal
  // carried. The nested list gets the same gate.
  if (errorCodeOf(body) || errorCodeOf(body?.catalog)) return null
  // the nested list may carry its own code (the {catalog:{code, data}} shape):
  // a refusal stated there is a refusal too, and reading its data as a list
  // would replace every model with whatever that refusal carried.
  const inner = codeOf(body?.catalog?.code)
  if (refusedCode(inner)) return null
  // an explicit `success: false` is a refusal whatever the code says: the
  // vendor's activity endpoint uses the flag without a code, on the envelope
  // or on the nested catalog object.
  if (saidNo(body?.success) || saidNo(body?.catalog?.success)) return null
  const list = body?.catalog?.data ?? body?.data ?? null
  if (!Array.isArray(list)) return null
  const out = []
  // every raw id and name, for the two list-level questions at the end
  const idNames = []
  // each field's strings on their own too: a split echo sits in one field
  // (names, or ids), and an ids-and-names join interleaves two orders.
  const idHeads = []
  const nameHeads = []
  let examined = 0
  // examined counts every record looked at, kept or dropped; out.length alone
  // never reaches the cap on a list of records that all fail the checks below,
  // and the walk would run to the end of whatever the vendor sent.
  for (const m of list) {
    if (out.length >= MAX_MODELS || ++examined > MAX_MODELS) break
    // a record that is not a plain object (the list held a null, a boolean,
    // a bare number, an array) is left out: it has no id to serve, and the
    // host reads the list this hook answers with while it builds every
    // provider's row in one Promise.all — one such record would throw there
    // and take the whole provider list down, not just that row.
    if (!m || typeof m !== "object" || Array.isArray(m)) continue
    // The account's own token is cut out of the *raw* strings, before
    // cleanText truncates them: a name that is 80 characters of prose
    // followed by the token would lose all but the token's first 40
    // characters to the 120-character cut, and those 40 were past what
    // cutKey could still match. The key is empty on the generator path, which
    // cuts the whole answer itself (scripts/catalog.mjs's withoutToken).
    // an id or name carrying any 8-character run of the token is a split
    // echo: the whole-token cut above sees nothing, and the fields reassemble
    // once a reader puts them together. The id is dropped (no request can ask
    // for a fragment) and the name is left to fall back to the id.
    const rawId = typeof m.id === "string" ? m.id.trim() : ""
    const rawName0 = typeof m.display_name === "string" ? m.display_name : ""
    // what a served field can still carry: every check below reads these
    // (the strings as they would reach the host), so a megabyte-long name
    // is not walked a dozen times over for characters it has lost anyway.
    const idHead = rawId.slice(0, FIELD_REACH)
    const nameHead = rawName0.slice(0, FIELD_REACH)
    idNames.push(idHead, nameHead)
    idHeads.push(idHead)
    nameHeads.push(nameHead)
    // A credential of some other provider's (an `sk-` key, a Bearer) in an id
    // is not an id either: the account's own token is not the only thing a
    // hostile gateway can leak, and this list is persisted and served.
    // keyless (the generator's path): the shape gate still asks the
    // key-independent credential shapes, not only the surrogate check
    if (shapeCuts(idHead, key) || (!key && catalogCredentialShaped(idHead))) continue
    // a match against the raw id, not the cut one: cutKey replaces the token
    // with "…", and comparing cleanText's output to the already-cut text said
    // "clean" about an id that had just been renamed — the record was served
    // under "model-…", an id no request can ask for.
    const idText = key ? cutKey(idHead, key) : idHead
    const id = cleanText(idText)
    if (!id || id !== idText || id !== idHead) continue
    // a record on a protocol this provider cannot carry is left out, as an id
    // a request could not ask for is: the vendor posts `openai_responses` to
    // /v1/responses, and the only OpenAI wire this plugin has is the chat one
    // (provider.npm = @ai-sdk/openai-compatible). Listed as chat it would be
    // a model whose every request goes out in the wrong shape. `""` is a
    // protocol the vendor named and this host does not know — the same
    // answer for the same reason, and a wire the vendor adds later cannot
    // come out as chat by default.
    const protocol = protocolOf(m)
    if (!protocol || protocol === "openai_responses") continue
    const cleaned = cleanText(key ? cutKey(nameHead, key) : nameHead)
    // A name that carries a run of the token, folded or encoded, is not a
    // name: the record's name falls back to its id. echoesKey reads the folded
    // form, decodedCarriesKey the base64 form (a gateway that echoes the token
    // encoded leaves nothing the fold walk or the shape rules can see). This
    // reads the name without its 120-character cut, so a token parked past
    // the cut still counts.
    // keyless: the name asks the same key-independent shapes the id above asks,
    // so the generator names a record the way the live reader does (2026-12-24
    // review: a JWT-, sk- or bidi-shaped display_name was cut by catalogOf with
    // a key and served whole by catalogOf without one)
    const said = shapeCuts(nameHead, key) || (!key && catalogCredentialShaped(nameHead)) ? "" : cleaned
    out.push({
      id,
      name: said || id,
      context: tokensOf(m.context_window),
      // the most tokens a reply may hold, as the vendor's own request schema
      // states it (request_schema.properties.max_tokens.maximum): magpie
      // lowers a request asking for more to it (gateway's maxoutput.go),
      // which is what keeps a client's over-asking from reaching the vendor
      // as a refusal. 0 where the vendor states none — every model in the
      // 0.3.17 list states one, so this is the shape a quiet one takes.
      maxOutput: tokensOf(m.request_schema?.properties?.max_tokens?.maximum),
      // the vendor's own multiple of its base price (rate_badge, "0.20x"),
      // shown by magpie beside the model's name; 0 when it states none.
      rate: rateOf(m.rate_badge),
      input: modalitiesOf(m.input_modalities),
      output: modalitiesOf(m.output_modalities),
      protocol,
      reasoning: Boolean(m.reasoning),
    })
  }
  // the whole list as one text: pieces of the key spread over records carry
  // nothing alone, and put back together they are the key — even when the
  // record carrying the first piece was blanked by the shape rules. Read on
  // the raw strings (a served name has already lost what was cut), but not
  // the strings that carry the key on their own: those records were dropped
  // above, and would otherwise empty the list over a token one record held
  // whole. One check at the end, not one per record (the list grows as it is
  // walked).
  if (out.length && key) {
    // each field read on its own, then both together: a split echo is one
    // field's pieces in order, and joining ids into the names breaks the
    // order (the ids are ordinary words between the pieces). The strings are
    // judged once (the same ids and names appear in every list), and the
    // walks only run when a list holds the opening of the key — or of an
    // encoding of it — where a split's first piece is: a list of ordinary
    // names holds none.
    const judged = new Map()
    const keepOf = (s) => {
      const head = String(s ?? "").slice(0, FIELD_REACH)
      if (!judged.has(head)) judged.set(head, Boolean(head) && !echoesKey(head, key) && !encodedCarries(head, key))
      return judged.get(head)
    }
    const spelled = key.replace(/[^A-Za-z0-9._-]/g, "")
    const openers = credentialSpellings(spelled).map((spelling) => spelling.slice(0, OPENING_CHARS))
    for (const list of [idHeads, nameHeads, idNames]) {
      const kept = list.map((s) => String(s ?? "").slice(0, FIELD_REACH)).filter(keepOf)
      // field by field first: it needs no opening (a piece may sit behind a
      // label, "model-000-ey"), and it is what reads pieces with prose
      // between them. The joined walk is the cheap one and runs only when
      // the opening is there.
      if (splitFields(kept, key)) return null
      const text = kept.join(" ")
      if (openers.some((opening) => text.includes(opening)) && splitAcross(text, key)) return null
    }
  }
  // a list whose every id the credential gate dropped, with nothing kept to
  // judge a name by (the generator hands names on without the key, so the
  // per-name cut cannot fire there), is a list we could not serve either: its
  // ids were pieces of a credential, and read as "no models" it would empty a
  // committed fallback.
  if (!out.length && key && idNames.length && idNames.some((s) => shapeCuts(s, key))) return null
  // an empty list is the vendor's answer too — "this account is served no
  // models" — while a list whose every record we had to drop is a list we
  // could not read. Only the latter is "no answer": read as an empty list it
  // would take every model off the provider over records we merely failed to
  // parse, and read as an answer an empty one keeps the card honest. (A
  // refusal that carries a list is caught by the business-code gate above,
  // so an outage cannot empty the provider through this door.)
  if (!out.length && list.length) return null
  return out
}

// runningActivities are the free-model activities on right now, as the
// vendor's own clients say (free_until in the future, and not exhausted):
// one whose quota was spent is not free anymore. We follow the vendor app's
// own filter: ignore status, use only free_until and remaining_quota (the
// live data shows status "active" and ended_at null; the catalog shows
// status "active" too).
export const runningActivities = (body) => {
  // The answer code passes the vendor client's gate first (app.asar's EI
  // calls ft before reading the list): an answer whose numeric code is not
  // 200 is a refusal, even when it still carries a data — drawn anyway, it
  // would report activities that are not running at all as free. Today's
  // answer body has no code, only {data,message,success}, so this gate has
  // nothing to do for it; on the day the vendor sends a refusal with a code,
  // this blocks it the same way its client does.
  // The shared refusal walk first: a refusal stated in error.code or
  // detail.code is the same refusal as one stated in code, and reading only
  // the envelope's own field drew a refused answer's stale list as running
  // campaigns (2026-12-02 review).
  if (policyRefusal(body)) return []
  if (refusalWithin(body)) return []
  // the same prose gate the catalog keeps: this endpoint's measured answer is
  // `{data, message, success}`, so the sentence is where a refusal would be said
  // (2026-12-31 review)
  if (proseRefusal(body)) return []
  const code = codeOf(body?.code) // an object code must not throw (see pointsOf)
  // the explicit refusal flag: the vendor's activity endpoint answers
  // {data, message, success} and may say success:false with a stale list.
  if (saidNo(body?.success)) return []
  if (refusedCode(code)) return []
  // a business code in words ({"code":"account_restricted", data:[…]}) is a
  // refusal with a stale list beside it: drawn, it would report activities
  // that are not running as free.
  if (errorCodeOf(body)) return []
  // A wrapped answer ({data:{…}}) names no list here at all: the array check
  // below refuses it, refusal or not — the same answer for a wrapped refusal
  // and a shape this reader does not know, which draws nothing either way.
  const list = Array.isArray(body?.data) ? body.data : []
  const now = Date.now() / 1000
  return list.filter((a) => {
    if (!a || typeof a !== "object") return false
    // the same reading every other number here gets (numOf): a time the
    // vendor spells as a string is a time, not a missing one, and one no
    // calendar can state (1e999 reads as Infinity) is still a running
    // activity — the window below draws it without an end rather than
    // dropping a campaign over a number it cannot write down. Read as "not a
    // number" the activity vanished from the card without a word.
    const until = numOf(a.free_until)
    // `>` is false for a value that says no number at all (NaN) and for an
    // end already past, and true for an end past the calendar: 1e999 reads
    // as Infinity, and Infinity is in the future. The vendor's own client
    // rejects only a non-number, and a future it cannot write down is still
    // a future — the window below draws it without a time rather than
    // dropping a campaign over a number nobody can spell.
    if (!(until > now)) return false
    // A quota that says it is exhausted means these models are not free. One
    // that states a value we cannot read is not shown either: the card reads
    // quotaLeft == null as 「不限量」, so an unreadable value would be drawn as
    // "unlimited" — a claim we cannot stand behind. A null says unlimited;
    // a present but unreadable value says nothing at all.
    // A negative number is the vendor's "no number" sentinel, not an
    // exhausted pool: dropping the activity over it made the free-model row
    // vanish while the models were still free (2026-11-27 review). Zero is
    // the one value that says exhausted.
    const quotaLeft = countable(a.remaining_quota)
    if (a.remaining_quota != null && (!Number.isFinite(quotaLeft) || quotaLeft === 0)) return false
    return true
  })
}

// FREE_MODEL_PATH is the one-time free-model campaign the vendor's web app
// offers on its activities page (packages/web index-*.js: ig calls
// GET /api/codar/activities/free-model and rg posts .../free-model/claim,
// both with target "speedai" — api.claw.speedai.com, not the account host).
// The claim takes no body; the app calls it only when the campaign says
// status "available" and names an activity_id.
const FREE_MODEL_PATH = "/api/codar/activities/free-model"
const FREE_MODEL_CLAIM_PATH = "/api/codar/activities/free-model/claim"

// freeModelOf reads that campaign's answer. available is the app's own
// condition, spelled the same way: status "available" and an activity_id.
// The claim window (free_until) is the activity's own end, which is what the
// card should say the claim runs to; it is 0 when the answer does not state
// one. The envelope is read first, as every other reader here reads it: an
// answer that says it failed (a business code that is not 200, success:false,
// or a code in words) is a refusal even when a stale data block beside it
// still says "available" — claiming on that would spend a write on a refusal.
export const freeModelOf = (body) => {
  // Every level of the wrapper chain is read for a refusal, not only the
  // envelope: a body that says success:false or names a business code a
  // `data` level in is the same refusal, and read as "available" it spent a
  // write on the claim below. The chain is walked as deep as unwrapped walks
  // it — the root and the eight `data` wrappers; a four-node walk stopped
  // short of a refusal and the claim was made anyway. `all` counts the day's
  // own `already_claimed` word
  // as a refusal too, as this reader always has: a campaign answer that says
  // already claimed is not a campaign to claim.
  if (policyRefusal(body)) return null
  if (refusalWithin(body, { all: true })) return null
  // 「活动查询失败」 under `message` is the vendor declining to name a campaign; reading the
  // availability fields anyway spent a write on the claim below (2026-12-31 review)
  if (proseRefusal(body)) return null
  const data = unwrapped(body)
  // A business code this endpoint states is read the way the balance readers
  // read it, and the way the vendor's own client does (a finite code that is
  // not 200 throws): `{code:200, data:{code:0, status:"available"}}` was
  // available here and a refusal to pointsOf, and a claim made on it spent a
  // write. This endpoint's own rule was applied here before refusalWithin
  // refused a stated 0 at every node; it still reads the same way
  // (2026-12-05 code review, 2026-12-20 review). claimFreeModel's request already
  // refuses it; this is the reader, for the next caller.
  // Every node of the chain, not only the deepest: the endpoint's own rule
  // (a stated business code that is not 200 refuses) was applied to the
  // deepest node only, so an outer 0 vanished and `{code:0,data:{status:
  // "available"}}` was served as a campaign — an outer 0 is the same refusal
  // the balance readers and the catalog read (2026-12-19 review).
  for (let node = body, i = 0; i < 9 && node && typeof node === "object" && !Array.isArray(node); i++, node = node.data) {
    if (refusedCode(codeOf(node.code))) return null
  }
  if (data && typeof data === "object" && refusedCode(codeOf(data.code))) return null
  if (!data || typeof data !== "object" || Array.isArray(data)) return null
  const status = typeof data.status === "string" ? data.status.trim().toLowerCase() : ""
  const id = data.activity_id
  const named = typeof id === "string" ? id.trim() !== "" : typeof id === "number" && Number.isFinite(id)
  const until = safeTime(secsOf(data.free_until) * 1000)
  return { available: status === "available" && named, until, activityId: named ? String(id).trim() : "" }
}

// claimFreeModel claims the campaign when there is one to claim, and answers
// what it claimed ({until, activityId}) or null. It is best-effort by design:
// the caller treats it as an extra, and any refusal (already claimed, no
// campaign, expired sign-in) leaves the caller's own answer untouched. Both
// calls read the vendor's business code: a 200 that says the GET failed must
// not lead to a claim, and a 200 that says the claim was refused must not be
// reported as one.
//
// opts.claimed is the caller's own record of campaigns it already wrote
// against. It is asked about the activity the vendor just named, not about
// the account: the vendor can open a second campaign later, and a guard that
// remembered "this account has been claimed once" would silently skip it.
export const claimFreeModel = async (token, opts = {}) => {
  const { claimed, ...rest } = opts
  const got = freeModelOf(await request(`${API}${FREE_MODEL_PATH}`, { method: "GET", token, ...rest, businessCodes: true }))
  if (!got?.available) return null
  if (typeof claimed === "function" && claimed(got.activityId)) return null
  const answer = await request(`${API}${FREE_MODEL_CLAIM_PATH}`, { method: "POST", token, ...rest, businessCodes: true })
  // The claim is a write, so its own answer has to say it landed: any node of
  // the wrapper chain carrying success:false, a business code that is not
  // 200, or a code in words is the vendor refusing it. Read as a claim, it
  // put "已领取免费模型" on the card for a campaign that was never opened
  // and recorded it as done, so no later check-in tried again — and a
  // refusal whose data still held the vendor's fields was read that way,
  // because unwrapped() walks past it.
  if (policyRefusal(answer)) return null
  if (refusalWithin(answer, { all: true })) return null
  // the claim is a write, so the answer's own sentence is the last word: 「领取失败」 beside a 200
  // put 「已领取免费模型」 on the card *and* latched the campaign, so no later check-in tried again
  // (2026-12-31 review)
  if (proseRefusal(answer)) return null
  // The envelope's own code is `request`'s businessCodes gate (it throws above).
  // What it cannot see is the *statement inside* `data`: this endpoint answers
  // `{code:200, data:{code:0, message:"活动已结束"}}` for a refused claim, and a
  // stated 0 — or a `null`, `false` or `[]` that codeOf folds to 0 — is not a
  // claim. freeModelOf already applies that rule to the same endpoint's read
  // ("this endpoint's own rule is applied here"); without it here, a refused
  // write was reported as claimed AND latched, so no later check-in retried
  // (2026-12-12 review).
  // Walk the whole `data` chain, the depth unwrapped() reaches, rather than its
  // first node: the reader (freeModelOf) refuses a stated 0 at the deepest
  // node, and one wrapper deeper than this gate a refused claim was still read
  // as claimed and latched (2026-12-13 review: {code:200,data:{code:200,
  // data:{code:0}}} drew 已领取免费模型 and skipped the next write).
  for (let node = answer, i = 0; i < 9 && node && typeof node === "object" && !Array.isArray(node); i++, node = node.data) {
    if (node !== answer && refusedCode(codeOf(node.code))) return null
    if (node.data && typeof node.data === "object" && !Array.isArray(node.data) && refusedCode(codeOf(node.data.code))) return null
  }
  return { until: got.until, activityId: got.activityId }
}

// rateOf reads the credit multiple the vendor shows on a model (its own
// client displays it as written, "0.20x", by the model's name): the number
// the badge spells, as magpie's rate (host.js's rateOf takes "0.20x" too, but
// a number is what it documents, and 0 is "none" there). Only a finite,
// positive number is a rate; anything else says nothing.
const RATE_BADGE = /^\s*[x×]?\s*([0-9]+(?:\.[0-9]+)?)\s*[x×]?\s*$/i
export const rateOf = (badge) => {
  const said = typeof badge === "number" ? String(badge) : String(badge ?? "")
  const m = RATE_BADGE.exec(said)
  const n = m ? Number(m[1]) : NaN
  return Number.isFinite(n) && n > 0 ? n : 0
}

// signStateOf is the vendor's answer about whether today is claimed, as one
// of the four spellings its client reads, or null when the
// answer names none of them. The difference matters on the card: a body whose
// data is `{}` says nothing, and reading "not signed" out of it would offer a
// claim the account may not have. An object that names a state field with
// something other than a boolean still names one — read strictly, `"false"`
// is not true — so the row is drawn as "not claimed", as it always was.
export const signStateOf = (data) => {
  if (typeof data === "boolean") return data
  if (!data || typeof data !== "object" || Array.isArray(data)) return null
  // The first *boolean* of the four spellings decides, as the vendor's client
  // reads it (app.asar's um): a body naming two of them, one null or a string
  // and the other true, is "signed", and the old first-name-present rule said
  // the reverse. A name that is present but is no boolean still counts as the
  // state being named (drawn as "not claimed", never offered), and a body that
  // names none is no state at all.
  let named = false
  for (const name of ["isSigned", "signed", "hasSigned", "has_signed"]) {
    if (!Object.hasOwn(data, name)) continue
    named = true
    if (typeof data[name] === "boolean") return data[name]
  }
  return named ? false : null
}

// cutFolded cuts a known key echoed with characters folded into it. A regex
// with an optional separator between every character would be a pattern as
// long as the key, and V8 refuses one past a few thousand characters with an
// error whose text quotes the pattern — the key — into a host log. So this
// walks the text instead: at each position where the key's first character
// stands, it follows the key on, skipping whichever separators the text
// happens to carry between them, and cuts a stretch only when the whole key
// was followed. Nothing is compiled per message, and the walk is bounded by
// the part that can still reach a card (plus the key's own length, for a
// credential straddling the cut), so an 8 MB answer costs one scan.
//
// FOLDED_RANGES is the one list both paths below use: whitespace (a token
// wrapped at a space or NBSP), the C0/C1 controls, soft hyphen, the invisible
// formatting characters and BOM. They were once two hand-written lists that
// disagreed on exactly the characters a folding server would pick.
const FOLDED_RANGES = [[0x00, 0x20], [0x7f, 0xa0], [0xad, 0xad], [0x1680, 0x1680], [0x2000, 0x200f], [0x2028, 0x202f], [0x205f, 0x2069], [0x3000, 0x3000], [0xfeff, 0xfeff], [0xfff9, 0xfffb]]
const codePoint = (n) => "\\u" + n.toString(16).padStart(4, "0")
// The per-character test is a Set, not a regex: the walk can ask it a million
// times on one hostile answer, and a regex test per character is ~10x slower.
const FOLDED_SKIP = (() => {
  const set = new Set()
  for (const [a, b] of FOLDED_RANGES) for (let c = a; c <= b; c++) set.add(String.fromCharCode(c))
  return set
})()
// INVISIBLE_ONE is the rest of the invisible characters a folding server can
// pick: any whitespace, every Unicode format character (zero-width marks, bidi
// controls, tag characters), combining marks (the combining grapheme joiner),
// and the fillers and braille blank that render as nothing. The Set above is
// the fast path for the common ones; this predicate keeps the walk from
// depending on that list being exhaustive — the shortest way to leak a token
// is to fold a character nobody enumerated between its characters.
const INVISIBLE_ONE = /[\s\p{Cf}\p{Mn}\p{Me}\p{Mc}\u115f\u1160\u3164\uffa0\u2800]/u
const INVISIBLE_ALL = /[\s\p{Cf}\p{Mn}\p{Me}\p{Mc}\u115f\u1160\u3164\uffa0\u2800]/gu
// INVISIBLE_BETWEEN is the separator set the shape pass normalizes: the
// fold points that matter are the ones *inside* a credential, between two
// characters of its alphabet. A blanket pass over every invisible character
// would also take the combining marks out of ordinary prose (Devanagari,
// Thai, a decomposed accent) and word-split the message. Plain space and tab
// are left out: the shape rules already match them as \s.
const INVISIBLE_BETWEEN = /(?<=[\w.-])[\p{Cf}\p{Mn}\p{Me}\p{Mc}\u115f\u1160\u3164\uffa0\u2800\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+(?=[\w.-])/gu
const foldedSkip = (c) => FOLDED_SKIP.has(c) || INVISIBLE_ONE.test(c)

// WINDOWS_OF is the width of the run `echoesKey` looks for. Six characters
// of base64url still cannot occur by chance in ordinary text (64^6, a model
// name is tens of characters), and the cost of a false hit is a blanked name,
// never a leak. Six, not eight: a gateway that splits the token into seven-
// character pieces leaves each piece holding a six-character run; the previous
// width missed every piece of a split at seven or fewer.
const WINDOWS_OF = 6
// windowsOf is every WINDOWS_OF-length run of the key's own alphabet, read
// after the fold: a key whose characters are interleaved with separators
// (a zero-width mark between every character, a space every few) still has
// these runs in its *flattened* form, and the text is flattened the same way
// before the lookup. With no fold at all this is the plain contiguous-window
// set.
export const windowsOf = (key, width = WINDOWS_OF) => {
  // The key is not flattened here: hasWindow flattens the text and looks for
  // these windows in it, so a window holding a separator the key carries
  // itself simply never matches — and a key a server folded has its real
  // characters on both sides after the text's own flatten. Flattening the key
  // too would cost a copy and change no answer.
  const raw = String(key ?? "")
  const set = new Set()
  for (let i = 0; i + width <= raw.length; i++) set.add(raw.slice(i, i + width))
  return set
}
// hasWindow asks the question in linear time over a text already allowed
// MAX_SCRUB_CHARS, so an 8 MB answer still costs one scan. The strict set
// (spread) holds the key's windows over [A-Za-z0-9_-] alone: a key split by
// one of its own alphabet characters (a dot after every character, every
// other character taken) leaves no run of the plain window set, and at a
// width of three or four those runs are what a hostile catalog would carry.
const strictOf = (key, width) => {
  const flat = flatten(key).replace(/[^A-Za-z0-9_-]/g, "")
  const set = new Set()
  for (let i = 0; i + width <= flat.length; i++) set.add(flat.slice(i, i + width))
  return set
}
// hasMark says a text holds one of the key's characters at all: a reading of
// the key holds them all, and an ordinary sentence of another subject usually
// holds none — one scan, where a flatten and two window walks would follow.
const hasMark = (text, chars) => {
  for (let i = 0; i < text.length; i++) if (chars.has(text[i])) return true
  return false
}
const hasRun = (flat, set) => {
  const width = set.size ? set.values().next().value.length : 0
  for (let i = 0; i + width <= flat.length; i++) if (set.has(flat.slice(i, i + width))) return true
  return false
}
const hasWindow = (said, windows, width = WINDOWS_OF) => {
  if (!windows.size) return false
  const text = String(said ?? "").slice(0, MAX_SCRUB_CHARS)
  if (text.length < width) return false
  const flat = flatten(text)
  for (let i = 0; i + width <= flat.length; i++) if (windows.has(flat.slice(i, i + width))) return true
  return false
}
// A key past this length is not walked character by character: the path is
// for a token a server wrapped, real tokens are ~130 characters, and for a
// longer one the same question is answered in one pass over the stripped copy.
const MAX_FOLD_KEY = 256
// walkIsRisky says whether the text has a long run of characters that the
// key's own body also has — the shape that makes the walk below restart at
// every position of the run.
const walkIsRisky = (scope, key) => {
  const body = new Set(key.slice(1))
  let run = 0
  for (let i = 0; i < scope.length && i < 4096; i++) {
    run = body.has(scope[i]) ? run + 1 : 0
    if (run >= 32) return true
  }
  return false
}
// strippedHas looks for the key in the whole text with every separator the
// fold can use taken out. It is the same question the walk answers, in
// linear time, and it is asked over the whole text rather than the walk's
// reach window: a key folded several separators per character reaches
// further than two characters per key character, and a key whose head sits
// just inside the card's cut would otherwise be found half-eaten.
// The global replacements below used to run over the whole vendor string:
// linear in theory, but seconds of V8 recursion on a multi-megabyte field.
// Only the prefix a card can show, plus the same folded-key margin cutFolded
// reads, can survive to a message — scrubLine and cleanText cap their output
// there. A key folded with more separators per character than that margin
// would not be cut out of the whole field either.
const strippedHas = (text, key) => {
  const reach = MAX_SCRUB_CHARS + key.length * 2
  const scope = text.length > reach ? text.slice(0, reach) : text
  return scope.replace(controlChars, "").replace(INVISIBLE_ALL, "").includes(key)
}
const cutFolded = (text, key) => {
  const first = key[0]
  if (!first || !text.includes(first)) return text
  // The scope reaches past the card's cut by the key's own (doubled) length:
  // a key that starts just inside MAX_SCRUB_CHARS and is folded one separator
  // per character used to be invisible to the walk and to the stripped check,
  // and the first half of it survived the slice that follows.
  const reach = MAX_SCRUB_CHARS + key.length * 2
  const scope = text.length > reach ? text.slice(0, reach) : text
  // Over the cap, or in a message that could make the walk quadratic (a run
  // of the key's own characters, checked with one pass over a short window),
  // the stripped copy answers the same question in linear time — and being
  // wrong here costs a message, never a leak.
  if (key.length > MAX_FOLD_KEY || walkIsRisky(scope, key)) return strippedHas(text, key) ? "…" : text
  let out = ""
  let at = 0
  for (let i = scope.indexOf(first); i !== -1; i = scope.indexOf(first, i + 1)) {
    let j = i + 1
    let p = 1
    while (p < key.length) {
      while (j < scope.length && foldedSkip(scope[j])) j++
      if (j >= scope.length || scope[j] !== key[p]) break
      j++
      p++
    }
    if (p === key.length) {
      out += scope.slice(at, i) + "…"
      at = j
      i = j - 1
      // resume at the first character after the cut that could start a key
      // again: inside an 8 MB run of the key's own characters ("aaaa…") the
      // walk would otherwise restart at every position of the run.
      while (i + 1 < scope.length && foldedSkip(scope[i + 1])) i++
      if (i + 1 < scope.length && scope[i + 1] === first) {
        if (key.length > 1) continue
        while (i + 1 < scope.length && scope[i + 1] === first) i++
      }
    }
  }
  if (at) return out + text.slice(at)
  // The walk found nothing, but the key's characters can still all be here
  // with a separator the walk does not know between them. One stripped copy
  // answers that in linear time; being wrong costs a message, never a leak.
  return strippedHas(text, key) ? "…" : text
}

// cutKey cuts a known key out of a string however the echo holds it together:
// as itself, with its controls stripped, or folded at ordinary whitespace or
// an invisible character. A server that wraps a key every 20 characters leaves
// no contiguous copy for `split(key)` to find, and the remainder is still most
// of a working credential. Shared with scripts/catalog.mjs, which writes the
// vendor's fields into a committed file — the same echo there would put the
// account's token into the repository.
// flatten is text with every separator a fold can use taken out, so a
// credential split across fields or wrapped at any column can be looked for
// in one flat string. Used by the catalog generator's last-gate leak check.
//
// Fullwidth forms come back to ASCII before anything else: every fullwidth
// letter and digit is its ASCII self plus the offset of U+FF01–FF5E, so a key
// spelled ｕｓｅｒ_1 is the key again once folded. And a JSON-escaped spelling
// (the literal text \\u0065\\u0079…, six characters per letter) is read as what
// a second JSON.parse would make of it — a gateway that escapes its answer
// twice (a proxy re-encoding a body it already encoded) leaves nothing the
// plain text shows.
const FULLWIDTH = /[\uff01-\uff5e]/g
const fullwidthASCII = (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)
const JSON_ESCAPE = /\\+u([0-9a-fA-F]{4})/g
const unescapeJSON = (t) => t.replace(JSON_ESCAPE, (m, hex) => {
  const n = parseInt(hex, 16)
  return n >= 0x20 && n <= 0x7e && n !== 0x5c && n !== 0x2f ? String.fromCharCode(n) : m
})
// flatten is a text as the token might be written in it: fullwidth letters
// folded to ASCII, and a JSON-escaped spelling (the literal text \\u0065…) read
// as a second JSON.parse would make of it. Control characters are spaces: a
// token wrapped at a newline or folded with a NUL is one line.
export const flatten = (text) => unescapeJSON(String(text))
  .replace(controlChars, " ")
  .replace(INVISIBLE_ALL, "")
  .replace(FULLWIDTH, fullwidthASCII)
// stripLog is a text cut to what can still be part of a credential: the key's
// own characters, the dot between a JWT's segments, and nothing else but a
// space where a control character was. Every check that looks for the key
// plain, or for it interleaved with separators of its own alphabet, reads the
// text through this one function.
const stripLog = (text) => flatten(text).replace(/[^A-Za-z0-9._-]/g, "")
// stripStrict is stripLog without the dot (and without a space).
const stripStrict = (text) => flatten(text).replace(/[^A-Za-z0-9_ -]/g, "")
// repairProjection puts a span the projection found back together: a character
// read as fullwidth or as a JSON escape is written as the character it stands
// for, a control character as a space.
const repairProjection = (s) => unescapeJSON(String(s).replace(controlChars, " ")).replace(FULLWIDTH, fullwidthASCII)

// An edit-application through the projection, used by the cutters so their
// answer holds what they found: the log form of a text, the input span, and
// the function that puts back the input's spelling of a span the log found.
// The log is from the input's start to its first character that is neither
// kept nor a skip; one item per logged character, { i, e }, where e is the
// last input character of the unit (a surrogate pair is two units, one item).

// cutWhole cuts a run only when it stands on its own: an encoding that sits
// inside a longer run of the same alphabet is somebody else's bytes (a hash
// whose middle happens to spell the key), and cutting it would damage a
// diagnostic that is not a credential.
const cutWhole = (text, piece, insensitive = false) => {
  if (!piece) return text
  const esc = piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  // The run has to stand on its own, but "=" and a "0x" prefix are labels a
  // gateway writes against it ("验证码 code=…", "hex 0x…"), not characters of
  // the encoding: treating them as part of the run left those echoes readable
  // (2026-11-27 review).
  const re = new RegExp(`(?:(?<![A-Za-z0-9+/_-])|(?<=0x)|(?<=0X))${esc}(?![A-Za-z0-9+/_-])`, insensitive ? "gi" : "g")
  return text.includes(piece) || insensitive ? text.replace(re, "…") : text
}

export const cutKey = (text, key) => {
  let out = typeof text === "string" ? text : ""
  const k = String(key ?? "")
  if (!k) return out
  const kn = k.replace(controlChars, "")
  // A SHORT key — a six-digit SMS code, a two-character password — has encoded
  // forms too, and the walk below only looks at runs long enough to be a token.
  // This runs FIRST and on whole tokens: the plain cut below would take the
  // key out of the middle of its own encoding (「Vm0wdw==」 → 「…dw==」) and the
  // encoding could then never be found, and a substring match inside a longer
  // hex run would cut a hash's middle because the key's bytes happen to sit
  // across two of its bytes (2026-11-27 review).
  if (kn && kn.length >= 4 && kn.length < 32) {
    const bytes = Buffer.from(kn, "utf8")
    const forms = new Set()
    for (const f of [bytes.toString("base64"), bytes.toString("base64url")]) forms.add(f)
    for (const f of forms) if (f.length >= 6) out = cutWhole(out, f)
    const hex = bytes.toString("hex")
    if (hex.length >= 8) out = cutWhole(out, hex, true)
  }
  // includes() is a plain scan; split/join allocates a copy of the whole
  // string (and an array of parts) even when there is nothing to cut. A
  // vendor message is usually a few KB, but one 8 MB answer would pay that
  // allocation twice for a key it never echoed.
  //
  // A SHORT key is cut on whole tokens only: an account called "cat" would
  // otherwise turn 「catalog service unavailable」 into 「…alog service
  // unavailable」, a diagnostic damaged to guard a secret three letters long
  // (2026-11-27 review). A short key that is really in the message stands on
  // its own — a password, an SMS code, a name — so the boundary costs nothing
  // it should have cut.
  const short = kn.length > 0 && kn.length < 4
  if (short) {
    // …and nothing else: the walks below (folded, projected onto the key's
    // alphabet, spread, run-of) find a three-character key anywhere its
    // letters line up, which is every sentence containing "cat". A short key
    // cut where it stands is the whole of what can be done without damaging
    // text it has nothing to do with.
    out = cutWhole(out, k)
    if (kn !== k) out = cutWhole(out, kn)
    return out
  } else {
    if (out.includes(k)) out = out.split(k).join("…")
    if (kn && out.includes(kn)) out = out.split(kn).join("…")
  }
  // The server may have folded a character *inside* the key while the key
  // itself is clean: cut with a walk that allows the same separators between
  // its characters. Ordinary whitespace counts — a token wrapped at a space is
  // the most common folding there is — so the trigger is the key's own head and
  // tail still being in the message, not merely a control character being
  // present.
  if (kn) out = cutFolded(out, kn)
  // And a split the walk cannot follow at all: pieces joined by punctuation
  // (", " between eight-character chunks) leave the key's characters in order
  // with separators the fold does not know between them. Project the text onto
  // the key's own alphabet and cut the span a match there came from.
  if (kn) out = cutProjected(out, kn)
  // The key with a separator from its own alphabet between every character
  // (a dot after each, every other character taken): the projection above
  // keeps those separators and folds the key, so the other projection —
  // which drops them — is what puts the key back together.
  if (kn) out = cutSpread(out, kn)
  // …and the same spelling with an underscore or a hyphen between the key's
  // characters: both are inside the strict alphabet, so the projection above
  // keeps them. Letters and digits alone drop them.
  if (kn) out = cutSpreadAlnum(out, kn)
  // The key in an encoded form: base64 or hex, whole or in pieces joined
  // with a label or a fence character. The plain checks above see none of it.
  // A key shorter than four characters is left to the plain cuts: its two
  // bytes appear in any digest, port or version, and decoding every run to
  // find them cut whole hashes that had nothing to do with it.
  if (kn.length >= 4) out = cutEncoded(out, kn)
  // …and the key's own characters split across runs by an alphabet character
  // the plain cutters fold away (a run of pieces joined with "|", kept apart
  // by a decoder): the pieces in order are the key. A cut only counts when
  // the connected match holds most of the key, so prose is not cut for a few
  // letters that happen to line up.
  if (kn) out = cutRunOf(out, kn)
  return out
}
// ALNUM_SPLIT is every run of the key's own characters in a text, as the
// (index, text) pairs that are they: a run may end at a space.
const ALNUM_SPLIT = /[A-Za-z0-9_-]+/g
const cutRunOf = (text, key) => {
  const kn = stripStrict(key).replace(/ /g, "")
  if (!kn || kn.length < SPREAD_OF) return text
  const need = Math.min(kn.length, Math.max(SPREAD_OF, Math.floor((kn.length * 2) / 3)))
  const runText = text.length > PROJECT_REACH ? text.slice(0, PROJECT_REACH) : text.replace(SPACE_FOLD, " ")
  const all = []
  for (const m of runText.matchAll(ALNUM_SPLIT)) all.push([m.index, m[0]])
  if (all.length > 4096) return text
  // greedily connect runs: from a run's start, take the next run while its
  // first characters continue the key from where the connected text stands
  let out = ""
  let at = 0
  for (let i = 0; i < all.length; i++) {
    const [start] = all[i]
    let joined = all[i][1]
    let p = 0
    while (p < kn.length) {
      const piece = all[i][1].slice(p)
      if (kn.slice(p, p + piece.length) !== piece) break
      p += piece.length
      if (p >= kn.length) break
      let next = null
      for (let j = i + 1; j < all.length && j <= i + 64; j++) {
        const gap = all[j][0] - (all[j - 1][0] + all[j - 1][1].length)
        if (gap > 64) break
        const rest = kn.slice(p)
        if (rest.startsWith(all[j][1])) { next = j; break }
        if (all[j][1].startsWith(rest)) { next = j; break }
        // a run that continues the key partway: take what it offers
        let take = 0
        while (take < all[j][1].length && take < rest.length && all[j][1][take] === rest[take]) take++
        if (take >= 3) { next = j; break }
      }
      if (next === null) {
        // nothing continues it here; a run may also hold more than the key
        // part promises only at its start — stop.
        break
      }
      const rest = kn.slice(p)
      joined += all[next][1]
      if (all[next][1].startsWith(rest)) { p = kn.length; i = next; break }
      let take = 0
      while (take < all[next][1].length && take < rest.length && all[next][1][take] === rest[take]) take++
      if (!rest.startsWith(all[next][1])) p += take
      i = next
    }
    if (p >= need) {
      const last = all[i]
      out += text.slice(at, start) + "…"
      at = last[0] + last[1].length
      joined = ""
    }
  }
  return out ? out + text.slice(at) : text
}

// project maps a text onto a credential's alphabet and keeps each kept
// character's offset: `keep` tags a character the log takes as it is, `skip` a
// character that is dropped as a separator, and a fullwidth letter or a
// literal JSON escape is read as the character it stands for. A tab, a newline
// and a NUL are spaces (a token wrapped at one), like every other separator.
// The bound matches what can still reach a card or a committed line:
// scrubShapes slices to MAX_SCRUB_CHARS after the cut, and a cut only shifts
// content left, so a match past the doubled cap could never reach an output.
const PROJECT_REACH = MAX_SCRUB_CHARS * 2
const KEEP_LOG = /[A-Za-z0-9._-]/
const KEEP_STRICT = /[A-Za-z0-9_-]/
const SPACE_FOLD = /[\t\n\u000b\u000c\r]/g
const project = (text, strict = false) => {
  // (the slice first, then the fold, then the bound again: folding can shrink
  // a text but never grow one, and the slice keeps an 8 MB copy off the heap)
  const head = text.length > PROJECT_REACH * 2 ? text.slice(0, PROJECT_REACH * 2) : text
  const whole = head.replace(SPACE_FOLD, " ")
  const str = whole.length > PROJECT_REACH ? whole.slice(0, PROJECT_REACH) : whole
  const keep = strict === true ? KEEP_STRICT : strict instanceof RegExp ? strict : KEEP_LOG
  let flat = ""
  const at = []
  const end = []
  for (let i = 0; i < str.length; i++) {
    let unit = str[i]
    let j = i
    if (unit === "\\") {
      // a literal JSON escape the way flatten reads one (an ASCII \ in \\uXXXX)
      const m = /^\\+u([0-9a-fA-F]{4})/.exec(str.slice(i))
      if (m) {
        const n = parseInt(m[1], 16)
        if (n >= 0x20 && n <= 0x7e && n !== 0x5c && n !== 0x2f) {
          unit = String.fromCharCode(n)
          j = i + m[0].length - 1
        }
      }
    }
    if (j === i) {
      const cw = unit.charCodeAt(0)
      if (unit.length === 1 && cw >= 0xff01 && cw <= 0xff5e) unit = String.fromCharCode(cw - 0xfee0)
      else if (cw >= 0xd800 && cw <= 0xdbff && i + 1 < str.length) j = i + 1
    }
    if (keep.test(unit)) {
      flat += unit
      at.push(i)
      end.push(j)
    }
    i = j
  }
  return { flat, at, end }
}

// cutProjected cuts a key that is only contiguous once the text is projected:
// the message "…, eyJhbGci, OiJIUzI1…" holds the key's characters in order with
// commas between the pieces. The span cut in the original runs from the match's
// first kept character to its last, so the separators between the pieces go
// with them. A key shorter than a window is not worth cutting: no single piece
// of it is identifiable as credential material.
const cutProjected = (text, key) => {
  const flatKey = stripLog(key)
  if (!flatKey || flatKey.length < WINDOWS_OF) return text
  const { flat, at, end } = project(text)
  let out = ""
  let cut = 0
  let from = 0
  for (let hit = flat.indexOf(flatKey); hit !== -1; hit = flat.indexOf(flatKey, from)) {
    out += text.slice(cut, at[hit]) + "…"
    cut = end[hit + flatKey.length - 1] + 1
    from = hit + flatKey.length
  }
  return out ? out + text.slice(cut) : text
}
// cutSpread is cutProjected over the strict alphabet: the same span cut, for
// a key whose own characters were split by a dot or another alphabet
// character.
// SPREAD_OF is where a *partial* spread match starts to count: a match of
// fewer than SPREAD_OF key characters — dropping every dot from ordinary prose
// ("…tool v1.2…") leaves short runs of the key by chance, and cutting at 6 of
// 138 would blank half a sentence for nothing. A key shorter than this is
// still read (a password is eight characters, an SMS code six), but only a
// match of the whole key counts: "h.u.n.t.e.r.4.2" projects to exactly the
// password, while prose with dots does not spell it.
const SPREAD_OF = 12
const SPREAD_MIN = 6
// spreadOver is the cut both spreads make: a key read on a projected text.
const spreadOver = (text, flatKey, keep) => {
  if (!flatKey || flatKey.length < SPREAD_MIN) return text
  const need = Math.min(flatKey.length, Math.max(SPREAD_OF, Math.floor((flatKey.length * 2) / 3)))
  const { flat, at, end } = project(text, keep)
  let out = ""
  let cut = 0
  let from = 0
  for (let hit = flat.indexOf(flatKey); hit !== -1; hit = flat.indexOf(flatKey, from)) {
    if (hit + need <= flat.length) {
      out += text.slice(cut, at[hit]) + "…"
      cut = end[hit + flatKey.length - 1] + 1
    }
    from = hit + flatKey.length
  }
  return out ? out + text.slice(cut) : text
}
const cutSpread = (text, key) => spreadOver(text, stripStrict(key).replace(/ /g, ""), KEEP_STRICT)
// ALNUM_ONLY is the strict alphabet less its own punctuation: a key spelled
// "h_u_n_t_e_r_4_2" keeps its underscores in the projection above, so that
// projection cannot put the key back together. Letters and digits alone drop
// them from the text and the key alike; a key that legitimately holds one of
// them still matches, because both sides lose it.
const ALNUM_ONLY = /[A-Za-z0-9]/
const cutSpreadAlnum = (text, key) => spreadOver(text, stripStrict(key).replace(/[^A-Za-z0-9]/g, ""), ALNUM_ONLY)
// credentialSpan is a JWT seen only after the projection, for the paths that
// have no key to cut by (getAuth threw; --check prints an older token's
// record): find it in the projected text and say where it sits in the original,
// so the surrounding prose survives the cut.
const FLAT_JWT = /eyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{8,})(?:\.[A-Za-z0-9_-]{2,})?(?![A-Za-z0-9_-])/
const credentialSpan = (text) => {
  const { flat, at, end } = project(text)
  const m = FLAT_JWT.exec(flat)
  return m ? [at[m.index], end[m.index + m[0].length - 1] + 1] : null
}
// ENCODED_RUN is a run that may be carrying the key in an encoded form: 16
// base64 characters (12 bytes) or 32 hex characters (16 bytes) are long
// enough for a credential. The runs are read from the whole text, up to
// BASE64_CAP rather than one string tested against /^[A-Za-z0-9+/_-]+$/ —
// a value that mixes base64 with anything else (a "b64:" label, a fence
// character, a line break every 20 characters) is still a base64 payload.
// Base64 is decoded at three alignment offsets, so a run that starts a
// character or two off the encoder's boundary still yields the key; the hex
// spelling is read when no base64 reading carries it.
const BASE64_CAP = 64 * 1024
// ALNUM_RUN is a run of letters and digits: the carrier of an encoded key,
// in whatever shape the gateway wrote it (a label, a fence, a line break
// between the pieces of one encoding — the run is taken across those).
const ALNUM_RUN = /[A-Za-z0-9+/_-]{12,}/g
// BASE64_PHASE is the alphabet of one base64 phase: every third character of
// an encoding is one of sixteen values, and a separator or a label lands in a
// different phase. That is how one encoding cut with separators of its own is
// found without decoding at every offset (which was O(n²) on a long run).
const PHASE64 = new Map([
  [0, "AEIMQUYcgkosw048"],
  [1, "BFJNRVZdhlptx159"],
  [2, "CGKOSWaeimquy26-"],
])
const base64Phase = (run) => {
  // a run of sixteen any character in one phase: a long encoding that has a
  // label every few characters leaves such runs whatever the offset.
  for (const [phase, alphabet] of PHASE64) {
    let count = 0
    for (let i = phase; i < run.length; i += 3) if (alphabet.includes(run[i])) count++
    if (count >= 16) return true
  }
  return false
}
const HEX_PHASE = /^[0-9a-fA-F]+$/
const decodeHits = (latin, windows, strict) => {
  const flat = flatten(latin)
  return hasWindow(flat, windows) || hasRun(flat.replace(/[^A-Za-z0-9_-]/g, ""), strict)
}
// decodeCarries says a run, decoded as base64 (three alignments) or as hex,
// carries the key; the decoded text is looked for it in its flattened form on
// the two alphabets alike (a decoded copy carries the key with nothing folded
// into it — the plain reading keeps the dots between a JWT's segments).
const decodeCarries = (run, windows, strict) => {
  const body = run.replace(/-/g, "+").replace(/_/g, "/").replace(/\/+$/, "").replace(/=+$/, "")
  for (let o = 0; o < 3 && o < body.length; o++) {
    const part = body.slice(o, o + ((body.length - o) >> 2) * 4)
    if (decodeHits(Buffer.from(part, "base64").toString("latin1"), windows, strict)) return true
  }
  const hex = run.replace(/[^0-9a-fA-F]/g, "")
  if (hex.length % 2 === 0 && hex.length >= 32 && HEX_PHASE.test(hex)) {
    const latin = Buffer.from(hex, "hex").toString("latin1")
    if (hasWindow(flatten(latin), windows) || hasRun(flatten(latin).replace(/[^A-Za-z0-9_-]/g, ""), strict)) return true
  }
  return false
}
const base32Decode = (text) => {
  const A = "abcdefghijklmnopqrstuvwxyz234567"
  let bits = 0
  let acc = 0
  let out = ""
  for (const ch of text.toLowerCase().replace(/=+$/, "")) {
    const v = A.indexOf(ch)
    if (v < 0) return null
    acc = ((acc << 5) | v) & 0xffff
    bits += 5
    if (bits >= 8) {
      bits -= 8
      out += String.fromCharCode((acc >> bits) & 255)
    }
  }
  return out
}
// base32Encode is base32Decode's inverse: an encoded token split into pieces
// carries no run of the token itself, but it is the encoding's pieces, and
// that text can be followed through the fields as splitHits follows the
// token's (a piece split between two fields still lines up as one chunk).
const base32Encode = (text) => {
  const A = "abcdefghijklmnopqrstuvwxyz234567"
  let bits = 0
  let acc = 0
  let out = ""
  for (const ch of String(text)) {
    acc = ((acc << 8) | ch.charCodeAt(0)) & 0xffff
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += A[(acc >> bits) & 31]
    }
  }
  if (bits) out += A[(acc << (5 - bits)) & 31]
  return out
}
// percentEncode is a byte-per-byte %XX copy: the spelling a gateway writes
// instead of the token's characters, and the one splitIn can follow piece by
// piece the way it follows the token itself.
const percentEncode = (text) => [...Buffer.from(String(text), "latin1")].map((n) => `%${n.toString(16).padStart(2, "0")}`).join("")
export const base32Of = base32Encode
export const percentOf = percentEncode
// percentDecode reads every %XX as its byte; a text without one reads as
// itself. A raw byte outside UTF-8 reads as a space, as a fold would.
const percentDecode = (text) =>
  text.replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => Buffer.from(run.slice(1).split("%").join(""), "hex").toString("utf8").replace(/\ufffd/g, " "))
// unbase64 decodes a base64url or base64 text at three alignments, latin1:
// the token's characters are ASCII, and a decoded byte outside it is a
// character no window holds.
const unbase64 = (text) => {
  const body = String(text).trim().replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "")
  if (!/^[A-Za-z0-9+/]+$/.test(body) || body.length < 16) return []
  const out = []
  for (let o = 0; o < 3; o++) out.push(Buffer.from(body.slice(o, o + ((body.length - o) >> 2) * 4), "base64").toString("latin1"))
  return out
}
const unhex = (text) => {
  const hex = String(text).replace(/[^0-9a-fA-F]/g, "")
  return hex.length >= 32 && hex.length % 2 === 0 && HEX_PHASE.test(hex) ? Buffer.from(hex, "hex").toString("latin1") : null
}
// decodeAll says how much of a text is a spelling of the key: the text as it
// stands, and its base64, hex (a text of letters and digits only), base32 (a
// text of its alphabet only), percent-decoded and JSON-unescaped readings,
// each looked for with the key's windows. The length of the source is the
// answer when any reading carries the key — the caller cuts that much — and 0
// when none does. Cheap: a reading is tried only when the text wears that
// reading's marks.
const decodeAll = (text, readings, { hex = true, plain = true } = {}) => {
  const said = String(text ?? "")
  if (!said) return 0
  const forms = []
  const alpha = /^[A-Za-z0-9+/=_-]+$/
  if (alpha.test(said)) {
    forms.push(...unbase64(said))
    if (hex) {
      const h = unhex(said)
      if (h) forms.push(h)
    }
    if (/^[a-z2-7=]+$/i.test(said)) {
      const d = base32Decode(said)
      if (d) forms.push(d)
    }
  }
  if (/%[0-9a-fA-F]{2}/.test(said)) {
    const d = percentDecode(said)
    forms.push(d)
    if (alpha.test(d)) forms.push(...unbase64(d))
  }
  if (/\\+u[0-9a-fA-F]{4}/.test(said)) forms.push(unescapeJSON(said))
  // The text as it stands is evidence only where the caller does not already
  // ask the plain question itself (echoesKey): a run of the key's own
  // characters is a fragment, not an encoding of one.
  if (plain) forms.push(said)
  // a text holding none of the key's letters is no reading of it: a megabyte
  // of prose costs one scan for a character, not a flatten and two windows.
  const { chars } = readings
  for (const form of forms) {
    if (!form || !hasMark(form, chars)) continue
    if (decodeHits(form, readings.windows, readings.strict)) return said.length
    const flat = flatten(form).replace(/[^A-Za-z0-9._-]/g, "")
    if (flat.length > form.length && hasMark(flat, chars) && decodeHits(flat, readings.windows, readings.strict)) return said.length
  }
  return 0
}
const decodeOne = (run, readings) => {
  if (decodeAll(run, readings, { plain: false }) > 0) return true
  const { windows, strict, head, hexHead } = readings
  if (!head && !hexHead) return false
  const looks = (head && run.includes(head)) || (hexHead && /^[0-9a-fA-F]+$/.test(run) && run.includes(hexHead))
  if (!looks) return false
  if (decodeCarries(run, windows, strict)) return true
  for (let i = 1; i <= 6 && i + 12 < run.length; i++) {
    const part = run.slice(i)
    if (part.includes(head) || (hexHead && /^[0-9a-fA-F]+$/.test(part) && part.includes(hexHead))) {
      if (decodeCarries(part, windows, strict)) return true
    }
  }
  return false
}
// ENCODED_SEGMENT is a run of the base64url and base64 alphabets joined
// across separators, as long as a folded encoding can be: the generator reads
// a committed file that way. It needs two runs, so an ordinary sentence of
// words (one run, cut at its first space) is not reassembled.
// (a segment starts at a run's beginning or right after a separator, never
// inside one: a match attempt at every offset of a long run is what made
// this the slowest line in the pass)
const ENCODED_SEGMENT = {
  base64url: /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{1,80}(?:[\s]{1,4}[A-Za-z0-9_-]{1,80}){1,60}/g,
  base64: /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{1,80}(?:[\s]{1,4}[A-Za-z0-9+/]{1,80}){1,60}/g,
}
// UNETCHED says a joined run was no more than its runs: nothing to decode
// that a run on its own did not already offer.
const unetched = (joined) => !/[\s]/.test(joined)
// encodedHits says a text carries the key in an encoded form, whole or in
// pieces with a label between them: every run is tried as it stands, one to
// six characters in (a label in front), by phase, and past a digest pasted in
// front of it. A run folded with spaces (an encoding written twenty
// characters to a line) is decoded with the spaces taken out.
const decodedRuns = (text, readings) => {
  const { windows, strict, kn } = readings
  const scope = String(text ?? "").slice(0, BASE64_CAP)
  const hashes = new Set()
  const tried = (run) => decodeOne(run, readings)
  for (const m of scope.matchAll(ALNUM_RUN)) {
    const run = m[0]
    if (tried(run)) return true
    // (the hex reading of a phase-tagged run is the hex one: hex has 16
    // characters evenly spread, no phase)
    if (run.length > 2 * kn.length) hashes.add(run)
  }
  if (hashes.size) {
    const seen = new Set()
    for (const run of hashes)
      for (let o = kn.length; o + kn.length <= Math.min(run.length, BASE64_CAP); o++) {
        const key = run.slice(o, o + kn.length * 2)
        if (seen.has(key)) continue
        seen.add(key)
        if (decodeCarries(key, windows, strict)) return true
      }
  }
  // A run with the key's dots put back is still a whole run: the key's
  // segments are base64url, and a fold of the whole token has dots of its own.
  const dotted = scope.replace(/(?<=[A-Za-z0-9_-])[.]\s*(?=[A-Za-z0-9_-])/g, ".")
  if (dotted !== scope) for (const m of dotted.matchAll(ALNUM_RUN)) if (tried(m[0])) return true
  for (const re of Object.values(ENCODED_SEGMENT)) {
    for (const m of scope.matchAll(re)) {
      const joined = m[0].replace(/\s+/g, "")
      if (unetched(m[0]) || joined.length < 12) continue
      if (tried(joined)) return true
    }
  }
  // …and the spellings that are not base64 or hex at all: percent-encoded
  // bytes, base32, a JSON-escaped text. Read over the scope with its
  // separators taken out (a fold breaks a percent triplet too), then as it
  // stands.
  const squashed = scope.replace(/[\s\u0000-\u001f]+/g, "")
  const flat = squashed.replace(/[^%A-Za-z0-9+/=_-]/g, "")
  if (decodeAll(flat, readings, { plain: false, hex: false }) > 0 || decodeAll(squashed, readings, { plain: false, hex: false }) > 0) return true
  return false
}
const encodedHits = (text, readings) => decodedRuns(text, readings)
// encodedRun reports a run of letters and digits that decodes to the key: the
// generator's joined runs (pieces carried between labels) are not base64 as
// they stand, but they are once the labels go.
// spelledCarriesKey reports text that carries the key in a spelling the
// window scan cannot see — percent-encoded bytes, base32, base64, hex, a JSON
// escape — and not the text holding the key's characters as they are (that is
// echoesKey's question, and a fragment of the key is not a spelling of it).
export const spelledCarriesKey = (said, key) => {
  const readings = keyReadings(key)
  if (!readings.kn) return false
  const text = String(said ?? "").slice(0, BASE64_CAP)
  return decodeAll(text, readings, { plain: false }) > 0 || decodedRuns(text, readings)
}
export const encodedRun = (run, key) => {
  const readings = keyReadings(key)
  return Boolean(readings.kn) && decodedRuns(String(run ?? "").replace(/[^\sA-Za-z0-9+/_-]/g, ""), readings)
}
// keyReadings builds the derived views of one key: the flattened key, its
// windows, the strict window set, the encoding of its first three bytes and the
// characters it is made of. Every scrubber asks for these, and the scans are
// synchronous loops over vendor-controlled field counts — ten calls per catalog
// record, one per activity model id — so they are memoised.
//
// The memo is a single slot that lives for **one tick**. A module-level slot
// that survived the call kept the key itself (the digest was the box's label,
// not its contents), so a signed-in token outlived a logout for as long as the
// host process; that was removed on 2026-12-13. Rebuilding on every call then
// cost a card refresh 3-21x (measured: 10,400 rebuilds for one 20-activity
// answer, 523 ms instead of ~15 ms), so the memo came back scoped to the turn:
// queueMicrotask drops it as soon as the synchronous scan that built it has
// run, which is the lifetime it was ever needed for, and nothing outlives the
// call.
let readingsOf = { mark: "", value: null }
// readingsBuilt counts how many times the derived views were built, not how
// many times they were asked for. It is what the test reads: a scan of a
// thousand records asks ten thousand times and must build once, and a counter
// that only counted the calls could not tell the two apart.
let readingsBuilt = 0
const keyReadings = (key) => {
  const said = String(key ?? "")
  const mark = said ? createHash("sha256").update(said).digest("hex") : ""
  if (mark && readingsOf.mark === mark) return readingsOf.value
  const kn = flatten(said)
  const head = kn.slice(0, 3)
  const value = {
    kn,
    windows: windowsOf(kn),
    strict: strictOf(kn, WINDOWS_OF),
    // the encoding of the key's first three bytes: any encoding of the whole
    // key carries it, and a string that carries neither is not one
    head: head ? Buffer.from(head, "latin1").toString("base64").slice(0, 4) : "",
    hexHead: head ? Buffer.from(head, "latin1").toString("hex") : "",
    flatWindows: windowsFlat(kn.replace(/ /g, "")),
    // the characters the key is made of: a decoded form holding none of them
    // is no reading of this key (decodeAll's first, cheapest question).
    chars: new Set(kn.replace(/ /g, "")),
  }
  readingsBuilt += 1
  if (mark) {
    readingsOf = { mark, value }
    // Dropped at the end of this turn: the scan that needed it has finished by
    // then, and the key material does not outlive the call.
    queueMicrotask(() => {
      if (readingsOf.value === value) readingsOf = { mark: "", value: null }
    })
  }
  return value
}
// decodedCarriesKey reports text whose base64 or hex decoding carries the key:
// a gateway can encode the token before echoing it, and neither the fold walk
// nor the shape pass can see the credential inside the encoded form.
export const decodedCarriesKey = (said, key) => {
  const readings = keyReadings(key)
  return Boolean(readings.kn) && encodedHits(said, readings)
}
// encodedCarries is the encoded-form question over a string short enough to
// be a vendor field: at most 2,000 characters are read. A model name, an id
// and a card message are far shorter; an 8 KB blob costs a decode per run,
// and the paths that judge a whole answer (the generator, --check) use
// hexCarriesKey and decodedCarriesKey on the reassembled text instead.
const ENCODED_FIELD = 2000
const encodedCarries = (said, key) => {
  const text = String(said ?? "")
  if (text.length > ENCODED_FIELD) return false
  return encodedHits(text, keyReadings(key))
}
// hexCarriesKey reports text that carries the key spelled in hexadecimal: a
// gateway can spell the token in hex (its base64 is not, as a whole, a valid
// JWT, so the shape rules see nothing). The decoded run is taken with its
// separators dropped, so a fold or a label does not hide it.
export const hexCarriesKey = (said, key) => {
  const readings = keyReadings(key)
  const { kn, windows, strict } = readings
  if (!kn) return false
  const text = String(said ?? "").slice(0, BASE64_CAP)
  if (encodedHits(text, readings)) return true
  const hex = text.replace(/[^0-9a-fA-F]/g, "")
  if (hex.length < 32 || hex.length % 2) return false
  const latin = Buffer.from(hex, "hex").toString("latin1")
  return hasWindow(flatten(latin), windows) || hasRun(flatten(latin).replace(/[^A-Za-z0-9_-]/g, ""), strict)
}
// cutEncoded is decodedCarriesKey's cut: each run whose decoding carries the
// key becomes "…", the prose around it kept. A run is a candidate by its
// shape first (base64 has a sixteen-character run in one of three phases; hex
// has one long enough to hold the key doubled), so an ordinary sentence is
// not decoded.
// ENTITY_RUN is a run of numeric character references, the spelling a
// sentence picks up when something on the way rewrote it as HTML. The window
// rules cannot see through it: `&#115;&#104;…` states the credential without
// ever containing it, so the login line's literal scrub let the password
// through and this one would let a token through (2026-12-02 review).
const ENTITY_RUN = /(?:&#(?:[xX][0-9a-fA-F]{1,6}|[0-9]{1,7});)+/g
const entityReading = (run) =>
  run.replace(/&#(?:[xX]([0-9a-fA-F]{1,6})|([0-9]{1,7}));/g, (m, hex, dec) => {
    const cp = parseInt(hex ?? dec, hex ? 16 : 10)
    if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return "\u0000"
    try {
      return String.fromCodePoint(cp)
    } catch {
      return "\u0000"
    }
  })

const cutEncoded = (text, key, cap = MAX_SCRUB_CHARS) => {
  const readings = keyReadings(key)
  const { kn, windows, strict } = readings
  if (!kn || typeof text !== "string") return text
  const scope = text.length > cap ? text.slice(0, cap + 1) : text
  const spans = []
  const holds = (a, b) => spans.some(([x, y]) => a < y && x < b)
  for (const m of scope.matchAll(ALNUM_RUN)) {
    const run = m[0]
    const candidate = base64Phase(run) || (HEX_PHASE.test(run) && run.length >= 2 * kn.length)
    if (!candidate || !decodeCarries(run, windows, strict)) continue
    // a base64 encoding can end in one or two `=` that the run's alphabet does
    // not hold: they are part of the mark, and leaving them behind left
    // 「…==」 on the card the stage exists to clean (2026-12-22 re-review)
    let end = m.index + run.length
    for (let pad = 0; pad < 2 && scope[end] === "="; pad += 1) end += 1
    spans.push([m.index, end])
  }
  // a folded or labelled encoding: the runs with the separators between them
  // taken out are the encoding, and the whole span goes.
  for (const re of Object.values(ENCODED_SEGMENT)) {
    for (const m of scope.matchAll(re)) {
      const a = m.index
      const b = a + m[0].length
      if (holds(a, b)) continue
      const joined = m[0].replace(/\s+/g, "")
      if (unetched(m[0]) || joined.length < 12) continue
      if (decodeOne(joined, readings)) {
        // A segment that stops inside the run it found leaves the run's tail
        // on the card: the match began at a label-like prefix and ended before
        // the encoding did, and 「…SmxMV0o1ZEdWeg==」 is the signature's own
        // last bytes (2026-12-22 re-review). The confirmed run goes to its end.
        let end = b
        while (end < scope.length && end - b < cap && /[A-Za-z0-9+/=_-]/.test(scope[end])) end += 1
        spans.push([a, end])
      }
    }
  }
  // and the character-reference spelling, decoded run by run: a run whose
  // text carries a window of the key is that key, and the run goes.
  for (const m of scope.matchAll(ENTITY_RUN)) {
    const a = m.index
    const b = a + m[0].length
    if (holds(a, b)) continue
    const decoded = entityReading(m[0])
    if (decoded.length < WINDOWS_OF) continue
    // windowsOf answers a Set, and a Set has no some(): the loop is the
    // question "does this run carry any window of the key".
    let carried = false
    for (const w of windows) {
      if (decoded.includes(w)) {
        carried = true
        break
      }
    }
    if (!carried) continue
    spans.push([a, b])
  }
  // a percent-encoded or base32 copy with its separators between: the runs
  // of the spellings that are not base64 or hex, with the separators taken
  // out, are the encoding, and the span from its first to its last run goes
  // whole.
  const pieces = []
  for (const m of scope.matchAll(/%(?:[0-9a-fA-F]{2})|[A-Za-z2-7]{16,}/g)) pieces.push([m.index, m.index + m[0].length])
  const merged = []
  for (const [a, b] of pieces) {
    const last = merged[merged.length - 1]
    if (last && a - last[1] <= LABEL_CHARS) last[1] = b
    else merged.push([a, b])
  }
  for (const [a, b0] of merged) {
    // the tail a writer left literal (a percent copy's last characters are
    // often written as themselves) belongs to the same span, and so does a
    // base64 padding: 「…==」 is the tail of the encoding this stage found, not
    // a mark of its own (2026-12-22 re-review)
    let b = b0
    while (b < scope.length && /[A-Za-z0-9%=]/.test(scope[b])) b++
    if (holds(a, b) || b - a < 12) continue
    if (decodeAll(scope.slice(a, b).replace(/[\s\u0000-\u001f]+/g, ""), readings, { plain: false, hex: false }) > 0) spans.push([a, b])
  }
  if (!spans.length) return text
  spans.sort((x, y) => x[0] - y[0])
  let out = ""
  let at = 0
  for (const [a, b] of spans) {
    if (a < at) continue
    out += scope.slice(at, a) + "…"
    at = b
  }
  return out + text.slice(at)
}

// scrubLine is said as one line with no credential in it: the key itself
// where it is known, then anything credential-shaped where it is not (a
// getAuth that threw leaves no key to cut by). A token a server spliced a
// space or newline into is still cut — jwtShape lets whitespace fall anywhere
// inside a segment, and every Codar token is a JWT. Only the first
// MAX_SCRUB_CHARS characters are cleaned (see the constant); nothing past
// them could reach a card or a log line, and cleaning them would cost
// seconds on a multi-megabyte sentence. The key is cut over the whole string
// first, so a token the vendor split around the boundary is still removed
// where its parts are.
// foldedText turns the spellings a secret can be hidden in back into text:
// numeric character references (&#115; and &#x73;) and percent escapes. A
// vendor refusal that quotes the password back is scrubbed literally, and
// `&#115;&#104;&#111;&#114;&#116;` spells it without ever containing it —
// visibly restored on the card, and recoverable from what the host keeps
// (2026-12-02 review). Only used to ask "does this say the secret", never to
// replace the text that is shown.
const foldedText = (said) => {
  let out = String(said ?? "")
  out = out.replace(/&#(x?)([0-9a-f]+);/gi, (m, hex, digits) => {
    const cp = parseInt(digits, hex ? 16 : 10)
    if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return m
    try {
      return String.fromCodePoint(cp)
    } catch {
      return m
    }
  })
  // the same characters as percent escapes, folded to text; a malformed run
  // throws, and a refusal is not worth failing over
  try {
    if (/%[0-9a-f]{2}/i.test(out)) out = decodeURIComponent(out)
  } catch {
    /* keep the character-reference pass */
  }
  return out
}

// hidesSecret says whether `said` states `secret`, either literally or in a
// spelling foldedText restores.
export const hidesSecret = (said, secret) => {
  const key = String(secret ?? "")
  if (!key) return false
  const text = String(said ?? "")
  return text.includes(key) || foldedText(text).includes(key)
}

// The key is optional: scrub itself calls scrubLine with `String(token ?? "")`,
// and the sign-in page's listen-failure path calls it with no key at all — where
// `key.length` threw a TypeError and destroyed the one sentence that said why
// the page did not open (2026-12-12 review). An absent key means "nothing to
// cut", which is what every branch below already does with an empty one.
export const scrubLine = (said, key = "") => scrubShapes(said, key)
  .replace(/\s{2,}/g, " ")
  .trim()

// scrubShapes is the shape rules alone (see scrubLine): a credential quoted
// back is cut, but the surrounding layout — runs of spaces, a line's leading
// detail — is left as written. Used where the reader compares or aligns the
// line (catalog.mjs's --check prints the old record), not where a card shows
// it. Folding runs of spaces (scrubLine) is what puts a whitespace-split
// token back together for the shape rules; a caller that has already turned
// the separators into spaces does not need it, and one that keeps the layout
// cannot have it.
// skModelish says an sk-/pk-/rk- run reads as a model's name and not a
// secret: lower-case words joined by hyphens ("sk-whisper-large-v3",
// "sk-swedish-translation-8b"), while a key's body is a random run — mixed
// case, or no hyphenation at all ("sk-proj-Ab3…", "sk-live-0123…",
// "sk-abcdefghijklmnopqrstuvwx").
const skModelish = (run) =>
  /^(?:sk|pk|rk)-(?:[a-z0-9]+-)+[a-z0-9]+$/.test(run) && run.split("-").every((part) => part.length <= 12)
// wordish says a run reads as words, the way a model identifier does: three
// or more words of letters on average a few letters long, however the vendor
// joins them (camelCase, hyphens, digits between). A secret's run does not
// spell words — cobbling "Qz7vc4ndj2m8p1r6s9t3u5w0xe" out of stray letter
// pairs is not one.
const wordish = (run) => {
  const said = String(run)
  if (/[_]/.test(said) || /^[A-Z0-9]+$/.test(said)) return false
  // hyphenated words: "claude-sonnet-4-5-20250929" is three or more segments
  if (/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+){2,}$/.test(said) && said.split("-").filter((x) => /[A-Za-z]/.test(x)).length >= 2) return true
  // camelCase words: three or more, a few letters each
  const words = said.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])/g) ?? []
  if (words.length < 3) return false
  const letters = words.reduce((n, w) => n + w.length, 0)
  return letters / words.length >= 3
}
// `limit` is how much of the answer the pass is allowed to read. Every line-wise road
// keeps MAX_SCRUB_CHARS, because a card shows 120 characters and an 8 MB word should not
// be measured twice; the one road that *rewrites* a whole body hands back a bigger reach
// instead of truncating (see MAX_REFUSAL_BODY), because a window cut and re-joined puts
// back together a token the pass never saw whole (2027-01-01 review).
export const scrubShapes = (said, key = "", limit = MAX_SCRUB_CHARS) => {
  const raw = typeof said === "string" ? said : ""
  // A JWT whose characters are interleaved with separators (one zero-width
  // mark between every character, a space or a comma every few) defeats both
  // cutKey's walk (separators it does not enumerate) and the shape pass (which
  // reads the literal text). When the key is known, cutKey's projection cuts
  // it; when it is not — getAuth threw, --check prints another token's old
  // record — project the text and cut the span the JWT sits in, so the prose
  // around it survives. The span is read off the string it is cut from, below:
  // cutEncoded shortens that text (every encoded run becomes an ellipsis), so
  // indices taken from the raw answer landed early or late by however much the
  // folding removed — "ZXlJ… eyJ…" came out "…== ……" with the mark's own
  // padding left on the card (2026-12-22 review).
  // An encoded spelling the key's own characters do not show: a base64 (or
  // hex) copy of the token, whole or folded over lines. It is not a JWT in
  // the text, so the shapes below cannot see it; the decoded text is the
  // key. Same on the keyless path, where the shape of the encoding is the
  // only evidence (a JWT's own base64 always starts "ZXlJ").
  // (the encoded stage reads at most SCRUB_REACH characters, as the shape
  // rules below do: nothing past them can reach the card this line is cut
  // for, and an 8 MB word is not measured twice for it)
  const reach = raw.length > limit ? raw.slice(0, limit + 1) : raw
  // (cutKey reads the key's encoded forms itself; this stage is for the
  // keyless path, where there is no key to cut by)
  const encodedText = key ? raw : cutEncoded(reach, KNOWN_JWT)
  // cutKey walks the whole string, and it used to be handed the whole answer:
  // an 8 MiB body cost 28 ms for a line the card cuts to 400 characters. The
  // window is the same one the shape rules below use, plus room for the key's
  // own encoded forms (they are longer than the key).
  const window = raw.length > limit + key.length * 2 ? raw.slice(0, limit + key.length * 2) : raw
  const source = encodedText !== raw ? encodedText : window
  const span = key ? null : credentialSpan(source)
  const text = span ? source.slice(0, span[0]) + "…" + source.slice(span[1]) : cutKey(source, key)
  // Two more things a gateway repeats back without thinking, neither of them a credential so
  // nothing above touches them: the SMS endpoints' sentences name the phone number, and a
  // rewritten body can carry an identity number. Keep enough to say which number the sentence
  // means, hide the rest (2026-12-31 review, measured with 「已发短信到 13812345678（身份证
  // 11010119900307123X）」 reaching the card whole).
  const masked = text
    .replace(/\b1[3-9]\d{9}\b/g, (d) => `${d.slice(0, 3)}****${d.slice(-4)}`)
    .replace(/\b\d{17}[\dXx]\b/g, (d) => `${d.slice(0, 2)}***********${d.slice(-4)}`)
    .replace(/\b\d{15}\b/g, (d) => `${d.slice(0, 2)}********${d.slice(-3)}`)
  return masked.slice(0, limit)
    .replace(controlChars, " ")
    // Every invisible separator becomes a space before the shape pass: the
    // shapes allow \s between segments, and a server can fold with a
    // character \s does not match (U+180E, a combining enclosing mark
    // such as U+20DD) — the token would then pass through whole. Folding runs
    // of spaces at the end puts the pieces back together.
    .replace(INVISIBLE_BETWEEN, " ")
    .replace(jwtShape, "…")
    // A JWT spelled with a separator *inside* its alphabet — a dot after
    // every character, every other character taken — is one contiguous run
    // of [A-Za-z0-9_-] once the dots go, and the shape rules above see
    // neither. Cut that span whole; a prose sentence loses its dots and is
    // measured. Groups of one or two characters both count: "ey.Jh.bG…" is
    // the same spelling as "e.y.J.h…", and one-character groups alone left
    // the wider form readable. Sixteen groups is far past any sentence, a
    // version list or an abbreviation this pass meets.
    .replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{1,2}(?:[.]{1,2}[A-Za-z0-9_-]{1,2}){15,}(?![A-Za-z0-9_-])/g, "…")
    // The same JWT in fullwidth letters: nothing in it is ASCII, so the
    // shapes see a word; folded, it is the eyJ shape or the long segment
    // above. Read on the folded copy, with its own alphabet mapped back.
    .replace(/[\uff21-\uff3a\uff41-\uff5a\uff10-\uff19\uff0e\uff3f\uff0d][\uff01-\uff5e]+/gu, (w) => {
      const a = [...w].map(fullwidthASCII).join("")
      return /eyJ|(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{24,}(?![A-Za-z0-9_-])/.test(a) ? "…" : w
    })
    // A hex spelling: 32+ hexadecimal characters decode to a credential. A
    // digest is introduced by its label ("sha256 9f86…", sha-256:, md5),
    // which stays readable; a bare run of 64+ is not one.
    .replace(/(?<![0-9A-Za-z])(?<!(?:sha-?1|sha-?256|sha-?512|md5|hash) )(?<!(?:sha-?1|sha-?256|sha-?512|md5|hash):)(?<!(?:sha-?1|sha-?256|sha-?512|md5|hash): )0x?[0-9a-fA-F]{64,}(?![0-9A-Za-z])/g, "…")
    // A non-JWT credential a server may quote back is cut by what it is, not
    // by a guess that swallows ordinary words: `sk-`/`pk-`/`rk-` keys (a
    // hyphen or underscore is required, so "skateboarding" survives),
    // `api_key=…`/`secret_key: …` assignments, a long Bearer token (20+ so
    // "Bearer authentication" survives), and a long mixed token such as
    // `codar_access_…` (24+ characters carrying both a digit and a letter;
    // hyphenated English without digits, like
    // "secretary-general-of-the-united-nations", is left alone). A run of hex
    // is a token too, unless a digest label introduces it: "sha256 9f86…" is
    // a diagnostic, and redacting every hash makes a fault report unreadable
    // while a bare hex key is still a key. Two fixed-length lookbehinds, not
    // one variable-length one: the latter is ~400× slower per match attempt
    // and turned an 8 KB line of control characters into half a second.
    .replace(SK_SHAPE_RE, (run) => (skModelish(run) ? run : "…"))
    .replace(ASSIGN_SHAPE_RE, "…")
    .replace(BEARER_SHAPE_RE, "Bearer …")
    // the issuer-named keys, from the one list above: a card sentence that quotes them is
    // the same leak as one that quotes an `sk-` key (2027-01-01 review)
    .replace(ISSUER_KEYS_RE, "…")
    .replace(/(?<![\w-])(?<!(?:sha-?1|sha-?256|sha-?512|md5|hash) )(?<!(?:sha-?1|sha-?256|sha-?512|md5|hash):)(?<!(?:sha-?1|sha-?256|sha-?512|md5|hash): )(?=[A-Za-z0-9_-]{24,}={0,2}(?![\w-]))(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}(?:={1,2})?(?![\w-])/gi, (run) =>
      // a model identifier of the vendor's reads as words ("claude-sonnet-4-5-20250929",
      // "DeepSeekR1DistillQwen32BInstruct", "LongCamelCaseModelIdentifierV2")
      // and is left readable; a secret's name does not (an underscore, all
      // capitals, or word boundaries that spell gibberish). A base64 padding
      // rides with the run it belongs to: leaving it behind printed 「…==」 for
      // a run this rule is what removed (2026-12-22 re-review).
      wordish(run.replace(/=+$/, "")) ? run : "…"
    )
    // a bare run of 32+ hexadecimal characters is 16 bytes of a credential;
    // a digest is introduced by its label, as above.
    .replace(/(?<![0-9A-Za-z])(?<!(?:sha-?1|sha-?256|sha-?512|md5|hash) )(?<!(?:sha-?1|sha-?256|sha-?512|md5|hash):)(?<!(?:sha-?1|sha-?256|sha-?512|md5|hash): )0x?[0-9a-fA-F]{32,}(?![0-9A-Za-z])/g, "…")
}

// signMessage says what the check-in answered, in the user's words, with the
// token scrubbed: a server that quotes the credential back would otherwise
// put it on the card and in magpie's log. The token itself is cut where it
// is known; a credential-shaped string is cut by its shape, which covers the
// path where the sign-in threw and there is no token to cut by. The cut is by
// code point (see cut): a message full of emoji does not end in half of one.
// echoesKey says a string carries a run of the key, whether the run sits
// contiguous or has separators folded between its characters (windowsOf's
// flattened form). cutKey cuts the whole key; a vendor that splits the token
// across fields leaves no whole copy, but each piece is still a long run of
// the credential, and a reader who puts the fields back together has it.
// Eight characters of base64url are far above chance in ordinary text (64^8),
// so a hit is a fragment worth removing rather than a coincidence. Used where
// vendor strings are handed on without a card's cut: model names and ids in
// catalogOf, and the activity names the usage card joins.
// A split leaves the key in pieces of w characters, each wrapped in a label
// of its own: the characters a reader sees, in order, spell the key again —
// piece, label, piece, label — even though no piece is a window and no field
// holds more than w characters. splitHits follows the pieces through the text
// at every width from 1 to the square root of the key's length (a wider piece
// than that could not leave four pieces between labels). LABEL_CHARS is the
// longest run between two pieces a split of the vertex's own record can have:
// a label on both sides plus the separator between records, with room for a
// vendor's own padding.
const LABEL_CHARS = 40
// SPLIT_REACH is how much of a text splitAcross reads. A list of pieces is
// as long as the key plus a label per piece — a couple of kilobytes — and a
// field is served cut to MAX_SCRUB_CHARS and the card's 120 characters.
const SPLIT_REACH = 16 * 1024
// FIELD_REACH is how much of one vendor string the catalog's checks read: a
// served field is cut to 120 characters (cleanText), so a credential starting
// past this cannot reach the host; a megabyte-long name walked a dozen times
// over is a hook past its budget instead.
const FIELD_REACH = 512
// OPENING_CHARS is how much of the key (or of an encoding of it) a list has
// to hold before the split walk is worth running: a split writes its first
// piece first, and an ordinary name or sentence does not open with the key's
// characters.
const OPENING_CHARS = 6

// credentialSpellings is every way a vendor answer may write the account's key
// when it echoes it: its own characters, a base32 copy, a `%XX` copy, and the
// two base codings and hex a gateway or a log may carry instead. The split
// detectors below and the catalog's cheap opening gate all read this one list,
// because the same question answered by two lists is how a base64 split walked
// past a detector that already handled base32 and percent (2026-12-12 review:
// thirty six-character chunks of `base64(token)` served as model ids, and the
// pieces reassembled into the whole token on the card and in the model table).
const credentialSpellings = (kn) => {
  const text = String(kn ?? "")
  return [
    text,
    base32Encode(text),
    percentEncode(text),
    Buffer.from(text, "latin1").toString("base64"),
    Buffer.from(text, "latin1").toString("base64url"),
    Buffer.from(text, "latin1").toString("hex"),
  ].filter((spelling) => spelling !== "")
}
// splitHits asks whether the key is the pieces the text spells, piece after
// piece: the first piece appears, and every next piece appears after it
// within LABEL_CHARS characters — a split writes each piece as a field of its
// own, a short label between. Prose does not spell a key that way; each
// lookup moves forward only, so the walk is linear in the text.
const splitHits = (text, key, w) => {
  const first = key.slice(0, w)
  let from = text.indexOf(first)
  while (from >= 0) {
    let end = from + w
    let k = w
    for (; k < key.length; k += w) {
      const at = text.indexOf(key.slice(k, k + w), end)
      if (at < 0 || at - end > LABEL_CHARS) break
      end = at + w
    }
    if (k >= key.length) return true
    from = text.indexOf(first, from + 1)
  }
  return false
}
// spelledForms says the texts as the encodings they may be: each as it stands
// (when asked), percent-decoded, JSON-unescaped, hex-decoded and base32-decoded
// (a complete text of one alphabet, a text with folds and labels taken out, and
// the text with everything but that alphabet taken out — so a sequence of
// short pieces, each with a label of its own, still reads as the encoding
// again). splitOf reads every one of them: a split of an encoded token is a
// split of the encoding, and the pieces only read as one after decoding.
const ENCODED_ALPHABET = { hex: /[0-9A-Za-z]/, b32: /[A-Za-z2-7]/ }
const decodedForm = (text, kind) => {
  // the pieces of a split sit at the opening of the fields they were written
  // into; a megabyte decode buys nothing the first 256 KiB does not show.
  const said = String(text).slice(0, 256 * 1024)
  if (kind === "hex") {
    const hex = said.replace(/[^0-9a-fA-F]/g, "")
    return hex.length % 2 === 0 && hex.length >= 32 && HEX_PHASE.test(hex) ? Buffer.from(hex, "hex").toString("latin1") : null
  }
  const out = base32Decode(said)
  return out === null ? null : out
}
const spelledForms = (plain, { plain: keep = true } = {}) => {
  const forms = keep ? [plain] : []
  if (/%[0-9a-fA-F]{2}/.test(plain)) {
    forms.push(percentDecode(plain))
    // the same text with the separators between pieces taken out: a `%XX`
    // triple a field boundary cut in half ("%4", "a%68") lines up again.
    const glued = plain.replace(/[^A-Za-z0-9%]+/g, "").replace(/%(?![0-9a-fA-F]{2})/g, "")
    if (glued !== plain && /%[0-9a-fA-F]{2}/.test(glued)) {
      forms.push(percentDecode(glued))
      // a piece can open with half of a triple ("%4a" + "%494f"): the text
      // with its opening character taken out lines up from there.
      forms.push(percentDecode(glued.slice(1)))
    }
  }
  if (/\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2}/.test(plain)) forms.push(unescapeJSON(plain))
  for (const [kind, marks] of Object.entries(ENCODED_ALPHABET)) {
    const joined = plain.replace(/[^A-Za-z0-9]/g, "")
    const picked = plain.replace(new RegExp(`[^${kind === "hex" ? "0-9A-Fa-f" : "A-Za-z2-7"}]+`, "g"), "")
    for (const text of marks.test(joined) ? [joined, picked] : []) {
      if (text.length < 16) continue
      const out = decodedForm(text, kind)
      if (out && !forms.includes(out)) forms.push(out)
    }
  }
  return forms
}
// spelledCarriesAcross answers for a text that is only the pieces: the token,
// or the token split across the fields (splitAcross), is in one of the text's
// spellings.
export const spelledCarriesAcross = (said, key, reach = SPLIT_REACH) => {
  const kn = String(key ?? "").replace(/[^A-Za-z0-9._-]/g, "")
  if (!kn) return false
  const plain = String(said ?? "").replace(/[^\x20-\x7e]+/g, " ")
  return spelledForms(plain).some((form) => {
    const flat = flatten(form)
    return hasWindow(flat, keyReadings(key).windows) || (kn.length >= 30 && splitIn(flat, kn, reach))
  })
}
const splitOf = (said, key, reach = SPLIT_REACH) => {
  const kn = key.replace(/[^A-Za-z0-9._-]/g, "")
  if (kn.length < 30) return false
  // The walk reads only `reach` characters (splitIn), and the spellings below
  // are folded character by character, so the text is cut to that reach first:
  // a multi-megabyte field of newlines paid four global regexes over bytes the
  // walk never reached, seconds inside a hook. The margin keeps a `%` triple
  // that straddles the cut whole.
  const source = (Array.isArray(said) ? said.join(" ") : String(said ?? "")).slice(0, reach + 64)
  // a percent copy read with its joiners taken out ("%6 5%79"): the
  // spelling's chunks line up again as they were written.
  const plain = source.replace(/ (?=%[0-9a-fA-F])|(?<=%[0-9a-fA-F]) /g, "")
    .replace(FULLWIDTH, fullwidthASCII)
    .replace(controlChars, " ")
    .replace(/[^\x20-\x7e]+/g, " ")
  return splitIn(plain, kn, reach)
}
// splitFields asks the same question field by field: a split writes one piece
// into each field, and the vendor may pad it — a label before it, prose after
// it — so the pieces are not a short walk apart in one joined text. Each field
// contributes its longest run that continues the spelling, in order; a block
// of two or more is the piece itself, and a block of one is a piece too when
// the fields spell the whole key in order (a split one character per field is
// still the key, and it was the one split this walk did not see). The whole
// spelling must be consumed before this answers yes, and a key is at least 30
// characters (above), so a row of ordinary names spelling it by accident is
// not a case worth a leak. Reads what splitAcross cannot: pieces with prose
// between them.
export const splitFields = (heads, key) => {
  const kn = String(key ?? "").replace(/[^A-Za-z0-9._-]/g, "")
  if (kn.length < 30) return false
  const spellings = credentialSpellings(kn)
  const read = (h) => String(h ?? "").slice(0, FIELD_REACH).replace(/[^A-Za-z0-9%+/=._-]+/g, " ")
  for (const spelling of spellings) {
    let pos = 0
    for (const head of heads) {
      const text = read(head)
      let best = pos
      for (let from = text.indexOf(spelling[pos]); from >= 0; from = text.indexOf(spelling[pos], from + 1)) {
        let i = from
        let p = pos
        while (i < text.length && p < spelling.length && text[i] === spelling[p]) {
          i++
          p++
        }
        if (p > best) best = p
        if (best === spelling.length) return true
      }
      if (best > pos) pos = best
    }
    if (pos >= spelling.length) return true
  }
  return false
}
// splitIn asks whether the key is the pieces the text spells: every width up
// to the square root of its length. The pieces spell the key's own characters
// or an encoding of them — base32, or `%XX` bytes — and chunks cut from
// either encoding are still chunks of the spelling, whatever labels sit
// between them.
const splitIn = (said, kn, reach = SPLIT_REACH) => {
  // the `%` of a percent copy is one of a piece's characters, not a label
  const text = String(said).slice(0, reach).replace(/[^A-Za-z0-9%+/=._-]+/g, " ")
  // every spelling a split can write the token in (credentialSpellings).
  // Pieces cut out of an encoding are still exact chunks of it, and the walk
  // finds them through the labels between them — a `%XX` triple a piece
  // boundary cut in half is just two chunks of the spelling.
  const spellings = credentialSpellings(kn)
  for (let w = 1; w * w <= kn.length + 1; w++) if (spellings.some((spelling) => splitHits(text, spelling, w))) return true
  return false
}

export const splitAcross = (said, key, reach) => splitOf(said, key, reach)
// echoesKey says a vendor string carries a run of the account's key,
// contiguous or folded. A record is judged alone first, then every record's
// answer together (echoesIn): a key split into pieces narrower than a window
// leaves no record carrying a run, but the pieces are the key.
// windowsFlat joins the key's six-character windows over its letters, digits,
// dots, underscores and dashes (no space: a fold is a run break). Kept beside
// the key, so the list a hook reads it against does not rebuild them.
const windowsFlat = (kn) => {
  const set = new Set()
  for (let i = 0; i + WINDOWS_OF <= kn.length; i++) set.add(kn.slice(i, i + WINDOWS_OF))
  return set
}
export const echoesKey = (text, key) => {
  const k = String(key ?? "")
  if (!k) return false
  // the log form folds a fullwidth letter and reads a JSON escape as the
  // character it stands for, so a key written that way still has its runs.
  // stripLog runs a global regex (see cleanText's note): on a multi-megabyte
  // vendor field it stalled a hook for seconds, so only the prefix a card
  // could show is read — a contiguous copy is still cut from the whole string
  // by cutKey where the caller asks.
  const said = String(text ?? "")
  const reach = said.length > MAX_SCRUB_CHARS ? said.slice(0, MAX_SCRUB_CHARS) : said
  return echoesFlat(stripLog(reach), k)
}
// echoesFlat is echoesKey for a text already in its log form.
// runMatcher answers "does this field carry a run of the key" for a long list
// of vendor fields. It is echoesFlat's question on the plain form: an ASCII
// field cannot hide a window in escapes or fullwidth characters that a folding
// pass would recover, so the folding is skipped for those and run only for a
// field that shows a backslash or a byte outside printable ASCII. The general
// reader costs 0.5 ms per field (measured 2026-12-14: 1018 ms for the 2048 ids
// one card refresh may scan), and the same number of plain substring tests
// costs 10 ms (2026-12-13 performance review).
export const runMatcher = (key) => {
  const list = [...keyReadings(key).windows]
  if (!list.length) return () => false
  // The same bound echoesKey keeps (its comment names the stall this is): only
  // the prefix a card could show is read, not the whole field. A 4 MB field of
  // newlines cost 1.7 s through the old matcher while the general reader cost
  // 1 ms on the same text, and one activity answer carries a list of them
  // (measured 2026-12-22: 3.6 s inside the usage hook). Nothing past the prefix
  // reaches a reader: cleanText, which is what the card draws an id through,
  // slices the field to this same bound and then cuts it to 120 characters.
  return (text) => {
    const said = String(text ?? "")
    const reach = said.length > MAX_SCRUB_CHARS ? said.slice(0, MAX_SCRUB_CHARS) : said
    for (const w of list) if (reach.includes(w)) return true
    if (!/[^\x20-\x7e]|\\/.test(reach)) return false
    return echoesFlat(stripLog(reach), key)
  }
}

const echoesFlat = (flat, key) => {
  if (flat.length < WINDOWS_OF) return false
  const { flatWindows } = keyReadings(key)
  for (let i = 0; i + WINDOWS_OF <= flat.length; i++) if (flatWindows.has(flat.slice(i, i + WINDOWS_OF))) return true
  return false
}
// shapeOnly says the shape rules would change a string: another provider's
// credential (`sk-…`, a Bearer token), a JWT of an earlier sign-in, a
// credential folded with a punctuation the key's cuts do not walk. A vendor
// field the shape rules change is not one this plugin passes on — for the
// paths that know the current key and can tell a cut from prose.
//
// The string is read through the same cap scrubShapes reads (MAX_SCRUB_CHARS):
// compared whole, any field longer than the cap looked changed by the
// truncation alone, and an 8 KB name of plain letters read as a credential.
const shapeOnly = (said, key) => {
  if (!key) return false
  const text = String(said ?? "")
  const reach = text.length > MAX_SCRUB_CHARS ? text.slice(0, MAX_SCRUB_CHARS) : text
  return scrubShapes(reach, key) !== reach
}

// echoesMemo remembers a result by a digest of the key and the fields it was
// asked about. The host draws the provider list repeatedly and the same
// catalog names are scanned each time; the encoded/split scans cost several
// milliseconds per render. The digest, not the key or the names, is what the
// slot holds. Eight digests are kept, oldest out first; a digest is a one-way
// reading of the key and the fields, not the credential itself, but it does
// live as long as the host process (2026-12-21 review).
const echoesMemo = new Map()
const ECHOES_MEMO = 8
// echoesMemoHits is the suite's reading of the memo: a hit counter, so a
// test can tell the memo answered from the bare scan answering the same
// boolean. The readings memo had no such number and went dead for four
// days (2026-12-13 review).
let echoesMemoHits = 0
export const echoesIn = (texts, key) => {
  const list = (Array.isArray(texts) ? texts : [texts]).map((t) => String(t ?? ""))
  // The shape pass is asked only of a string credentialish names — another
  // provider's key, a Bearer, a JWT, a run of hex, a name that calls itself a
  // token. Its far edge (any 24+ run carrying a digit and a letter) is how a
  // vendor writes a model id too ("a1b2c3d4e5f6a7b8c9d0e1f2"), and that is
  // why the pass needs the question asked first. An encoded copy of the key
  // is asked of every field: a gateway that echoes the token encoded leaves
  // nothing the fold walk or the shape rules see, and the field need not look
  // like a credential at all.
  // The digest encodes each element with its own length: joining the
  // fields with one separator lets a field that itself carries the
  // separator spell the same digest as two fields ("A\0B" vs ["A","B"]),
  // so a poisoned answer would be handed to a clean question (2026-12-21
  // review).
  const mark = key
    ? createHash("sha256")
        .update(String(key))
        .update("\0")
        .update(list.map((t) => `${Buffer.byteLength(t, "utf8").toString(36)}:${t}`).join("\0"))
        .digest("hex")
    : ""
  if (mark) {
    const held = echoesMemo.get(mark)
    if (held !== undefined) {
      echoesMemoHits++
      return held
    }
  }
  const out =
    list.some((t) => echoesKey(t, key) || encodedCarries(t, key) || (credentialish(t) && shapeOnly(t, key))) ||
    splitAcross(list, key)
  if (mark) {
    if (echoesMemo.size >= ECHOES_MEMO) echoesMemo.delete(echoesMemo.keys().next().value)
    echoesMemo.set(mark, out)
  }
  return out
}

// brokenLink is our own transport losing the connection, in the words this
// repository writes (native.mjs) or the runtime hands it (a socket errno). The
// card has to say something a person can do: a line reading "read ECONNRESET"
// names nothing, and the check-in's message and the card's error line are the two
// places it arrives (2026-12-31 review). The proxy's *gate* sentences — host not
// allowed, redirect refused — are deliberately not in this list: 2026-11-29 kept
// those because they say which rule answered.
// cutQuoted removes a quoted span that carries an address. The proxy's own
// sentences do this: net/http writes `failed to parse Location header
// "https://…?code=…"`, and the same text printed on a Chinese card is an address
// and a one-time code presented as the plugin's own error — the rule this
// repository states elsewhere, that the address inside this proxy is not the
// plugin's to read (2026-12-31 review). The main Go side cuts its half
// (`proxyErrorText`); a machine with no build takes the JS road, where the
// sentence arrives as a plain-text body, and `scrubLine` is a credential scrubber
// that lets a URL through whole (measured: the address and `code=123456` both
// survived to `ApiError.message`). Only a span holding a scheme is cut: a vendor
// sentence quoting a word keeps the word.
// The span has to *begin* with the scheme. The first cut looked for `://`
// anywhere between two quote characters, and English prose has apostrophes in
// it: 「it's at https://a.com/p and it's fine」 is two apostrophes with a URL
// between them, and the rule deleted forty characters of somebody's sentence to
// remove an address that was never quoted in the first place (2026-12-31
// re-review). A quoted URL — which is what net/http prints — is still cut whole.
// Any scheme, and no scheme at all: a quoted `//host/p` and a quoted `mailto:`
// carry a value the same way an `https:` one does, and the first version of this
// anchor named three schemes and let the rest through (2026-12-31 re-review). What
// still has to stand *inside* the opening quote is the scheme or the leading `//`,
// so a quoted word — 「"限流"」, 「"http"」 — is the vendor's prose, not an address.
// The span has to open with something a URL can only be written as: a scheme
// followed by `//`, or one of the four schemes that legitimately has no authority.
// The first widening accepted *any* `[a-z]+:` — and English has apostrophes and
// colons — so 「"don't: the api's key was rotated"」 became 「"don…s key was rotated"」:
// the same prose-eating failure the rule exists not to cause, found by the
// re-review and unpinned (2026-12-31). A quoted bare domain (`"a.test/p?code=…"`) is
// still kept, because telling it from a quoted phrase is not possible without
// cutting phrases; the query rule still reaches it once the sentence writes the scheme.
const QUOTED_ADDRESS =
  /["'](?:[a-z][a-z0-9+.-]{1,31}:\/\/|\/\/|mailto:|data:|sms:|tel:)[^"'\r\n]*["']/gi
// A bare URL keeps its face and loses its query: the query is where a one-time
// code rides (the shape `proxyErrorText` cuts on the Go side), the path is what
// a person or a log needs to see, and a vendor that prints a link to a help page
// is not thereby asking to have its sentence deleted.
const QUERY_IN_ADDRESS =
  /((?:https?|ftp|mailto|data|sms|tel):[^\s"'`<>）)】\u4e00-\u9fff,]*)\?[^\s"'`<>）)】\u4e00-\u9fff,]*/gi
// A fragment is where a reset link puts a code when it has no query, so it is
// cut like one — but only when it is spelled as a parameter, because
// "https://help.example.com/guide#安装" is a heading a person needs to see.
const FRAGMENT_IN_ADDRESS =
  /((?:https?|ftp):\/\/[^\s"'`<>）)】\u4e00-\u9fff]*?)#(?=[^\s"'`<>）)】\u4e00-\u9fff]*=)[^\s"'`<>）)】\u4e00-\u9fff]*/gi

export const cutQuoted = (said) => {
  const raw = String(said ?? "")
  const cut = raw.replace(QUOTED_ADDRESS, "…")
  if (cut !== raw) return cut.replace(FRAGMENT_IN_ADDRESS, "$1#…")
  return raw.replace(QUERY_IN_ADDRESS, "$1?…").replace(FRAGMENT_IN_ADDRESS, "$1#…")
}

const brokenLink = /^(?:codar-proxy: (?:connection closed before the answer|bad response head|bad response status|unexpected 101|no answer in time|proxy did not start)|read (?:ECONNRESET|EPIPE|ETIMEDOUT|ENOTFOUND|ECONNREFUSED)|(?:ECONNRESET|EPIPE|ETIMEDOUT|ENOTFOUND|ECONNREFUSED))$/

export const scrub = (said, token) => {
  const raw = String(said ?? "").trim()
  // No claim about the day is made here: `scrub` is the sentence road for the
  // check-in, the card's error line and a failed renewal alike, and "今天还没有领"
  // would be an assertion this function has no business making.
  if (brokenLink.test(raw)) return "和科搭的连接中断了，请重试"
  return cut(scrubLine(cutQuoted(said), String(token ?? "")), 400)
}
export const signMessage = (r, token) => scrub(saidBy(r), token)

export const testables = {
  modelsOf,
  readingsBuilt: () => readingsBuilt,
  echoesMemoHits: () => echoesMemoHits,
  splitFields,
  restrictedWithin,
  gateWithin,
  policyRefusal,
  apiBase,
  addressIsOurs,
  runMatcher,
  sceneOf,
  SCENE_MAX,
  base32Of,
  percentOf,
  API,
  CATALOG_PATH,
  UA_DESKTOP,
  WINDOWS_OF,
  windowsOf,
  decodedCarriesKey,
  hexCarriesKey,
  cutProjected,
  cutEncoded,
  flatten,
  encodedRun,
  spelledCarriesKey,
  rateOf,
  signMessage,
  modelCredential,
  catalogCredentialShaped,
  unservableRow,
  MAX_SERVED_FIELD_CHARS,
  echoesIn,
  splitAcross,
  spelledCarriesAcross,
  codeOf,
  tokenOf,
  usernameOf,
  payloadOf,
  expiresAt,
  expired,
  modelOf,
  catalogOf,
  protocolOf,
  mergeModel,
  agentPointsOf,
  pointsOf,
  refusalWithin,
  refusalOf,
  pickOf,
  balanceOf,
  unwrapped,
  humanSecs,
  safeTime,
  secsOf,
  checkinWaitSecs,
  saidBy,
  errorCodeOf,
  restricted,
  restrictedWord,
  retryAfterOf,
  headerWaitOf,
  givenTimeouts: givenTimeoutsOf,
  saidNo,
  signStateOf,
  baseURL,
  runningActivities,
  freeModelOf,
  claimFreeModel,
  scrubLine,
  scrubShapes,
  MAX_REFUSAL_BODY,
  cutKey,
  echoesKey,
  scrub,
  cut,
  request,
  readAnswer,
  appToken,
  configPath,
  shownPath,
  qrImageURL,
  cleanText,
  login,
  wechatQrOf,
  wechatStatusOf,
  WECHAT_QR_PATH,
  WECHAT_STATUS_PATH,
  refreshToken,
  LOGIN_PATH,
  REFRESH_PATH,
  magicKeys: MAGIC_KEYS,
  ALREADY_CLAIMED,
  MAX_MODELS,
  MAX_ANSWER_BYTES,
  MAX_SCRUB_CHARS,
  MAX_CONFIG_BYTES,
  readConfigText,
  nativeFetch: nativeFetch,
  chatFetch: chatFetch,
  timing: {
    TIMEOUT_MS,
    CHECKIN_BUDGET_MS,
    USAGE_BUDGET_MS,
    HOST_USAGE_DEADLINE_MS,
    HOST_CHECKIN_DEADLINE_MS,
  },
  resetCatalogCache: null,
}

// nativeFetchOf names the transport the vendor's own requests go through.
// The plugin's Go proxy (native.mjs, proxyFetch) answers official hosts when
// it is running; a test that stubs fetch sets testables.nativeFetch to null
// for good (withFetch does). The import is awaited once, so the first request
// of a run already goes through it rather than through fetch behind the
// import's back.
var nativeFetch, nativeFetchPending
async function nativeFetchOf() {
  if (testables.nativeFetch !== undefined) return testables.nativeFetch
  nativeFetchPending ??= import("./native.mjs")
    .then((m) => (nativeFetch = m.proxyFetch))
    .catch(() => null)
  await nativeFetchPending
  return testables.nativeFetch !== undefined ? testables.nativeFetch : nativeFetch ?? null
}

// chatFetchOf answers the fetch a chat request is handed, or null when the
// plugin should let the host's own fetch carry it. native.mjs's chatFetch is
// the proxy streaming one; it falls back to fetch itself, so this returns it
// whenever the module loads at all. A test that stubs chatTransport (the
// loader's test) replaces it the same way nativeFetch is replaced.
var chatFetch, chatFetchPending
export async function chatFetchOf() {
  if (testables.chatFetch !== undefined) return testables.chatFetch
  chatFetchPending ??= import("./native.mjs")
    .then((m) => (chatFetch = m.chatFetch))
    .catch(() => null)
  await chatFetchPending
  return testables.chatFetch !== undefined ? testables.chatFetch : chatFetch ?? null
}
