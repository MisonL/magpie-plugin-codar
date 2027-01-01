# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.5] - unreleased

### Added

- `AGENTS.md` and `SECURITY.md` are new: the short working guide (file map, commands, vendor facts, traps) and a private advisory channel for credential reports; the issue form asks for both versions, platform and machine quirks, and says not to paste a token.

### Changed

- The release docs tell the truth about their own order. The tag's `release-digest` job runs **after** `npm publish`, so the comparison it prints is a confirmation and the pre-publish local run is the gate; a difference found on the tag is a deprecation, and the step says so with the command that redirects `SHA256SUMS` out of the tree (which is also ignored now, so a hand-run `> SHA256SUMS` cannot ride into the next commit). `sha256sum -c SHA256SUMS` is run from `native/bin`, where the five names in it resolve: from the repository root every line reads NO SUCH FILE (measured 2026-12-23), which looks exactly like a broken digest. The issue-closing step no longer closes #9 and #10 as plainly completed — #9 and #11 are the 403 form of the vendor's client gate and #10 the 429 form, and a plain 429 keeps the vendor's own `Retry-After` by design, so the comment a release leaves has to say what changed and what was left. A fresh clone skips nine build-dependent tests (measured 2026-12-24 on a tree with no `native/bin`). In the README, the list the package carries (`lib/catalog.mjs`, generated, refreshed weekly) and the list the host is handed back marked as a fallback (its own table, so an outage cannot replace it) are two sentences instead of one, and the renewal note says what the vendor's `400 Token is not close to expiration` means for a sign-in that has run down.

- The published npm package no longer carries the test suite: `test/` and `native/cmd/codar-proxy/main_test.go` are 53.9% of *this* tree re-packed with them put back (1,653,921 B of 3,067,455 B, measured 2026-12-31) and no user imports them; the published 0.3.4 carried four test files and the proxy's Go test too — 717,796 B of its 1,359,788 unpacked bytes, about 52.8% (re-derived 2026-12-29 by unpacking the registry tarball and summing the files; an earlier sentence here said 212 kB ≈ 16%, which was the size of the tarball *without* the test entries set against the *unpacked* total — a numerator and a denominator from two different measurements) — so the share grew a little because the suite did, not because the plugin did. The tarball is 473 kB and unpacks to 1.41 MB (1,413,489 B), against 389 kB for 0.3.4's published tarball; packing this same tree with the suite put back in its `files` list measures 899 kB packed and 3.07 MB unpacked (3,067,455 B; all measured 2026-12-31 with `npm pack` on the tree as it ships). The tarball gate copies the checkout's `test/` in before running the suite, so what it proves is unchanged, and it now refuses a package that carries test code.
- The fallback catalog was regenerated as the vendor moved: `gemini-4-carbon`, `gemini-4-hydrogen`, `gemini-4-neon`, `glm-5.4`, `MiniMax-M4`, `deepseek-v4.1-flash-1214`, `gpt-6.3-astra`, `kimi-k3.1-pro` and `qwen4-max` came in, `gemini-4-argon`, `gemini-4-argon-official`, `glm-5.2`, `gpt-5.6-sol`, `gpt-6-sol` and `deepseek-v4-flash` went, and 23 records ship. Five GPT records' credit multiples moved with the vendor's prices on 2026-12-18, and `kimi-k3.1-pro`'s went 2.67 → 2.43 on 2026-12-23. `lib/catalog.mjs` is the fallback; the live read is primary.
- The models hook caches the catalog per account for five minutes (keyed by credential, true LRU), so settings and model pickers stop waiting on a round trip; failed reads never fill it, and one credential's list is not reused for another.
- The plugin declares no concurrency limit (`maxConcurrency` and the catalog's `max_concurrency` read are gone): the vendor's 429 reaches magpie as itself. Set a queue in provider settings if you know your account.
- Renewal is no longer asked for twelve hours early: `refreshLead` is gone and the host's five-minute lead applies; `rotating` stays undeclared.
- `README.md` is a landing page again: it carries the behaviour a user meets — the loopback sign-in page whose link is to be treated as a password, the SMS tab that runs the vendor's `ct4.js` — and points to CONTRIBUTING for the rest: the unsigned darwin builds that a managed Mac may refuse, and Windows' `0700/0600` being only the read-only bit.
- The sign-in page's last screen is one centred block (mark, heading, sentence, hint, 「凭证只保存在本机」 pill); reduced motion shows the finished frame.
- The usage, check-in, password sign-in and callback entries take the caller's `signal` into every read, so an abandoned card stops reading; cancelling the callback closes the page and its poll (today's host passes none to `checkin`).
- Docs say what the gates check (the `gofmt -l` empty-list spelling), record the desktop sidecar re-read against 0.3.27, and correct the TLS floor (1.2) and the v0.2.2 tag note.

- The check-in's two roads and the card's row now ask one function, `dayClaimNode`, for the day's claim stated by code — the roads had two copies of the same nine-node loop; the row keeps its own code sweep for *other* codes, and agrees with this one on every shape tested, and 28 exports that no caller outside their own file ever read lost the `export` keyword (a name the suite cannot reach from outside is not an API; `scripts/check-packed-install.mjs` also dropped an import it never used).

- A refusal said with the noun first is now understood both ways round: 「不存在的用户」 and 「该账号未注册」 name the same missing target as 「手机号不存在」, and the list knew only the second order (2026-12-25 review).

- Two spellings of one sentence answered differently: the success-with-a-negation gap `成功[^。，；;…]{0,6}` excluded the full-width 「，」 but not a half-width `,`, so 「签到成功,未触发任何限流」 read as 「成功…未」 — a stated failure — where the full-width twin only tripped the condition tier (2026-12-25 review; measured 2026-12-26 both ways on the pre-release pattern: the half-width spelling refused the day through the success rule and the full-width one let the condition tier answer, so a punctuation byte decided which rule spoke).

- **The day's claim is one list now, not two.** Superseded below by the split into `CLAIM_DAY` and `CLAIM_RULE`, and by one scan shared with the row; kept because the rounds it names are the history. The card's row read `DAY_CLAIMED` and the check-in's roads read `ALREADY_CLAIMED`; every review round since 0.3.4 found a sentence one of them had — 「今日已领」, 「已经领取过了」, 「24小时内仅可领取一次」, 「Today is claimed.」, 「Claimed already」 — and each time the fix was another row in a table that could not stop the next one. `DAY_CLAIMED` is built from `ALREADY_CLAIMED` plus the English orderings that list never carried, the hook's wording roads read the derived list, and a new test drives both readers over twenty sentences and requires them to settle the day the same way (2026-12-26 review: the structural answer to a defect that kept recurring).

- **The clause that says a condition fired stops at the clause.** The acted rule above read ten characters straight across punctuation, so a *second* clause lent the first one its verb: 「风控名单已更新，拦截已停止」, 「错误率已确认，无法核实」, 「超时时间已调整，不可忽略」, 「限流阈值已提升（未停止重试）」 all refused sentences that say nothing happened, and a verb that is itself denied or nominalised (「风控名单未被命中」, 「限流阈值不会命中」, 「限流阈值触发器状态正常」) counted as an assertion (2026-12-26 review, nine bodies). The metric exception got the same treatment: 「失败率超标」 and 「失败率 100%」 are refusals, 「失败率 0.1%」 is a rate.

- **The windows agree on where a clause ends, and 「已」 does not need 了.** An ASCII comma, a full stop, a newline or a book-title bracket was not an edge for the before-window although it was for the after-window (「未启用,频繁请求已生效」 silenced, 「未开启《限流》」 silenced, 「已完成\n限流阈值已触发」 silenced), the disclaimer reached only four characters (「已解除 100 条限流」 refused where 「已处理 3 个错误」 was understood), and a condition lifted without 已 — 「限流解除了」, 「限流取消」, 「维护结束」, 「超时不再计入」, 「其他系统错误与此无关」, 「发送记录中的异常已清理」 — still read as a refusal (2026-12-26 review).

- **The send road and the check-in now refuse the same SMS sentences.** The state tier had no words for the shapes an SMS endpoint actually answers with — 「今日验证码已用完」, 「今日发送次数已达上限」, 「operator 限频」, 「quota exceeded」, 「账号被冻结」, 「短信通道拥堵」, 「号码未注册」, 「通道被封禁」 — and the send road's scope list had no word for a dead target or a dead gateway, so 「验证码已发送，该号码无效」, 「…Bad Gateway」 and 「…service unavailable」 started the page's countdown over a code that never went out (2026-12-26 review, thirteen bodies). The scope is still cut short by a shelf life: 「10分钟内有效，过期无效」, 「旧的 code 无效」 and 「发送记录中的异常已清理」 are not the vendor taking the send back, and the first cut of the widening answered 429 for them.

- **A noun is an aside only while the clause stops at it.** The compound rule this release added (「错误率 0%」 names a measure, not a refusal) stopped reading at the noun and so let five refusals through as asides: 「签到成功，限流阈值已触发」, 「风控名单已命中」, 「超时次数过多」, 「服务不可用时长超标」, 「系统维护窗口期间无法签到」 — each names a threshold, a list, a count, a duration and then says it fired, which is this request refused. The rule now asks what follows the noun, and stays a refusal when the clause says the condition acted, while 「限流阈值已提升」, 「风控名单已更新」 and 「异常值已剔除」 keep their first shape (2026-12-25 review: the most expensive direction a reader can go wrong in, since it settles a closed day at 0 points).

- **The card's row and the check-in hook answered 「今日已领」 differently.** The day's own claim list grew a bare 领 and the older `ALREADY_CLAIMED` list did not, so `{code:200, data:{isSigned:false}, message:"今日已领，今天还没有领取"}` drew 今天已领 while the hook answered `failed` — the ordering both files describe is only an answer when the two lists cover the same words (2026-12-25 review). Both now take the bare 领, and both take it only where no Han character follows: the seven-character blacklist this release first shipped (券/导/衔/卡/花/奖/先) still read 「今天没有领略过这种」, 「今天没有领队带队」 and 「今天没领号」 as an unclaimed day, and what the wider rule gives up is the genuinely ambiguous 「今天没领完」 — the aspect particles stayed, because 「今日已领了」 and 「今天已领完」 are claims and the first cut of the Han rule lost them (2026-12-26 review). The day-open list also gained the English shape it had never had (「Not claimed today.」 states the day open; "The bonus is not claimed today." after a success sentence is still an aside), and 「失败率 0.1%」 is read as a rate the way 「错误率 0%」 is.

- **The before-window stopped where the after-window stopped, and 「已」 joined the negators.** A negation reaching past an ideographic comma, a colon or a bracket silenced a refusal (「未启用、频繁请求已生效」, 「未开启「限流」，本次已被拦截」, 「无权限:超时」), and the same disclaimer written *before* the word rather than after it was not understood at all: 「系统已结束维护」, 「已解除限流」 (2026-12-25 review). The send road also now shares the family's answer: 「验证码已发送，限流阈值已触发」 is a refusal, not a sent code, while a validity qualifier (「验证码已发送，10分钟内有效，过期无效」) and a state-tier aside (「未触发任何限流」) are not — the first cut of that veto painted 429 over a code that had gone out, so it is scoped to clauses that speak about the send.

- **Two more ways the registry can fail to be asked.** A corporate egress answering 403, a portal answering 200 with a login page, a redirect loop and a TLS version mismatch all arrived as `the registry answered <something>` that the skip list did not know, which turns a third party's bad minute into a red release run (2026-12-25 review, reproduced against a local server on the real code path); the fixtures that pin them now include `ERR_SOCKET_CLOSED`, `ECONNABORTED` and `other side closed`, which the first table test left unpinned.

- **A claim stated by code outranks a denial stated in words, on both readers.** `{code:200, data:{code:"already_claimed", isSigned:false, message:"今天还没有领取"}}` settled 「今天已领」 on the card and `failed` in the hook — the day the vendor had closed was asked again every 30 minutes (2026-12-25 review). `dayClaimNode` is now the one walk both roads ask, and `claimDenied` ranks a code claim where it ranks the wording. The card's row also stopped vetoing the day's claim on *any* denial in the sentence (the ordering it documents is the hook's: first statement speaks), which had flipped 「今天还没有领取，今天已签到」 and 「Already signed today」 to 还没领 — the English claim had no branch in the day's own list at all.

- **The condition tier stopped crossing commas, and stopped reading a noun as a predicate.** The first cut's after-window ran past 「，」, so a refusal followed by a reassurance read as an aside: 「服务维护中，未发生数据丢失」, 「系统繁忙，未影响其他用户」, 「请求超时，未发生重试」, "The service is unavailable, error cleared" (nine bodies, 2026-12-25). Both windows now stop at a comma as well as a full stop, the before-window reaches four characters (「未触发任何限流」 was refused while 「未触发风控」 was not), and a condition word inside a compound — 「错误率 0%」, 「系统繁忙度较低」, 「异常值已剔除」, a `/maintenance` path — is no longer a predicate about this request. The list gained 「不存在的用户/未注册的账号」 (the same denial with the noun first, which neither branch knew) and dropped the over-narrow sentence-end anchor on a bare 领, which had lost 「今天没有领，明天再来」 (188e6ff read it `failed`; the first cut read it `claimed`).

- **The refusal words split in two, and the state tier learned to read a disclaimer.** `REFUSAL_WORDS` had one flat list, so a condition word in an aside refused the whole request: 「签到成功，无效时段不计入」, 「签到成功，未触发风控」, 「签到成功，超时不算」, 「今日已签到，频率限制未命中」, 「今天已签到，维护已完成」 and "Check-in done, maintenance ended." all read as failed check-ins while the card's row for the same body drew 今天已领 — two readers, one question (2026-12-25 review). The tier that names a *condition* (风控, 频繁, 限流, 频率, 维护, 不可用, 错误, 异常, 拒绝, 无效, 超时, busy, maintenance, rate limit …) is now skipped when a negator stands in front of it or the clause disclaims it right after; the tier that names *this request's* result (失败, did not succeed, `fail`) stays unconditional. The card's check-in row also refuses to let prose flip it inside a body that refused: `{isSigned:false, message:"今天已领取，系统繁忙"}` keeps the boolean instead of drawing 今天已领.

- **The day-open list lost and then regained the bare English statement, and dropped a bare 领.** The subject-anchored English branch dropped 「Not claimed yet」 / 「Not checked in」 / 「Have not signed in yet」 — a whole-sentence statement with no I/you/today to anchor on — which read as a settled day (188e6ff answered `failed` for all three; 0.3.5's first cut answered `claimed`). It is back, anchored to the whole sentence like the Chinese side, so "The bonus is not claimed yet." after a success sentence is still an aside. And the Chinese branch's single character 领 read 「今天没有领券入口」 and 「今日没有领导签字」 as an unclaimed day; it is now 领取 / 领过 / 领到, plus a bare 领 that nothing follows — the first cut allowed a bare 领 only at the end of a *sentence*, which lost 「今天没有领，明天再来」, and the seven-character noun blacklist that replaced it still let 领略, 领队 and 领号 through, so the rule is now "no Han character may follow" (2026-12-25 review; the cost is the genuinely ambiguous 「今天没领完」).

- Two release-chain commands are now offline, and the suite says so: `prepublishOnly` and `npm run test:tarball` carry `CODAR_OFFLINE=1` (a packed run is a step of the release, not the thing under test; an unprefixed run asks the npm registry whether the platform packages are taken, and on a loaded machine that read fails with a socket error and the publish stops). `test/style.test.mjs` pins the prefix, and the registry-failure skip list — the fallback for anyone who runs the packed gate without it — is now a module-level pattern pinned by a table test in both directions: it must know `Socket is closed`, `ERR_SOCKET_CLOSED`, `ECONNABORTED`, `other side closed` and `the registry did not answer within 10 s`, and it must not swallow an assertion about the registry's *answer*. (same-day note: the socket spellings are what that run failed with on 2026-12-25; a second attempt against a listening-but-deaf local registry produced `the registry did not answer within 10 s` on both runtimes instead, so the list is the set seen, not a proven mechanism.)

- **The proxy's own egress changed.** Every host this plugin forwards is in the desktop's official set, and the desktop reaches all of them directly: `newProviderHTTPClient` hands its clone to cloudnet's scoped transport, which routes the four official names to a manager transport whose `Proxy` is nil (measured 2026-12-25 on both 0.3.27 sidecars). The proxy used to clear `HTTP(S)_PROXY` for `api.claw.speedai.com` only and honour it for the three account hosts, so a machine with a proxy configured sent its check-in, points and catalog reads by two different paths depending on which of the plugin's two roads answered — the Node fallback never consults the proxy environment — and the person could not tell which one carried the credential. The fallback road turned out not to be direct either: Bun's `fetch` follows `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` (measured 2026-12-25 on 1.4.4 — the request reached the listener the environment named), where Node's ignores them, so the same missing build changed the road a credential took depending on the runtime. `guarded.mjs` now passes the opt-out to every transport it calls (in fetch's second argument for the runtime's own, in the init for one the caller supplies), and both roads are direct; `CODAR_MODE` no longer decides anything in this build.

- The read behind the proxy's transport is dated to the desktop's current release: re-read 2026-12-24 against **0.3.27** (macOS `go1.24.3` with no `DefaultGODEBUG`, in the amd64 and the arm64 slice alike; Windows `go1.26.7` over a `go 1.24` module with the same eight `DefaultGODEBUG` defaults byte for byte, `tlssecpmlkem=0` among them). That read also corrected two older sentences in `native/cmd/codar-proxy/main.go`: the branch that zeroes the transport's `Proxy` is `CODAR_MODE != "desktop" && requiresDirect(base)`, not the `||` the comment had carried since 0.3.13, and the function ends by wrapping the transport in internal/cloudnet's scoped transport on **both** platforms (Windows shows the call, macOS inlines it, so `go tool nm` names it only in the Windows binary). A desktop-mode request therefore keeps its cloned `Proxy` field and still reaches the vendor directly — `(*Manager).newTransport` clones a transport and zeroes `Proxy` — which is the outcome this proxy reproduces in one step, unchanged; what the correction moves is the mechanism the docs name, not the bytes on the wire. The third fix: an earlier note read the universal macOS sidecar's `GOARCH=amd64` and concluded Apple Silicon ran it under Rosetta, but `go version -m` reports only a fat binary's first slice — thinned, the package's arm64 slice is `GOARCH=arm64 GOARM64=v8.0`.

### Removed

- An npm cache directory committed by a `git add -A` after a `~` failed to expand is gone; `/~` is now ignored.

### Fixed

- **A test browser, its profile and a gate's scratch no longer outlive a run killed hard.** Two headless Chrome processes spawned by the browser suite sat for a day and a half after a run was killed with SIGKILL (no handler can run then; the windowed cleanup in `finally` never ran either), each still holding its `magpie-page-*` profile, and a `codar-tarball-*` scratch directory from the same night stayed empty (2026-12-28, reported by the system-disk check). `test/signinpage-ui.test.mjs` now records its test and browser pid in each profile, sweeps the marked profiles whose owner pid is gone before it starts (a live sibling run is left alone), kills its own browser groups and removes their profiles on `exit`, `SIGTERM`, `SIGINT` and `SIGHUP`; `scripts/tarball.mjs` writes a `.codar-owner` pid, sweeps dead-owned scratch and removes its own on the same signals. Both are pinned by a row, and `CODAR_UI_TESTS=0` remains the switch for a run that does not need the browser. One Chrome now serves the file instead of one per test (measured 2026-12-28: 10 `code_sign_clone` copies of the app bundle per run with one browser per test, 1 with the shared one; `CODAR_UI_REUSE=0` asks for a clean profile per test again), a skipped file prints `[ui] browser tests skipped: <reason>` with the real cause (the switch, no browser, the packed run, bun) rather than the stale one, and `npm run test:ui` drives the page on its own.

- A forty-eighth read, on the roads the previous round's lane left standing — the `config` hook's
  non-model writes, `auth.loader` and the credential file, and concurrent hook calls against module
  state (2026-12-31 review): four bullets, five findings, and the largest body of "checked and held"
  this loop has recorded.
- **The card no longer erases a figure the vendor just gave.** A 401 on the general-points read beside
  an Agent balance that answered 200 on the *same bearer* used to return one error line, `signIn:
  "expired"`, and drop the number that arrived. The mirror case — a live first read, a sign-out second —
  has been answered the other way since 2026-12-22, so two adjacent rows read one body two ways, and the
  row that pinned this one said so out loud ("whatever the other reads say", which is unsound when another
  read of the same credential returned a figure). A positive figure now wins the *card* and keeps the
  account's state: no error line, the Agent number drawn, `signIn: "expired"` still set, and the row is
  renamed to what it actually tests ("on every read"). The threshold is measured, not aspirational: a
  figure of 0 beside a 401 contradicts nothing, and the row that pins `{data:{code:401,…}}` with an Agent
  read of `0` still expects the sign-out card — which is how the first cut of this guard was caught before
  it shipped.
- **Two readers of "is this field a key", one answer each.** `appToken` took the app's config file
  through `String(…)`, and `String([token])` is the token: a one-element array in `provider.speedai.token`
  was believed as a credential while `tokenOf` — the sibling reader of the same field, and the rule this
  file states for a key — refuses it. A list, an object and a bare number are refused now, three assertions in
  one row. The same sweep found a comment claiming the address gate stops a key going "wherever it points": it
  reads the *scheme* (a `file:`, a `javascript:`, a protocol-relative or empty-authority value falls back to
  the gateway) and it does not screen hosts — `http://169.254.169.254/…` and a private relay are honoured,
  deliberately, because `provider.api` exists to name a relay and the threat the comment gestured at
  (another plugin rewriting this entry) can read the credential directly. The sentence was rewritten to
  what the code does, and both sides are rows.
- **A token that names no expiry saves `expires: 0`.** Read as "not stated" here, not as 1970 —
  `expired()` says the credential is live, and a `1e300` exp reads the same — pinned for both. What magpie
  does with the field cannot be re-read on this machine (no `assets/kernel.js` in the installed app); the
  reading this file carries is the 2026-12-22 one, and omitting the key would be the same zero to a Go
  reader, so the shape is recorded rather than prettified. Separately, the loader and `apiBase` were found
  to own one model's address two ways — the loader states the provider's base for every model, `apiBase`
  honours a row the person wrote. Neither half can be moved for free: dropping the loader's `baseURL`
  returns the plugin's own bare-host spelling for catalog rows and re-opens issue #3's 405, and making
  `apiBase` ignore model rows deletes the reason it exists. So no change, and a row that asserts the
  disagreement stands as measured — it turns red the day either road moves, which is the point of pinning a
  thing you cannot yet resolve.
- **What the lane walked and could not break.** `config` on `undefined`/`null`/a string/a number/an array,
  on a frozen or sealed table (copied, never written into), with other providers' entries left
  byte-identical and same-object, a person's `options`/`headers`/`npm`/`name` kept, non-object model rows
  and `__proto__` dropped without touching a prototype, two runs on one object stable; `auth.loader`
  against nineteen damaged credential shapes (every one answers `{}`, no key invented, no throw, 0–1 ms),
  and `readConfigText` against 0 bytes, a truncated file, an unterminated string, a directory, a symlink
  loop, an unreadable mode and a 1 MiB file — plus 40 rounds against a rewriting writer, 0 torn reads,
  because shape is decided from the descriptor and size-and-mtime are re-checked after the read. And under
  concurrency: two check-ins in flight → one POST with per-caller copies; a caller holding a renewed token
  does not inherit the old one's 「登录已过期」; an aborted call really cancels (0 attempts) and the next
  call lands the day; cancelling one of two waiters leaves the other's write; `refresh` racing `checkin`
  answers both; two plugin instances share the in-flight maps as designed; the catalog's newest-read fence
  holds; two accounts isolated.

- A forty-ninth read, the shipping boundary and a re-read of the round before it (2026-12-31 review):
  five bullets, and the first lane in several rounds to find a way this plugin dies on a machine that
  installed it correctly.
- **One element of `lib/catalog.mjs` that is not a record killed the provider at startup.** Deleting a
  record and leaving its comma is valid ESM and invalid JSON, and the elision reaches the code as
  `undefined`: `modelsOf` read `m.id` and threw a `TypeError` **out of the `config` hook**, which is the
  one failure mode `index.mjs` says out loud — the whole hook fails and this provider does not exist. The
  the same damaged file left `provider.models` serving **0 models where the clean tree serves 23**, with
  no error line, and the worse half is the silent one. The re-review read this entry back against the code
  and corrected the mechanism: `Array.prototype.map` skips holes, so the models road never threw — its 0 is
  the host's table arriving unfilled because the hook that did throw never wrote it. Two roads, one file,
  one crash and one quiet degradation; not the twin-reader shape this file usually names. The fix is the filter `catalogOf` has applied since 2026-12-24 —
  a record must be a plain object with a non-empty string id — now shared, so a bare string, an array, a
  `null` and an id-less object are dropped by both roads. Pinned by loading a **copy** of the plugin whose
  `lib/catalog.mjs` was rewritten with a leading elision (the hook survives and serves the records that are
  whole) plus a direct pass of the other four shapes through `modelsOf`. Reverting the filter turns that
  row red on the `TypeError`, which is the point: the file is the only model input that travels in a
  tarball, survives a partial install, is rewritten by a regeneration, and whose own gate tells a person
  to *"edit catalog.mjs by hand once confirmed"*. A second finding from the same road is that this trap was
  already *named* in the suite — the row about a non-object record opens with "the same `Promise.all` trap
  as the config hook" and then tests only `catalogOf`. A row that states a hazard while guarding the
  sibling reader is how a hazard lives for a year.
- **A published manifest reported a Go check that ran nothing.** The package ships
  `native/cmd/codar-proxy/main.go` and not its `_test.go` (the gate refuses a test file in the tarball, and
  that exclusion is right and pinned), but `npm run native:test` therefore answered **exit 0** in an install
  on the single line `[no test files]` — and the shipped README offers that exact command as the way to
  verify the transport. The script now requires the test file to exist, so an install refuses instead of
  passing, and the README says which commands are checkout-only; a row runs the manifest's own string in a
  scratch tree that has the source and not the test. Same class, smaller: `build-native --check` in an
  install prints five `missing` lines and leaves a person to conclude the package is broken, when the truth
  is that npm ships no `native/bin` — it now says so, and the row asserts the sentence is printed after the
  counts, not before the refusal.
- **The gate that reads the catalog could not see a hand-duplicated id.** `diff` folds the file through
  `new Map`, which is last-wins, so a stale copy written *above* the real one answered `exit 0, "up to date
  (23 models)"` on a 24-record file — and the weekly cron runs nothing else. Nothing shipped is wrong
  (`modelsOf`, `Object.fromEntries` and `recordsOf` all keep the later record, as pinned), which is exactly
  why a gate should name the shape rather than survive it: `parseCatalog` refuses a duplicated id now,
  beside the three hand-edit shapes it already refused, each message saying which.
- **What the re-review of `e263dff` caught in this loop's own prose and code.** The forty-seventh entry
  shipped the *previous* round's pack figures while that same commit's message carried the new ones — the
  `c9870e7` trap, one round after the entry that warns about it; now the sentence names the commit it
  measured. The `cutQuoted` widening ate prose: any `[a-z]+:` after a quote is a scheme to that regex, so
  「"don't: the api's key was rotated"」 lost forty characters — the exact failure direction the entry says
  the rule exists to avoid, with no row near it (`grep` for a contraction before a colon in the suite:
  none). A commit message named the wrong assertion as the seal's evidence: the row goes red on its second
  line, "and says which byte disagrees", because the first also refuses under the old code, only with other
  words. One row could not fail at all: the SIGTERM-escalation row polled for four seconds, so reverting
  `await stopChild` — whose whole purpose is that `closeProxy` has not returned until the child is gone —
  stayed green at 2.63 s and the earlier "red in 2.6 s" was read off *that* green; it now asks at the return
  (the promise resolves on `exit`, which Node emits after the child is reaped, so no zombie answers signal
  0), and the revert names it at 538 ms. `writeSeal` kept an arm that the single-owner change made
  unreachable — deleting it turned nothing red — so it is gone. And the sign-in mark still differs by order, which the re-review
  read as the same defect: a 401 on the general read with a live Agent figure marks `signIn: "expired"`
  while the mirror order marks nothing. It was tried both ways and the row that has pinned the mirror
  since 2026-12-22 is the one that held: the general read *is* the account's credential, so a 401 there
  is the account's answer, while a 401 on the agent read says an agent token is unusable beside a token
  the vendor just accepted — two witnesses, not two readers of one. What the finding did change is the
  figure (drawn in both orders now, with rows for both), and the fact that the difference is stated where
  the code decides rather than left to be rediscovered.
- **Measured and holding, from the two lanes together:** the packed runtime's import closure resolves
  completely from the tarball (7 modules, no repo-only read, no `.md`, no `builds.lock.json`, and the one
  repo-shaped path is `existsSync`-guarded); four hooks answer offline from a registry install on both
  runtimes; an `optionalDependencies` miss and a non-executable binary both fall back in ~29 ms; the
  `x64`↔`amd64` fold resolves foreign-platform layouts flat, nested and under bun's isolated linker; the
  exec bit survives npm on all five packages; both transports return byte-identical bodies from the
  installed artifact; the generator reproduces the committed file exactly and refuses every refusal-as-200
  shape without writing; and the framing rule agrees with `http.ReadResponse` on all 21 shapes probed, the
  two remaining differences (`too many transfer encodings`, a truncated chunk stream) being words a person
  cannot reach — recorded, with two new rows for the empty-field and twice-sent shapes.

- A fifty-third read (2027-01-01): the streaming chat request, a road no lane had walked. Two P2 and three
  P3, and the first thing it found is that the plugin's answer to a refused chat is the vendor's sentence,
  unasked, in the one place the person reads it as an error line. Five bullets.
- **A refusal quoting the credential it refused travelled to the card whole.** `gatedChat` promises that an
  answer which is not the client gate "keeps its bytes", and the row that enforces it fed it the word
  `forbidden` — so for a year nobody asked what a 403 that quotes a key does. Measured: `invalid api key
  sk-7f9a2b3c4d5e6f70 for account phone 13800138000` arrived at the host with both intact, and magpie draws
  this body as the error line. The passthrough arm now runs the same `scrubShapes` every other refusal site
  uses, and the row feeds both shapes: the key and the number are gone, the sentence still says "invalid api
  key", and a benign body is still returned byte for byte. Reverting the scrub turns it red at "the refused
  key reached the card".
- **The stream carve-out protected a refusal, not a stream — and the 2026-12-12 row proved the wrong thing.**
  The source said a streamed answer is left alone, and the row that enforced it did so with a **403** whose
  content-type was `text/event-stream`. A refusal has no stream in it: the gate sentence inside that body
  reached the host in English while the card said the same refusal in Chinese. `event-stream` joins the
  readable types for a 403/429 (the same 64 KB cap already applies), and the identity assertion moved to
  where the promise actually lives — a **200**, which `gatedChat` returns before it reads a header, so a
  working stream is still handed back as the very object the vendor produced. The row is renamed for what it
  now pins; this is the second time a row written to stop a regression turned out to be guarding the bug.
- **Two headers that described bytes this function had already replaced.** Both rewrite arms copy the
  vendor's headers and set a new body, and `res.text()` hands back **decoded** text: measured through the
  wrapper, the answer a person received announced `content-encoding: gzip` over plaintext, with a
  `content-length` for bytes that no longer exist. Both are deleted on both arms — and the
  claim that each arm had an assertion was wrong: the re-review deleted the two lines from the
  passthrough arm and 762 tests reported 0 failures, because only the gate arm was pinned
  (2027-01-01; a green for a check that ran nothing). The passthrough arm has its assertions
  now, in the fifty-sixth entry below.
- **The no-build road shipped the host's bag; now it ships the proxy's list.** `sendVia` writes exactly
  `FORWARDED` and lets the Go child add the rest. Measured against a loopback listener on the fallback, the
  origin received the person's `cookie`, the host's `x-magpie-session`, and the ambient `accept-encoding`.
  `keepChatHeaders` is built from `FORWARDED` where that list lives, so a name added to one side cannot
  silently stop travelling on the other. It is applied at **both** entry points — `chatTransport`'s fallback
  branch and `chatFetch`'s own non-official branch — because a re-review found that removing the second
  alone left the first row green: with the native transport switched off, the run never reaches it. What is
  *not* aligned is the `user-agent`: the proxy lets Go name itself (`Go-http-client/1.1`) and the JS road
  sends the plugin's own string, so the two transports present different client identities to a vendor whose
  gate may read one. Impersonating Go from JS is a claim nobody has measured, so the divergence is a
  recorded known unknown and the hook that sets a UA is documented as inert on magpie's real road.
- **`transportOf` died at the wrapper.** The chat refusal path builds a new Response, so the WeakMap entry
  the transport wrote was not the object the host held: `chatFetch.said` still named the road while
  `transportOf(res)` answered `""` — on exactly the answer a person asks "which road did this take?" about.
  `carryTransport` moves the label, and `gatedChat` calls it. The helper is a red row on its own; the
  through-the-wrapper case needs a live transport in a file that stubs fetch, so it is stated in the comment
  rather than claimed as covered.

- A sixtieth read (2027-01-01): one lane mutation-tested the commit that landed an hour earlier, arm by arm, and
  re-derived every number the file claims. Twelve findings; the shape guard's are the ones that mattered, because
  the previous round's fix was written as a *copy* of the table it was guarding, and a copy drifts silently.
  Seven bullets.
- **The guard covered five of the pass's credential bodies and had drifted a sixth.** `GLUED` was a hand-typed
  list. Measured arm by arm: the `sk` tail had moved to `{12,}` while the pass reads `{8,}`, so a short glued key
  (`sk-live-Ab3xY9`) was shipped whole and no row noticed; the GitHub/Slack and AIza entries could be deleted
  outright with the suite green; the `ASIA` member, the `[-_]` separator and the model-name lookahead had no row
  either; and the pass's own assignment (`api_key=…`) and `Bearer ` arms were not in the list at all, so
  「…Bearer 7f9a2b3c…」 glued inside a run reached the host. The list is gone: `SK_MARK`/`SK_RUN`,
  `ASSIGN_BODY`, `BEARER_BODY` and `ISSUER_KEYS[].body` are now single-sourced constants that `scrubShapes`,
  `modelCredential` and `gluedShape` all read, and the guard keeps the pass's judges (`skModelish`, the
  digit-or-uppercase tail), which is what lets 「high-risk-activity」 and 「claude-sonnet-4-5-20250929」 stay
  byte-for-byte — the first cut of the shared body did *not*, and reddened the English half of the row on the
  spot. Six glued keys and a bare 48-hex run are now refused, three English fixtures and five negative ones
  (`short`, `digest`, `md5`, `models`, `filler`) are served, and every pad runs to 120 000 characters so a
  guard that scanned only the first 100 KB reddens (the re-review measured one: the key at 200 000 shipped).
- **`jwtShape` was never an anchored arm, and the commit said it was.** Its first alternative has no boundaries —
  deliberately, since 2026-12-22 — so a glued JWT is cut by the pass itself. Measured: it is, and the body ships
  *rewritten*, not dropped. That is the correct answer and it is now pinned as its own expectation
  (`"cut"` vs `"dropped"` in the fixture table), with the row asserting both halves: no key, an ellipsis, and no
  refusal sentence for a body the pass could rewrite. The claim "every shape arm is anchored" is corrected here
  and in CONTRIBUTING.md rather than left in the previous entry.
- **The parity row was a green for a check that ran nothing.** It asked whether each body's *text* appears in
  `lib/internal.mjs`; two of its five entries were satisfied by a duplicate copy elsewhere in the file, deleting
  any `GLUED` arm left it green, and it could not see a width drift. It now asserts the *spelling is unique*
  (`(?:gh[pousr]|xox[baprs])…` exactly once, the `{12,}` sk tail absent, the guard composes from `ISSUER_KEYS`)
  and points at the behavioural row for the rest — a text comparison cannot answer "do both roads read one table".
- **The sentence that replaces a body could still quote a key**, for the shapes `gluedShape` cannot name:
  a 48-character hex run glued between letters reached the card inside 「未读（nnnn…9f86d081…）」 (measured by the
  re-review with this round's own fixture shape). `runBounded` now asks the one markerless case the pass itself
  gives a width for — a bare 32+ hex run that survived the pass, a label-introduced digest exempt — and it
  refuses both to *quote* one and to *ship* a body carrying one. Two measured edges: it must ask the pass at the
  **run's own length** (`scrubShapes`'s default 8,192 truncates, and a truncated answer reads as "the pass rewrote
  it" — the off-by-reach mistake of 2026-12-31 in a new costume), and a labelled digest stays. What it does not
  cover is said rather than guessed: a markerless non-hex run glued between words is indistinguishable from a
  vendor naming a model, so it ships (known unknown).
- **The recipe row pinned the wrong push.** It compared `git push origin main` with `npm publish`, so inserting
  `git push origin v<version>` above the publish left it green while the message it prints says "the tag goes up
  after the package does". It now asserts *every* line that pushes a version tag sits below `npm publish`; the
  mutation reddens. The other eight recipe mutations still name their own defect (seal line dropped or
  commented out, `set -euo pipefail` removed or neutered, seal after the tag, tag before the digest, publish
  after the branch push, a second bash block, the fence renamed to ```sh).
- **Three of this loop's own claims were wrong, and they are corrected here.** "CONTRIBUTING has said *Seal
  before you tag* since 2026-11-29" — `git log -S` and `git blame` date that sentence to `de95544`, **2027-01-01**,
  the same morning; the two-owners defect stands, the timeline did not. The sweep's numbers (228/69 over three
  runs) had gone stale the moment rows were added — a re-review's full run at `c9c0cb0` measured **297 members +
  3 tighten/widen, 223 red-with-a-named-row, 70 green, 4 red-but-unnamed, 486 s**, and AGENTS.md now says the
  buckets are re-derived rather than carried. And a row asserted `!parsed ? true : …`, which is true when the
  parse answers null — rewritten to assert the shape.
- **Two assertions were weaker than their comments.** The glued row's "the rest of the answer survives" half only
  grepped for a phrase that the *drop* sentence also contains, so it stayed green while the body was thrown away;
  it now parses the answer and requires the vendor's own JSON object (`detail` verbatim, `message` masked, no
  `error` wrapper). And the veil row's readiness gate: this round changed it to wait for the refused-address
  sentence, the re-review could not reproduce the original load-dependent failure (4/4 green under a concurrent
  full suite), but deleting the `veil(...)` call still reddens it naming the box — the gate is not a shell.

- A fifty-ninth read (2027-01-01): one lane walked the release machinery, one mutation-checked the commit that
  landed an hour earlier. Six findings; the release recipe's is the kind this repository keeps meeting — a
  rule the prose states and the copy-paste block does not carry. Six bullets.
- **The release recipe could tag, publish, and then fail.** CONTRIBUTING has said **“Seal before you tag”**
  since 2026-11-29, and the fenced block that a person pastes never ran `native:seal`. Measured on a copy after
  touching `native/cmd/codar-proxy/main.go` and rebuilding: `native-packages --stage/--check`,
  `build-native --buildinfo` and `build-native --check --strict` all exit 0 on the stale seal — every one of
  them reads `native/bin/builds.json`, the gitignored manifest sitting beside the bytes it vouches for — while
  `release-digest.mjs`, the only reader of the committed `native/builds.lock.json`, exits 2 (`its
  builds.lock.json is for other sources (d6b9ee4f…, this tree is ae36ee58…)`). And the block had no
  `set -euo pipefail`, so the paste walked on past that 2 to `npm publish` and `git push origin v<version>`
  with a tag already cut. The block now halts, seals after `native:all`, and cuts the tag *below* the digest.
  Row: *"the release recipe halts, seals, and tags only after its digest"* — it parses the one `bash` fence in
  the file that publishes, and asserts the order `native:all < native:seal < release-digest < git tag <
  --publish < npm publish < git push`. Two reverts name it: drop the seal line → "the recipe no longer runs
  npm run native:seal"; drop the `set -euo pipefail` → "the recipe must stop on a red gate, starts with: node
  scripts/catalog.mjs --check". The pre-existing wiring row cannot see either: it matches a script's *path*,
  and the block already named `build-native.mjs` through two other sub-commands.
- **A run-length floor was the wrong question.** The last round's guard dropped a refusal body when it found a
  run of ≥513 characters carrying a credential marker. The re-review walked under the floor — 140 filler
  characters either side of an AWS key — and the body came back whole, because the leak was never about
  length: the shape arms are anchored (`(?<![0-9A-Za-z])` … `(?![0-9A-Za-z])`), so a key touching a word is not
  a token at any length. `gluedShape` now asks the same *bodies* with their anchors off and fires on a match
  whose neighbour is a letter or a digit; the tails stay as demanding as the pass's own, which is what keeps
  「high-risk-activity」, 「the network stack-index」 and 「markdown-render-things」 served byte for byte. Row:
  *"a credential glued inside a run the pass cannot bound is not shipped"* — three keys at two padings
  (8 KB and 300 characters), the refusal status kept, and both costs pinned: a marker-only tail turns the
  English half red (`an ordinary English sentence was dropped for the letters in risk`), removing the guard
  turns the key half red. A **parity row** in `test/style.test.mjs` checks each bare body still appears,
  anchored, in `lib/internal.mjs` — a second list of shapes is exactly how these roads have drifted before.
- **The sentence that replaces a body was quoting the body.** `gatedChat`'s drop arm built its explanation
  from `cleanText(scrubShapes(text.slice(0, 8192)))` — and a glued key in the first 120 characters is not cut
  by that pass, so the card received 「…未读（nnnn…AKIAABCDEFGHIJKLMNOP…）」: the road that exists to refuse
  unreadable bytes re-echoed one in prose (measured on a 300 KB answer whose head carried a key). The guard is
  asked of the quote now; if it fails, the card gets the fact and nothing else. Row: *"the sentence that
  replaces a body does not quote the key inside it"*, red at "the dropped body came back inside its own
  explanation", with its negative half — the same key at a boundary is cut and the sentence keeps its quote,
  because a guard that removes text it cannot read must not also remove text it already read.
- **One fixture, two limits.** Writing that row first served 16 KB of filler in a *query string* and measured
  the transport's request-line cap instead of the scrubber (`a blob with nothing credential-shaped in it was
  thrown away`); the fixture is served by name now. Same family as the `{ body: "text" }` trap above it — a row
  fails for a reason that is not the code, and the message does not say so.
- **A readiness gate satisfied by the thing a row is trying to catch.** The veil row waited on `${status}`
  being non-empty; the page writes 「正在获取二维码…」 before the awaited `/qr` answer resolves, so under a
  concurrent run it raced past the veil and read `qr fresh` — red inside a full suite, 4/4 green alone
  (measured by the re-review, reproduced here). It waits for the refused-address sentence now, which does not
  weaken it: `guarded` writes that line beside the veil, so reverting the `veil(...)` call still reddens the
  box assertions. Also pinned here, from the same lane: the sign-in page's `/end` route, its 409-after-`done`
  half and `settle()` all have named reds, and a forged `why` cannot overwrite a settled `state.error`, arrives
  bounded (300) and control-character-free, and has its literal key masked.
- **Three smaller ones, one of which this loop broke and a row returned.** A re-review found `countable(-5)`
  answering -5 while `balanceOf(-5)` answered null — one question, two floors — so the non-negative test was
  pulled into `exactlyWhole`. On the copy run an eight-week-old row refused it: *a negative remaining quota
  keeps the free-model row instead of dropping it*, because the activities endpoint sends a negative to mean
  "no number" and `runningActivities` must keep that campaign while dropping the one that says 0 (2026-11-27).
  A sentinel and an unreadable string cannot be the same answer. The floor is out of the predicate again —
  it says only "can this be written down" — and both sides are now asserted, `countable(-1) === -1` beside the
  range cases; the sealed-container list
  gained `application/x-zip-compressed` (it was landing on the readable side, which is the safe direction —
  bytes rewritten rather than a key shipped — but it is a container); and `the ${label} cannot be lstat'ed`
  reason in `native-packages.mjs` is **unreachable by construction** — the manifest is read first, so the
  directory exists — and is kept as a defensive arm, said here rather than left for someone to write a row
  against a branch no input reaches.

- A fifty-eighth read (2027-01-01): the lane that mutation-checked this loop's own two commits, and the lane
  that walked the sign-in page as a protocol. Nine findings between them; one P0 was the run of `713afb5`
  itself, already fixed forward by `4b5863e` and confirmed here from the job log (`windows`: `438 !== 511`).
    Eight bullets.
- **The road rewrote a body it had truncated.** Last round replaced one 8192-character cut with another: the
  chat refusal road sliced the answer at 64 KiB, scrubbed, and deleted `content-length` — so a benign 100 KiB
  refusal arrived cut at 65,536 under a type that no longer parsed, "byte for byte at any length" being false
  past a number no row had ever fed (the fixtures topped out at 20 KB; the re-review measured
  `102455 → 65536`). The road now reads `MAX_REFUSAL_BODY` (256 KiB) in **one** pass — `scrubShapes` takes a
  `limit`, so there is one shape table with two reaches rather than a second copy of it — and anything past
  that reach is answered with a sentence in a JSON envelope: the status is kept, the type is the one the body
  is, and the bytes are not sent, because a caller must not rewrite what it has not read. Rows: *"a refusal
  past the reach is answered with a sentence, not with a slice"* and the existing *"a long refusal is not cut
  to the scrubber's reach"*, which is now true of one pass instead of of a windowing.
- **A boundary that re-joined was not the leak.** The review reported that a credential split by a forced
  window cut was put back together by the join, and wrote the fix around that. Measured on this tree, the
  mechanism is different and worse: the window had *truncated* the tail, which is damage that happened to look
  like a cut; every shape arm is anchored (`(?<![0-9A-Za-z])` … `(?![0-9A-Za-z])`), so a key glued inside an
  unbroken run of letters is not a token to the pass **at any reach** — one wide pass hands `q…q` + `AKIA…` +
  `z…z` back whole, and so it did for the `sk-` spelling and for a JWT (three shapes, measured). So the road
  refuses to ship what it cannot bound: `hiddenShapeRun` looks for a run longer than a served field
  (`MAX_SERVED_FIELD_CHARS`, 512) that carries a credential marker anywhere inside it, and such an answer is
  replaced by its sentence. Row: *"a credential glued inside a run the pass cannot bound is not shipped"* —
  three keys, the refusal status kept, and the negative half: a 16 KB run with no marker in it is still the
  vendor's own bytes. Deleting the `hidden` term reddens it with the key sitting in the body.
- **The windowing lost a character per boundary, and its comment said that was prevented.** A newline or a
  space landing exactly on the window edge made the window `MAX+1` long, and the pass sliced its own output
  back to `MAX` (measured: 8243 in, 8242 out; control: at `edge-1`, nothing lost). It dies with the windowing
  above, which is the reason to write the sentence rather than keep the guard: the code had a comment
  asserting the case it did not handle.
- **An allow-list is a deny-list wearing a hat, and this one wore it twice.** The container carve-out was a
  substring test, so `application/zipper`, `application/pdfs` and `application/pdf2` walked out unscrubbed for
  beginning with a word on the list. A media type is one token, so the token is compared now (parameters
  stripped, the families matched as prefixes because `image/*` is a family, the sealed types matched exactly).
  Row: *"a media type that only starts with a container name is still read"* — eight readable spellings (none,
  xml, octet-stream, ndjson, problem+json, html, zipper, pdfs) and five containers left byte-identical.
- **A gate that answers with the wrong sentence has no row that can pin the right one.** The staged-package
  check added last round lstat'ed `bin` *before* the arms that name its trouble, so a missing directory read
  "cannot be lstat'ed" and the gate's own `no bin directory` reason became unreachable. The first fix let
  ENOENT fall through — which reported `bin/<file> missing`, the file-level sentence for a package with no
  directory at all — and only the row caught that. `native-packages.mjs` now says *no bin directory* for the
  directory, keeps `bin/<file> missing` for the file, and the row asserts both, plus the restore.
- **A true statement about the wrong door, and two cosmetics.** Entry fifty-six explained that an AWS id rode
  free because `credentialMarks` wants 24 characters including a lowercase. The arm's bound is real; it was
  never the door — the live road called `echoesIn`, which reaches neither marker. The sentence is rewritten to
  say which thing was measured. Also: the loop added to `native-packages.mjs` was indented at 2 inside a
  4-space block (the style gate asks only for multiples of two, so it passed), and the long-refusal row's first
  assertion dumped 20 KB of actual/expected into a CI log; it compares lengths now and names the promise.
- **The page's own ending never reached the listener** — the other lane's P2, and a rule the file had already
  written for a sibling road. `fail()` paints the screen a person ends on, but the replaced-code road and the
  too-large-body road left `state.stage` at `"waiting"`, so magpie sat on the page for the listener's whole TTL
  and answered 「登录已取消」 to a sign-in the person had watched fail (measured in headless Chrome with a second
  driver on the same URL). `POST /end` carries the page's sentence into the listener's state — one writer of
  `stage`, a 409 once a token is held, so a success cannot be undone — and the row that proves it is a
  **browser** row asserting the host's answer, not the DOM. See the fifty-seventh entry for its three P3s.
- **What the evidence lane found standing.** 16 mutations, 16 named reds, zero thrown errors, zero greens;
    33 rows run three times unmutated with no flake; and every figure in the last two entries re-derived
  independently — node 771/771 with builds, bun 757/14, packed suite 771 inside an install, clone 771/762/9 and
  771/748/23, packed 456,831 B over 17 files, suite-restored 870,721 B / 24 files, tests 54.1 %, `^test(`
  26/118/558/28/25/16, "Eight/Five/Seven bullets", 0 sweep holes over 19 groups, `AKIA` + 16 dropping 0 of 23
  catalog rows, CI green at `658ca5b`/`a70ad4a` and red at `07d72c1`. One number did not reproduce: `go test
  -count=1` at 2.812 s arrived as 4.011 s on a box at load 34 — box state, as both entries say. `ISSUER_KEYS_RE`
  is safe as a module-level global (only `.replace` uses; no control characters in the file; `abcghp_…` kept,
  `ghp_abcdefghij` cut), `unservableRow`'s variadic form is clean at all three call sites, and the rename
  cannot write the credential it removes: `normalizeModels` forces the entry to carry the id its key names
  before either gate runs.

- A fifty-seventh read (2027-01-01): the sign-in page and the card, walked from the protocol side instead of
  the reader side. One P2 and three P3, and the P2 is a promise the file had already made for a sibling road.
  Five bullets.
- **A page that has stopped asking owes the listener its last word.** `fail()` paints the screen the person
  ends on, but two of its three roads — the code replaced four times, and the body the listener called too
  large — never reached `wait()`: measured in headless Chrome with a second driver on the same URL (what
  opening the link in two windows does), `#bad-why` read 「二维码已被多次替换」 while `state.stage` was still
  `"waiting"`, so magpie sat on the page for the listener's whole TTL and answered 「登录已取消」 for a sign-in the
  person had watched fail. The file already states this rule for the vendor-refusal road — *"left unsettled,
  the host sat on the page for the listener's whole TTL"* — and the page's own ending had not been given it.
  `POST /end` is the word now: one writer of `stage` (the listener), the page only says it stopped; a
  finished sign-in cannot be undone because `route()` refuses everything with 409 once it holds a token, and
  the worst a script on a leaked URL gains is cancelling a sign-in the person could already cancel by closing
  the tab. Rows: *"a page that ended on its own failure screen tells the listener so"* (listener level,
  including the 409-after-`done` half) and *"a code replaced out from under the page ends the sign-in for the
  host too"* (Chrome, asserting the screen first and the host's answer second). Removing the route reddens the
  first at "the page's own ending was refused"; removing the `post` reddens the **second** at "the host is
  told the sign-in ended, not left for the TTL" — which is the point of writing it as a browser row.
- **A figure the card cannot write down exactly is not a figure.** `balanceOf` refuses a float because points
  are whole; past 2^53 the same argument reaches an integer. Measured through `usage`: the answer's
  `9007199254740993` drew 「9007199254740992 点」, `1e21` drew 「1e+21 点 可用」, and a 300-digit run drew
  「1e+300 点」 — a number the vendor did not give, in a spelling nobody reads. `exactlyWhole` is one predicate
  now, read by the balance road and, through `countable`, by the two activity quotas — and the third site is
  not decoration: bounding only the printing would turn a stated-but-unwritable `remaining_quota` into
  「免费使用中（不限量）」, which is the over-claim the endpoint already refuses for `0`. Rows: *"a balance the card
  cannot write down exactly is not a balance"* (four hostile spellings refused, `9007199254740991` kept, so
  the bound costs no real figure) and *"an activity quota the card cannot write down is dropped, not drawn as
  unlimited"* (`remaining_quota: null` still answers 不限量 — that reading is untouched, and stays documented).
- **A comment that refused what the code reads.** `numOf`'s header listed full-width digits among the things
  the decimal guard rejects; the fold on the next line — and `balanceOf`'s own `foldDigits` — reads them, on
  all three roads, deliberately, with three rows holding it. Measured: `numOf('１２３') === 123`,
  `secsOf('３６００') === 3600`. The sentence is fixed (the guard refuses hex/binary/exponent *strings*; a
  folded decimal is the figure it says), because the next reader who "tightens `DECIMAL_TEXT` to match the
  comment" would break the wait, the balance and the model size at once. No row was needed; the behaviour was
  already pinned, the prose was the defect.
- **The box that promised a code it had refused.** `guarded()` writes the QR box's veil only on the branch
  that parks an answer for the *other* tab, so on the tab the person is looking at, a refused image URL left
  `#qr` with class `qr fresh` and 「正在获取二维码…」 under a status line that correctly said 二维码地址不可用 — the
  blank-box lie `img.onerror` was written against, arriving by another road. Measured in Chrome against
  `http://127.0.0.1:9/x.png` (the page's own `safeQr` refuses it; a loopback decoy logged zero requests). The
  branch veils with its own sentence now, and makes the box the redraw click that sentence names; row *"a code
  the page will not draw is veiled with its own sentence"*, red at "the box says nothing about the code it
  will not show".
- **The row that could not fail, and the reach that was checked.** `test/plugin.test.mjs`'s superseded-code
  row asserts two regular expressions against the page's **source** — that the bound of four is written, and
  the branch that reads it. Nothing drove the four replaces, so nothing could notice that nobody was told.
  Fixed by the browser row above rather than by deleting the text checks. The rest of the road was walked and
  found standing: a `Host:` that is not this origin is refused before routing (raw sockets — `fetch` drops
  `Host`; a name resolving to loopback therefore gets 403), a cross-site `Origin` and a no-`Origin` POST are
  refused, no non-JSON body reaches a route (415), one `LISTEN` on 127.0.0.1 with the LAN address
  `ECONNREFUSED`, a `javascript:`/`file:`/plain-`http` QR URL never reaches `img.src`, vendor prose lands in
  `textContent` only (an `<img onerror>` message rendered escaped), a done-without-token answers `error` on
  both tabs and never paints the success screen, an overlapping poll answers 429 while the first still
  answers, the send and submit budgets bite (8 sends at `maxSends: 3` → 3 vendor calls), and 144 combinations
  of (general balance, agent balance, quota, check-in) violated neither half of the card's error promise.
  One thing stayed unmeasured: a race between a settle and a later `state.error` overwrite that the reviewer
  could not produce deterministically — reported as unmeasured, not as a finding.

- A fifty-sixth read (2027-01-01): the lane that re-read this loop's own two commits found that the chat road
  it had just hardened had three doors still open, and that one of the round's claims was a green for a check
  that ran nothing. One P1, four P2, four P3. Eight bullets.
- **The header deletions had no assertion on the arm that needed them.** The fifty-third entry said "both are
  deleted on both arms, with an assertion each". Deleting only the two `headers.delete` lines from the
  passthrough arm: 762 tests, `pass 761 fail 0 skipped 1`, exit 0 — the gate arm was pinned, this one was not,
  and the sentence had been written from the code rather than from a red row (2027-01-01). The row now feeds a
  403 that arrives with `content-encoding: gzip` and a stale `content-length` through the same road and
  asserts both are gone; reverting the fix reddens *"a client gate on the chat path reads the way the card
  reads it"* at "a passthrough rewrite still announced an encoding".
- **An allow-list is a deny-list wearing a hat.** The readable set was `json|text|event-stream`, so a 403 with
  *no* content-type, an `application/xml` page from whatever sits in front of the vendor, or an
  `application/octet-stream` answer was handed back whole — the same key-and-phone sentence the last round
  fixed, arriving through a header the endpoint does not even set (measured through a loopback listener). The
  road now reads everything at a refusal status except a type that names a *container* (`multipart`, image,
  audio, video, font, pdf, zip, protobuf, grpc, wasm): a refusal has no payload anyone asked for, while
  buffering a container to hunt for a sentence destroys it for the price of a guess, and none has ever been
  seen here. Row: *"a refusal is read whatever it calls itself, and a container is left alone"* — it asserts
  the credential is gone in all three shapes *and* that the sentence survives, and that the multipart body
  still contains it; restoring the allow-list reddens it at "with no content-type at all: the refused key
  reached the card".
- **The scrubber's reach became the answer's length.** Reaching for `scrubShapes` on that arm meant a 20 KB
  plain-text refusal arrived 8,192 characters long under an unchanged `application/json` header that no longer
  parsed — the guard mangling what it was asked to protect — and a credential parked past the reach rode out
  whole. `scrubWhole` windows the same pass at a newline, else a space, so no shape rule is cut mid-token; a
  token that is itself split by whitespace across a window boundary survives, recorded as a known unknown
  rather than claimed covered. Row: *"a long refusal is not cut to the scrubber's reach"* (byte-for-byte for a
  benign body, the key gone and the tail intact at 12,000 characters), red at "a benign refusal arrived
  truncated to the scrubber's reach" when the road goes back to the capped pass.
- **One issuer list, not two copies.** The last round added `ghp_`, a Slack-style prefix, `AKIA` and `AIza` to
  the model-table gate and left `scrubShapes` without them, so 「upstream said: AKIAABCDEFGHIJKLMNOP is not
  permitted here」 reached the card whole while the identical string in a model id was refused — the defect the
  entry *above it* reports, reproduced one file over. `ISSUER_KEYS` is now one source read by both roads, and
  the built-from-string regex is checked by a row, not by eye (the doubled-backslash trap in AGENTS.md).
  Row: *"the card cuts an issuer-prefixed key, not only the catalog table"*, which also pins the cheap side
  (`DeepSeek V4 Flash`, `gpt-5-codex`, `akia-not-a-key-here`, `AIz-a-fine-name`, `gha-runner-model` all
  survive) and drives one shape through the real chat road; deleting the arm reddens it at "an AWS access key
  reached the card whole".
- **The row's own key was never asked.** The fix gated each row's `id` and `name`, and the re-review handed the
  table `{ "<jwt>": { id: "clean-model" } }` — served, on both roads, because the row's fixture made the key
  equal the id so it could not fail. `unservableRow` now takes every name a row can be served by, the map key
  included, and a 9,000-character key goes with it. Row: *"a credential in the table's own key is not a
  model"*, red at "a JWT: the config road served the table under it".
- **A platform term no machine could reach.** The Windows guard added after CI (`t.goos !== "windows" &&
  process.platform !== "win32"`) lived in a row that is *skipped* on Windows, so deleting the second term
  turned nothing red anywhere: 116 tests, 116 pass (2027-01-01). `modeGuarded(t, platform)` is a predicate of
  its own now, and its truth table — Linux target on a Mac host asked, on a Windows host not; Windows target
  never; no-OS target asked — is asked on any machine from one row.
- **The staged package's `bin` could be the link.** The rule "a gate file behind a link is not that file" was
  written for the seal and the manifest, and `checkPackages` asked it of the staged *file* only: point
  `native/packages/<pkg>/bin` at a private directory holding one clean build and the gate printed `present`
  while npm packed the link's target (2027-01-01, from the lane that read the round's own fix back). Both
  directories are lstat'ed now; the existing staged row asserts the link at each level and that restoring it
  reads `present` again, and reddens at "a bin directory that is a link passed for a staged directory".
- **Two lists across a language boundary, and no row between them.** `FORWARDED` (JS) and `forwarded` (Go)
  name the same four headers and nothing compared them, though the hop limits on the same boundary have had a
  comparing row since 2026-12-19: adding a name to `FORWARDED` alone turned no row red, so the fallback would
  ship a header the proxy refuses. A new row reads `main.go` and asserts the two sets agree. The same pass
  closed two claims of the last round: the `carry` call site in `chatTransport` is pinned without a child
  process (the stated reason — "it needs a live transport, which the stub file cannot have" — was false;
  handing `testables.chatFetch` the transport runs the real road over a loopback listener), and the stream row
  that used to go red through a thrown `SyntaxError` now fails on an assertion that names the promise.
  Measured figures corrected: `go test` is 2.671–3.213 s on this box under load (the 2.500 s in the last
  commit message was a quieter moment), the lock's 120.03 s is the *give-up* and not the recovery, and the
  suite is 770 tests now (558 in `test/plugin.test.mjs`, 118 in `test/native.test.mjs`).

- A fifty-fifth read (2027-01-01): the roads where one resource has two owners. Two P2 and three P3, and the
  first of them is the same defect this file has described for a hundred entries — one table, two readers.
  Five bullets.
- **One model table, three owners, and the live road asked a different question.** The `config` hook has asked
  `unservableRow` of the person's `provider.codar.models` since the last round; `provider.models` — the answer
  magpie actually renders — asked only `echoesIn`, which never reads `modelCredential` and has no length
  bound. Measured 2027-01-01: an AWS-shaped id (`AKIA` + 16) was served whole as a model name *at any length*
  (the *road* never asked it — `echoesIn` reaches neither `credentialMarks` nor `catalogCredentialShaped`, so
  the arm's bound (24 characters with a digit, an upper and a lower) was true of the arm and was not the
  door), and a
  credential parked behind 9,000 filler characters was served whole too — while `config` dropped both rows.
  One shared function now answers both roads (`lib/internal.mjs`, `MAX_SERVED_FIELD_CHARS = 512`), and the live
  road keeps the catalog's own two answers rather than copying the config road: an id that no request can ask
  for costs the record, a name that carries one costs the word and falls back to its id — which is why the id
  is gated *first*, or the rename writes back the credential it was removing. Row: *"the live model road
  answers this table with the catalog's two rules"*; deleting the id loop reddens it at "an AWS-shaped id: the
  live road served a record config drops", deleting the name trigger at "…the credential rode into the served
  name". A uniform-delete version was tried first and turned a green red ("the name fell back to the id") —
  copying the other road's refusal wholesale moves the expensive side. Against the real catalog: 0 of 23 rows
  would drop, longest id and name 27.
- **A key spelled with a character reference was a key to send.** `tokenOf` refused only a *wholly*
  entity-encoded run, so `&#101;eyJhbGciOi…` came back 133 characters long and went out as `apiKey` and in an
  `Authorization` header, while `echoesKey`, `cutKey` and `scrubShapes` on the same bytes said "this is the
  account's credential" — and `unusableKey`, which is `raw && !tokenOf(auth)`, answered *false*, so the person
  was told nothing was signed in when the credential was sitting in the file. Any entity reference now
  disqualifies a key (percent signs are left alone: an opaque key may carry `%20`, and a whole percent run is
  already refused by the other arm). Row in `test/token-rules.test.mjs`: *"a key spelled with a character
  reference is not a key to send"*, red at "an entity-spelled key was handed out to send"; it also pins both
  other directions (an ordinary key still sends, `opaque%20key%20value` stays).
- **A proxy killed between `listen` and the ready write leaves a directory no sweep will ever take** — recorded
  as a known unknown, not patched. Three sweeps of a 24-day-old `codar-plugin-*` holding only `proxy.sock` (or
  only `ready.json.part`) removed it on the first pass and then never again, because a non-empty directory is
  only death when `ready.json` says its proxy died, and two rows pin that on purpose: proving a socket dead
  needs a connect, which this file already measured cannot tell a wedged live proxy from a dead one, and
  guessing deletes a live proxy's socket. The three real leftovers on this machine all carried a ready file, so
  the class is rare; the cost is a directory and an inode, not a credential.
- **The Windows per-user root's comment promised a protection it cannot deliver.** `tempRoot` runs only when
  the temp is shared *on Windows*, and this repository measured in the previous round that Windows reports
  `0o666` for every writable file whatever `chmod` was asked for: what makes that directory private is that
  `%LOCALAPPDATA%` belongs to one user, and the 0700 is defence in depth for a POSIX run of the same code. The
  comment says so now. The same probe found a link planted at `<LOCALAPPDATA>\codar-plugin` was followed, with
  the `chmod` landing on the *target* — not exploitable (only the same user could plant it, and that user
  already reads the real private directory), but the file's own rule is "a gate file behind a link is not that
  file", so the root is refused and the shared temp returned, which is the answer `tempIsShared` declines the
  start over. Row extended in *"the temp root is per user on Windows…"*; deleting the refusal reddens it at "a
  planted link was accepted as the private directory". The first version of that extension then did the very
  thing the previous commit's message says twice: it asserted `0o777` on the link's target on every platform,
  and the two Windows jobs went red with `438 !== 511` (libuv's 0o666 for any writable file), naming a
  non-bug. Fixed in the follow-up commit, where the Windows arm asserts instead that the refusal left the
  target's reported mode where it was (2027-01-01, CI).
- **"One shape gate, both roads" named two roads and there were three.** The manual's sentence covered the
  vendor list and the `config` table; the models hook was the third, and it was the one still open. The
  sentence and the section it lives in now name all three — the documentation was the cheap place to have
  caught this one, and it was the last thing to change.

- A fifty-fourth read (2027-01-01): the second evidence lane, which read the last two rounds' fixes back and
  found one of them able to spin, one claim attributed to the wrong file, and a coverage sentence that
  described a gate that never looks at the thing. Seven bullets.
- **The stale-lock takeover could burn a core forever.** `withLock`'s takeover branch was `if (stale) { try {
  unlinkSync(lock) } catch {} continue }` — the elapsed budget and the sleep both lived in the *other*
  branch. Measured with the lock in a directory the writer may not unlink: 97.7% CPU, still spinning after a
  minute, where the honest answer is "`builds.json.lock` is held by another build", exit nonzero. The wait is
  now bounded and resting in both branches, and the ordinary leftover still recovers (measured at exactly
  120.03 s against a 120 s budget — the attribution was wrong, and the re-review measured the
  two halves apart: an ordinary leftover recovers in 0.01 s (age past the staleness bound), one
  aged 60 s waits 60.02 s and writes, and 120.01–120.02 s is the *give-up*. A leftover stamped
  at the same instant as the wait is a coin flip between the two — 4 runs, 2 wrote at 120.00 s
  and 2 threw at 120.01 s — because recovery time is the budget minus the age, and the budget
  and the staleness bound were set equal. The refusal is the safe side and is left as the
  answer; what changed is this sentence (2027-01-01).
- **"A symlink at the seal made `--check --strict` say `present`" was the right attack on the wrong file.**
  A re-review read the gate's own call graph: `--check` does not consult `native/builds.lock.json` at all —
  `sealProblems` has one non-test caller, `scripts/release-digest.mjs` — so the five `present` lines came
  from the *manifest* (`native/bin/builds.json`) behind a link, while the seal link is what defeats `--seal`
  (the write-through) and the tracked record. Both refusals are in place and each names its own path; the
  sentences in the last entry and in AGENTS.md and CONTRIBUTING.md said "the seal" where the manifest was the
  file, and say which is which now. A pushed commit message cannot be corrected without rewriting history, so
  it stands and the docs carry the fix.
- **`--check` never looks inside a staged package.** The footprint section claimed the new mode refusal plus
  the stated modes "cover `native-packages --stage`". Measured: `chmod 777` one staged binary, leave the
  build beside it at 0755, and `native-packages --check` prints `present`, exit 0 — it compares bytes, never
  the mode of the file it is about to ship. `checkPackages` asks the question itself now (non-Windows, for
  the reason two bullets down), and the staged row's own mutation answers it.
- **The mode rule is not asked where chmod is a no-op — in either direction.** It is not asked on Windows,
  where libuv reports 0o666 for every writable file (the previous round's red CI, now a row). It is also
  *vacuous* on the volumes that report a fixed mode: an exFAT image built for this review answers `700` for
  every file whatever was chmod'ed, and so does an SMB mount — no false refusal, but nothing learned either.
  The rule is therefore a Unix-filesystem rule, said plainly rather than written as if a mode were a fact
  about the file everywhere.
- **"Every writer states its mode" was written before one of them did.** `scripts/tarball.mjs` created its
  install tree and scratch directories with a bare `mkdirSync`, so under `umask 000` a release run built 0777
  trees inside the gate's own scratch. Both state 0700 now. `build-native.mjs` rewrites `go.mod` with a plain
  `writeFileSync`, which *preserves* the existing mode — that one is left alone and recorded, because a
  rewrite that keeps the file's own bits is not the hole this sentence was about.
- **The config gate learned the four issuers it was missing, and one door stayed shut on purpose.** A probe
  walked shapes `catalogCredentialShaped` does not know: `ghp_…`, `xoxb-…`, `AKIA…`, `AIza…` were served
  whole. Those prefixes are literals another vendor's documentation spells out, so they joined the shape list
  anchored and case-exact, with rows for the lookalikes that must survive (`akia-not-a-key-here`,
  `axoxb-likename`, `gpt-5-codex`) so the widening cannot eat a name the way the last round's `cutQuoted`
  widening ate prose. The padding door (a credential past the gate's 8,192-character reach) is closed by the
  512-character cap added last round. Two things remain and are written as remaining: an **opaque** token is
  invisible to this hook because the account's key never reaches `config`, and a legitimate id that *is*
  shaped like a bare hex digest is cut — the cheap side of the ledger, pinned as measured.
- **The race row could not fail on demand.** "Three builds, one entry" was real but probabilistic: with the
  lock removed the revert went red 2 times in 3 (9 in 12 in a tight loop), because whether three `node`
  processes start together is the machine's business. The row is now a barrier — all three children wait for
  each other before their read-modify-write — plus a second half that holds the lock deliberately and asks
  whether a writer waits for it, which is red every single time the lock is missing. Measured after the
  change: three reverts, three reds, naming two different assertions.

- A fifty-second read (2027-01-01): the evidence lane came back with the previous commit's own regression,
  found on CI rather than at the desk, plus three sentences to take back. Five bullets.
- **`07d72c1` turned both Windows jobs red, and the mode rule it broke is the one that commit added.**
  `if (self.mode & 0o022) → "writable by group or other"` looked harmless on a Unix gate, but libuv reports
  *every* writable file on Windows as 0o666 whatever `chmod` asked for, so on that platform the arm refuses
  every build the plugin ships — in CI and in a user's install alike. Worse than a red job: the row that
  went red was not the mode row at all but the source-freshness assertion that runs after it
  (`The input did not match /source cannot be read/, actual: "is mode 666, writable by group or other"`),
  so the failure named the wrong thing while the real rule sat unreported. The arm now carries the same
  platform guard the exec-bit arm beside it has had from the start (`t.goos !== "windows" &&
  process.platform !== "win32"`), and the row chmods its own win32 fixture to 0666 and asserts the mode
  sentence is *not* what comes back. Deleting that guard turns the row red in a second on this machine —
  the first version of the fix had no such row and the mistake would have walked straight back out.
  Two things this says about the loop: a rule about file modes is a rule about a platform, and a Unix-only
  desk cannot see it; and a gate that fails *after* another assertion's message is a gate whose red is
  somebody else's bug.
- **A shipped absolute that a scanner had already disagreed with.** CONTRIBUTING's footprint list said
  "nothing shipped today holds a credential-shaped string". `lib/internal.mjs` ships `KNOWN_JWT` — the
  synthetic three-segment sentinel the scrub tests are built around — and this project's own key-independent
  gate calls it credential-shaped, correctly. The sentence is now what is actually true: no shipped file
  holds a *live* credential, and shapes are carried on purpose, which is the same reason magpie's panel
  flagged the package in 2026-12-17 and the same reason the fixtures are not obfuscated to quiet it.
- **One "measured" that was measured by hand and never pinned.** The same list claimed three concurrent
  catalog generators converge leaving no temp file. It is true — the writer is `wx`+rename — but no row
  runs three generators; the nearest rows are a single generator's temp-symlink case and this round's
  three-way `recordBuild` race, which is a different file. The sentence now says who measured it and that
  no row does, instead of leaving the next reader to look for one that does not exist.
- **Two doors on the config gate, one closed and one written down.** The re-review probed shapes the new
  `catalogCredentialShaped` call misses and found them: a credential parked behind 8,300 characters of
  padding is past the gate's 8,192-character reach, and an opaque random key has no shape at all. The first
  is closed on length — no model id or display name is anywhere near 512 characters, so the length that
  hides a shape is itself the reason to drop the row — and is a row that turns red with the length check
  removed. The second cannot be closed here and is now stated where it will be found: the gate that could
  name an opaque token is `echoesKey` against the account's current key, and the `config` hook is not handed
  that key (it lives in `plugin-auth.json`, which the host passes to the auth hooks), while the vendor road,
  which does hold it, asks it. The row pins the limit as well as the fix, so the boundary is a test and not
  a memory.
- **And one thing the lane measured about this round's own lock row:** without `withLock` it goes red 2
  times out of 3, because the race depends on when the three children read the manifest. It is a real
  regression test with a flaky revert — which is the same shape as every other timing row in this file, and
  is written here rather than claimed as a proof.

- A fifty-first read (2027-01-01): the credential's life outside the process. No lane had read every byte
  the plugin writes and every string it lets out; this one came back with one P1, two P2 and four P3, and
  the P1 is in the gate that was made a tracked file one round after it was invented.
- **The release seal followed a symlink, so the gate could be made to bless swapped bytes.**
  `inspectTarget` had learned on 2026-12-31 to ask "is this path really mine?" of a binary — a *directory*
  named like a build was refused, a pointer was not — and the two files that decide what the gate believes,
  `native/builds.lock.json` and `native/bin/builds.json`, were read and written by name with no such
  question. Measured in a copy: point the seal at a forged manifest, flip one byte of the amd64 build (exec
  bit and mtime preserved), and `--check --strict` prints five `present` lines and exits 0 while the
  committed blob still hashes to what `git ls-files` reports; `--seal` writes **through** the link into the
  victim file. Now both paths are refused when `lstat` says link, on the read side *and* on the write side,
  and `sealProblems`/`manifestProblems`/`writeSeal` each name the path rather than advising a rebuild.
  Pinned by a row that plants the link, reads the verdict, and checks the victim still holds its own bytes;
  deleting `isLink` turns it red at "a manifest that is a pointer was read as the directory's own record".
- **Nothing on the JS side stated a file mode, so the umask decided who else could write the plugin.**
  `writeFileSync` and `mkdirSync` take `mode & ~umask`: under `umask 000` a build run left `native/bin` at
  0777 and the binary the plugin spawns at 0777, `catalog.mjs` wrote the ES module `index.mjs` imports at
  0666, `native-packages --stage` staged world-writable package directories (only the binary inside was
  pinned), and the Windows per-user temp root — where the tcp ready file carries the proxy's nonce — arrived
  0777. `--check --strict` said `present` through all of it. Every writer states its mode now (0755
  directories, 0644 records, 0755 binaries, 0700 for the runtime's own root), and a build that carries
  `S_IWGRP|S_IWOTH` is refused as *"writable by group or other"*. The row runs under `process.umask(0o000)`
  and asks both directions: 0777 is refused, the same bytes at 0755 are a build again.
- **One credential gate, two roads — and the config file was the road nobody asked.** The vendor's model list
  has refused a credential-shaped id or name since 2026-12-20, and the `config` hook has renamed a *name*
  that repeats the key since 2026-11-29; the person's own `provider.codar.models` table was merged with no
  shape question at all, and the rename re-landed the same value because it renames to `String(m.id ?? k)` —
  which *is* the credential when the id holds it. Measured: a JWT pasted as a model id stayed in the host's
  table, was served as its name, and would have reached the card, `magpie models` and any screenshot. One
  gate now asks both roads, and it costs the model, not the provider: 24 rows survive out of 27. Reverting
  it turns the new row red at "a JWT is not a model id".
- **Three builds at once left one entry.** `recordBuild` read the manifest, merged one name in memory and
  rewrote the whole file, so three concurrent `--all` writers last-won (measured: `one.bin` and `three.bin`
  each saw 0 entries; the file ended with one). A torn file was already refused, which is why this is
  reported rather than feared, but "the manifest names two of five builds" is a gate answering about a tree
  it has not seen. It takes a `wx` lock with a two-minute stale bound and writes `wx`+rename now; the row
  runs three children and asks for three entries and no leftovers.
- **The proxy child's last stderr line was kept verbatim, and it went into an error string.** Captured, not
  forwarded: nothing prints `failWhy` today — `usage`, `checkin`, `models`, `refresh` and `login` all swallow
  `NativeUnavailable` by name, and stdout/stderr were measured to carry 0 hits of a fixture token through
  every hook. But `CODAR_PROXY_BIN` may name the *desktop's* binary, whose stderr nobody here has reviewed,
  and this file's own rule says a sink that prints prose must reach for `scrubLine`. It is scrubbed where it
  is kept and where it is used; the row feeds a start failure that carries a JWT and asserts the reason
  survives while the credential does not. Reverting the scrub prints the token in the failure message.
- **Two findings closed as recorded instead of fixed.** The plugin reads `~/.codar/config.json` and never
  its mode: a copy left 0644 by the desktop, a restore or an rsync is signed in from without a word (this
  machine is 0600 inside a 0755 directory, and the plugin writes nothing there — `grep -n "node:fs"
  index.mjs` is empty). Chmodding a file that is not ours is wrong; a card sentence about it was judged a
  fourth guess about who owns the mode, so it is a known unknown. And `CODAR_OFFLINE=1` has no runtime
  reader: it is a harness convention enforced by `withFetch` and by the style gate that checks every CI step
  and script sets it. Making the runtime obey it would let one stray shell variable delete the provider
  silently — the lane that found this reached the vendor with a *fixture* token from a hand-written script,
  which is exactly the mistake `withFetch` already refuses inside the suite.
- **The lane's own cross-report did not reproduce.** It flagged a check-in answering 「今天已领」 over a body
  saying 「token … 无效」 beside a `retry_after`. Re-measured both ways at this HEAD — that body on every
  route, and that body on the POST with `isSigned: true` on the status route — the answer is
  `{"outcome":"failed","message":"token … 无效（约 1 小时后可重试）","until":…}`: the refusal is read and the
  wait is carried. What the lane can have seen is the day row following the status endpoint's own boolean,
  which is the silence already on the books, and its sentence says so.
  Numbers this round moves: three new `test()` rows, so the suite is **760** (`^test(`: guarded 26, native
  115, plugin 551, signinpage-ui 28, style 25, token-rules 15), and `AGENTS.md` is 65,180 B — under the
  budget for the first time in four rounds, which is not the same as whole.

- A fiftieth read, the re-review of `dd5357a` (2026-12-31 review): five bullets, four of them about
  sentences this loop wrote about its own fixes, and one about a command that answers green on nothing.
- **The README still offered a green-lie that the commit said it had closed.** `dd5357a` guarded
  `npm run native:test` and wrote a paragraph about checkout-only commands, and the *same* install answers
  exit 0 over `[no test files]` for the `cd native && … && go test ./...` line the shipped README tells a
  reader to run — because that line is the raw command, not the script. The documented line carries the
  `test -f cmd/codar-proxy/main_test.go` guard now, and the paragraph names all three checkout commands
  (`npm test`, `npm run native:test`, the Go line) rather than two of them. Same shape as `native:test`: a
  check that ran nothing must not look like a check that passed, and the README is the one artifact a
  third party actually reads.
- **A fix message sent a person to a script that does not exist.** The new `build-native` line said to run
  `npm run native:build`; this package has `native`, `native:all`, `native:seal`, `native:test`,
  `native:pack` — the sentence was written from the flag name, and two lines below the same tool prints the
  real command. It says `npm run native` now (with `native:all` for a release), and the row that pins the
  sentence goes further: it extracts every `npm run …` phrase from the tool's own output and asserts each is
  a key in `package.json`, so the next hint written from memory is caught by a test rather than by a reader.
- **Three sentences were true only in the direction the writer looked.** The entry claimed a direct pass of
  `null`, a bare string, an array, an id-less object and an empty id through `modelsOf`; the block had been
  cut by a later scripted edit of the neighbouring rows and the commit was written from the plan, not the
  diff — it is in the suite now, beside the pre-existing repeated-id row. It arrived with one wrong
  assertion of its own, caught by the full run rather than by reading: `modelsOf(null)` was written as
  answering an empty map when it throws, so the row now pins the throw and says why a file that is not a
  list at all should fail loudly (`catalog.mjs --check` is what refuses such a file). The contraction exhibit was written
  with a typographic apostrophe, which `QUOTED_ADDRESS`'s `["']` never matched, so the row the entry cited
  stayed green under the un-fixed regex; it is spelled in ASCII now (and the curly form kept as a second
  assert), which is the spelling that bites. And "`sms:` and `tel:` have rows" was the rule's own comment
  claiming coverage it does not have — those two schemes are cut by the rule and named by no sentence, which
  is said here instead of widened by a fourth guess at what the vendor sends.
- **The remaining asymmetry is now argued from the wire, not from the field names.** The re-review pointed
  out that the comment about "the agent's own credential" describes a token this plugin never holds: both
  balance roads call `request(`${ACCOUNT}…`, { token })` with one bearer, so an agent endpoint answering
  `token_invalid, please sign in again` beside a general read that just returned 200 with a figure is a
  contradiction, not a second witness. Marking it anyway was tried and rejected — it sends the person to
  sign in again and the same pair comes back, while the figure they already have stays drawn. The reading is
  kept, the comment now states the same-bearer fact, and the named-token body is pinned next to the bare-401
  body that has pinned this since 2026-12-22.
- **And the counts the last two rounds quoted, re-measured at `a108b02`** — the tree the lane worked in, which is not the tree that ships this entry (its own pair is in the size notes, and this file has now made that mistake three times): packed 434,489 B over 17 files (twice,
  same sha256); tests 1,566,957 B = 54.5%; the four suite counts 757/748/9 (clone, Node), 757/734/23 (clone,
  Bun), 757/757 and 757/743/14 (with builds); 757 as the per-file `^test(` sum; sweep 297 cases, 228 red, 69
  silent, 0 BADCONTEXT, 0 SYNTAX, 400 s; `--audit` 0 holes over 19 parsed groups of 24 declared; `LIMIT_NOUNS`
  29/29; the five platform packages at 31,068,286 B and 13,085,999 B byte for byte; AGENTS.md 65,497 B
  arriving cut to 65,143 B. Two corrections to carry forward: "style 40/40" is the **two-file** run
  (`style.test.mjs` alone is 25 rows), and the two new `Transfer-Encoding` table entries are coverage, not
  pinned rules — deleting them reddens nothing, because the row asserts the parser's decision over a table,
  which is what a data row costs and is said here rather than counted as a guard.

- A forty-seventh read, the re-review of the two rounds before it, run against `ab1dcc8` (2026-12-31
  review): five bullets, and — for the third round running — most of them about sentences this loop
  wrote about itself.
- **Two stories about the last round's fix did not survive being run.** The first was told from reading
  the code: that the vendor-only fixture shared its `api` object with the listed row, so the row "tested
  nothing". Shallow-ing the spread turns **no** row red, and the reverted hook is caught either way,
  because the assertion reads the stray row's own `api` after the merge has rewritten it. The deep copy
  stays — sharing one object with a neighbour is how a *future* assertion goes blind — but the claim about
  it is now the measured one. The second: the seal was refused by two owners at once (`--seal`'s own loop
  and `writeSeal`'s private digest comparison), so neither could be turned red alone; the CLI pass now
  asks only `inspectTarget`, `writeSeal` asks `manifestProblems` — the same function `--check` uses — and
  unwiring it turns the row red — on its *second* assertion, "and says which byte disagrees", not the
  "sealing agreed…" line this entry first named (measured 2026-12-31: under the revert the first
  assertion stays green because the old arm also refuses, only with the wrong words).
- **The `cutQuoted` line moved where it had to be.** Its anchor named three schemes, so a quoted
  protocol-relative address, a quoted `mailto:` and a quoted `data:` URI went out whole, and a code parked
  in a URL *fragment* was unreachable because only a query was cut. The first answer opened the span on
  *any* word plus a colon after a quote — which is what English prose is full of, and the forty-ninth read
  undid it. What stands is a scheme followed by `//`, a protocol-relative span, or one of the four
  no-authority schemes, of which only `mailto:` and `data:` have rows; a bare address loses a parameter-shaped fragment and keeps a heading
  (`…/guide#安装` survives), and two quoted addresses in one sentence are both cut. Six assertions in one
  row hold that line; one of them is kept as measured rather than as correct — a quote *inside* a quoted address ends the span
  where it stands, so what follows it stays and the sentence keeps a residue. No vendor sentence of that
  shape has been seen.
- **`Transfer-Encoding` had one more fork, and it was in the laxer direction:** Go's `ReadResponse`
  answers `unsupported transfer encoding: ""` for a field that is present but empty, while this parser
  tested the *value* for emptiness, read "no header", and waited for a close that did not come. Framing is
  asked by presence now. The table gained the empty field, ` chunked ` and `chunked ,` (all three agree
  with the measured Go answer), and the entry said earlier that every case names itself under the old
  token split — two of the three do; a capitalised `Chunked` does not, because the split lowercases before
  comparing, and that is written down instead of smoothed.
- **Numbers and wordings, corrected against the runs:** the row that goes red when the awaited stop is
  reverted is "the stand-in proxies stop when their stdin closes…", at 883 ms, not the escalation row —
  whose four-second poll *absorbed* the defect and stayed green at 2.63 s, which is where the earlier
  "2.6 s" came from (that row now asks at the return instead, and goes red at 414, 416 and 418 ms over three
  runs against its own 400 ms bound — the earlier 538 ms was a single cold run; see the forty-ninth read); the transport-off guard's absence is not "only the packed gate" (any transport-off run sees it —
  two rows in a tree *with* builds, not the three this entry first said, and eighteen with the guard
  stripped everywhere); `AGENTS.md` is 65,497 B and now says in its own words that the file arrives cut
  (65,143 B kept — one harness prints the budget as 65,528 B, another as 65,536 B, and the kept figure is
  what reproduces), which the previous entry claimed and the file did not do; the sweep is timed at 398 s, 416 s and 555 s over three runs of one tree rather than
  "seven to nine minutes"; `three gate rows that only run under Node` replaces "Bun-only gate tests", which
  named three rows in the wrong direction; the address gate's comment no longer claims it stops a key
  going "wherever it points" — it reads the *scheme*, and a person's own host, loopback or link-local, is
  honoured by design, now pinned both ways by rows. What did reproduce, exactly — **at `ab1dcc8`**, the
  tree that lane read: packed 423,533 B over 17 files, 24 files restored, tests 1,549,488 B at 54.8%, the
  five platform packages at 31,068,286 B and
  13,085,999 B, the sweep at 297 cases / 228 red / 69 silent / 0 BADCONTEXT / 0 SYNTAX, `--audit` at 0
  holes over 19 parsed groups of 24 declared, `LIMIT_NOUNS` at 29 members with 29/29 red, all four test
  counts and the per-file `^test(` sum of 756, the twelve `until`-against-card shapes agreeing in every
  case with nothing above 26 h handed on, and CI metadata confirming the seal step runs before the suite
  on the macOS job and nowhere else. Those two size sentences are the *lane's* measurement of `ab1dcc8`;
  the tree that ships this entry measures 430,217 B over 17 files (a re-pack of the same tree can come out
  one byte smaller — 430,216 B twice in the re-review) with tests at 1,557,788 B (54.6%). Saying which
  commit a figure belongs to is what kept it from being the `c9870e7` trap, and the re-review caught this
  entry carrying the old pair anyway — see the forty-ninth read.
- **One finding stayed open on purpose.** The lane that walked `closeProxy` found the awaited
  escalation could end the process before the child's `exit` event arrived, which is what `24f3201` fixed
  on `main` a few minutes later; nothing in `ab1dcc8` caught it, which is said here rather than counted as
  the earlier round's win — an unref'd handle plus an awaited promise is not a reason for a loop to stay
  alive, and that lesson is in CONTRIBUTING.md with the run number.

- A forty-sixth read, on the three roads nobody had walked — the proxy's lifecycle, the
  `provider`/`chat.headers` hooks, and the sign-in page's own trust boundary (2026-12-31 review):
  three bullets, and a long list of things that held.
- **One hook did the address rule on half the rows.** `index.mjs`'s config hook applied
  `dropOwnAddress` only where the embedded catalog knew the model id; a vendor-only row — added
  after the last `catalog.mjs` regeneration and already picked by magpie — was handed back
  verbatim, so `providers.json` kept naming `api.claw.speedai.com` under a `provider.api` the
  person had re-pointed to their own proxy, while the models hook moved the same row on the same
  run. The line's own comment promised "the same rule as the models hook". Both arms drop now.
  The row asserts the *absence* of the URL, which is what the rule means for a row there is no
  record to merge into, and it keeps a person's own address where they wrote one. What this entry
  first said about its fixture was wrong: the sibling row shares its `api` **object** with the
  listed one when spread shallowly, and the story told from reading the code was that the merge
  therefore wrote through the pointer and the row could not see the branch — "a green row that
  tests nothing". The re-review shallow-ed it and no row turned red: the assertion reads the stray
  row's own `api`, already rewritten in the same pass either way, so the revert is caught with or
  without the deep copy. The copy stays as hygiene, one less way for a *future* assertion to be
  blind, and the claim about it is now the measured one (2026-12-31 re-review).
- **`closeProxy` scheduled its escalation instead of waiting for it.** The
  SIGKILL-after-2s in `stopChild` was an unref'd timer that nobody awaited, which is harmless
  for the shipped binary — it reaps itself on stdin EOF, measured again here, with the host
  exiting immediately after `closeProxy` and the child gone — and wrong for the case the
  comment above it names: a wedged or replaced binary that traps SIGTERM and ignores stdin
  close survived a host that exited inside the window, with its directory already removed. The
  promise is returned and awaited now, resolving the moment the child is gone, with a 500 ms
  grace after the kill; the ordinary close costs milliseconds. Leaked debris was already bounded
  (the next start reaps a directory whose owner pid is dead), which is why this is P3 and not P2. The
  grace timer is ref'd, because the first version unref'd it and a loaded Linux runner then exited the
  file's process at the moment of the kill: Node 22 reported every later test as cancelled with
  "Promise resolution is still pending but the event loop has already resolved" (run 53010009758). Locally
  on macOS under the same Node major it passed, so the lesson is the one in AGENTS.md about handles: with
  an unref'd child, the only thing keeping the loop honest was a timer nobody was holding.
- **What the lane could not break, and how it was checked.** Reaping on plain exit, SIGKILL and
  SIGINT with a request in flight; no fixed port anywhere (a per-start 0700 unix socket dir, an
  OS-chosen loopback port on Windows), two plugin processes live at once with distinct dirs, four
  concurrent first-time starts spawning one child, a restart never reusing a dead socket or its
  token; a stale `CODAR_PROXY_NONCE` in the environment deleted before the native path and
  supplied over stdin; an inherited `HTTP(S)_PROXY` unable to divert the forwarded hosts (loopback
  decoy never hit); a crash mid-request rejecting without replaying the POST; every ready-file
  forgery refused. On the hook side: a number the vendor did not give reaching 0 rather than
  1048576, hostile ids dropped without polluting the table, `api.url` never taken from a vendor
  record, a refused 200 not served as a model list and not left in the cache, two credentials'
  lists isolated, `chat.headers` leaving foreign providers alone. On the page: `Host`/`Origin`
  checked before any vendor call (403 on rebinding, on a missing or foreign origin, 415 on a
  form-encoded POST), the 128-bit path secret from `randomBytes`, the token never present in any
  HTTP response body, the send/submit/QR/status budgets holding, 413/408 answering with a body,
  and `qr_url` allow-listed on both roads so no `javascript:`/`data:`/`http:` reaches `img.src`.
- A forty-fifth read, the re-review of the round before it (2026-12-31 review): five bullets, and
  the second time this loop's own prose turned out to be the thing that did not hold.
- **The `until` fix missed the answers with no JSON in them.** A gateway's plain-text 429, an HTML
  error page, an empty body — every one of them wrote 「（约 1 小时后可重试）」 on the card and returned no
  `until`, because the wait road is reached through `e.body` being an object while the header's seconds
  had already gone into the thrown sentence. Nine rows used JSON bodies, so nine rows agreed. The
  number is on the error now (`e.retryAfter`), three shapes are rows, and reverting it names
  "plain text: and the schedule keeps it".
- **A cut that reached too far and too narrow.** `cutQuoted` looked for `://` *between* two quote
  characters, which is not a quoted URL: 「it's at https://a.com/p and it's fine」 is two apostrophes with
  an address between them, and forty characters of somebody's sentence came off. The rule now needs the
  scheme inside the opening quote, and a bare address keeps its face and loses its query — the query is
  where a one-time code rides, the path is what a person needs to read. Widening it back to "any quoted
  span" had left the whole suite green; four rows now sit on both sides of that line, and the
  unbalanced-quote case is closed by the query rule rather than by the quote rule.
- **`chunkFramed` was looser than the Go it was said to mirror**, on `chunked,` and `,chunked`:
  splitting on commas and dropping the empty ones made both a lone `chunked`, where `readTransfer`
  answers "unsupported transfer encoding". The field is compared whole now, with the two comma shapes
  a capitalised `Chunked`, a spaced ` chunked ` and a present-but-empty `Transfer-Encoding:` —
  where the exact comparison goes back to a token split, two of those name themselves and
  `Chunked` does not (the split lowercases before comparing), which is said rather than smoothed
  (2026-12-31 re-review). The empty field was the real finding: Go's `readTransfer` answers
  `unsupported transfer encoding: ""` and this parser treated an empty header as no header, so a
  framing claim that names no coding was answered by waiting for a close.
  The same probe corrected the paragraph that said three rules mirror Go: the status below 100 is the
  plugin's own refusal (`ReadResponse` hands `099` back), and the framing rule is not stricter, it is
  equal. A `Transfer-Encoding` is hop-by-hop and dropped before the child's response is written, so
  neither difference was reachable through the proxy; it is a fork in the code, not a hole in production.
- **`--seal` had no row, and the seal paragraph over-sold it.** No test had ever run the command —
  CI's macOS job was its only caller, so the record every release is compared against was the part of
  the gate nothing could turn red. A row now drives it through its CLI in a scratch directory: it seals
  five builds, a second run changes no byte, a byte the manifest disowns is refused with nothing
  written, and a re-seal prints the names that moved with both digests (the docs said "every name"; it
  prints the ones that moved). Two tallies were wrong as well: `LIMIT_NOUNS` is 29 members, not 28, and
  all 29 name a red row (it was 29 of 30 before `拦截` left), and the commit that landed the seal said
  AGENTS.md was 65,384 B because that is what fits the budget — the harness truncated it at that size
  too (reported 65,384 → 65,143), since the budget is shared with the profile's other instruction files.
  The file says what is true instead: keep what must not be cut near the top and read the tail as
  advisory — and that sentence is in AGENTS.md's own words now, not only in this file, which the
  previous entry claimed and the file did not do (measured again: 65,528 B at this commit, truncated
  to 65,143 B by the harness). The sweep timing is stated as it measures (398 s, 416 s, 555 s over
  three runs of one tree), and a stale "caps a wait at a week" comment four lines above
  `MAX_CHECKIN_WAIT_SECS` was
  corrected the same way the 26-hour ceiling's own residual is: a claimed answer carrying 25–26 hours
  is still handed on, so a day that reopened up to two hours early can read 今天已领 until then. Delay,
  not loss, and no live body of that shape.
- **What the re-review confirmed rather than broke.** The seal catches the byte flip with the manifest
  re-recorded and turns red in exactly one row when removed, while the restored copy still passes at 0;
  the staged-package, publish-mode, `publishPlan`, symlink-build and sweep-restore rows all name their
  own revert; the non-JSON `mapsAuthority` shapes, the 26-hour ceiling at 23/25/26 h and the trust floor
  above it answer as written; and every number in the docs that could be measured offline did measure —
  packed 418,867 B / 1,265,818 B / 17 files, tests 1,538,611 B = 54.9%, the five platform packages at
  31,068,286 B and 13,085,999 B (byte for byte, and `native/cmd` did not change), the sweep at
  297/228/69 with 0 holes, and all four test counts at this commit. The one pair that moves by a few
  bytes between runs is the suite-restored pack, which the docs already say is spacing-dependent.
- A forty-fourth read, on the gates themselves and on what the last two rounds claimed at d61a603
  (2026-12-31 review): five bullets, and the first lane that read `scripts/` instead of `lib/`.
- **The release gate read its evidence out of the directory it was attesting.** `native/bin` is
  gitignored and holds both the binaries and `builds.json`, so flipping a byte in two builds and writing
  the new sha256 back into that manifest left `--check --strict`, `--buildinfo`, `release-digest`,
  `native-packages --check` and the tarball gate's install half all green — the digest printed as a
  release fact was computed from the tampered bytes. `native/builds.lock.json` is the committed copy,
  written by `npm run native:seal` only from a directory that already passes its own manifest, and
  `release-digest` now refuses any byte that disagrees with it. A commit that changed both would still
  pass, which is said here instead of implied: what this removes is a quiet *local* tamper, and the
  registry's own integrity is the outside anchor once a version is published.
- **A publish could report a match it never computed, and a staging check could pass a pointer.**
  `packIntegrity` answers "" when npm is missing, when the cache is locked or when npm changes its JSON
  shape, and `publishPlan` read an empty local digest as "the registry already holds this build's
  digest" — a run could say `published 5 package(s)` over somebody else's bytes; that case is
  `unverified` and stops the run. `native-packages --check` asked `statSync` about `bin/<build>`, which
  follows a symlink, and never listed the directory, so a pointer read as a staged build and a second
  binary inside `bin` rode along into the tarball while the check said `present`; both are refused now,
  and the exec bit is read from `npm pack --dry-run --json` instead of from the releasing machine's
  `stat`, which is the half that a Windows release could never have been asked.
- **The sweep driver had the bug this file's own traps describe.** `runCase` restored the file in a
  `finally` attached to the second child, so a mutation that broke the syntax returned from the first
  catch and left the mutant behind: the next case read it as its baseline, wrote it back as its
  "restore", and both its RED and its GREEN described a tree that does not exist. One `try` covers both
  children now, `runCase` is exported so a row can plant a syntax breaker and demand the file back, and
  the driver refuses an unknown flag and a `--group` that selects nothing (both used to exit 0).
- **Two ceilings were wrong, and one of them was pinned on purpose.** A check-in wait was trusted up to a
  week; the endpoint's day rolls 24 hours, `until` means "when this answer stops holding", and a row said
  six days is "a wait the window can produce" — so a day that reopened every morning sat claimed for up
  to six days, which is the expensive side. The ceiling is 26 hours, the row pins 23 hours as handed on
  and six days as refused, and every refusal road that writes 「（约 N 后可重试）」 now carries that same `until`
  (bounded by the same rule) instead of promising a wait magpie's cadence never kept. Separately,
  `mapsAuthority` scanned for `//` anywhere in a `Location`, so a relative path holding an empty segment
  (`/a//下一`) was refused on the JS road and followed by Go — a new drift in the round whose job was to
  end them — and `chunkFramed` accepted `gzip, chunked`, which net/http refuses: Transfer-Encoding is now
  a lone `chunked` or nothing, and both halves name their own rows.
- **Three claims from the last two rounds were re-measured and two did not survive.** The sweep figure in
  the forty-second entry (229 red / 69 silent) reproduces nowhere; the run is 228 / 70, corrected in place
  with the current 297-case numbers above it. `LIMIT_NOUNS`' `拦截` was written up as an arm shadow that no
  row needs; deleting it changed three sentences, so it was load-bearing in the over-permissive direction —
  it has left the list, 「（拦截正常）」 「（拦截可控）」 「（拦截规则正常）」 「（拦截规则已关闭）」 refuse and 「（规则已关闭）」
  lifts, four rows deep. And `scrubLine` at the plain-text refusal site turned out to be invisible to the
  whole suite: the check-in road scrubs its message again on the way out, so the claim needed a row on
  `request` itself — which is where it also showed that `scrubLine` does not touch a quoted `Location`, so
  a `cutQuoted` guard now removes a quoted address from any sentence we print. AGENTS.md had grown past the
  size at which it is read whole; it is 65,384 B now, and that is *not* a claim that it arrives whole —
  the same harness truncated it again at that size (reported 65,384 → 65,143 B), because the budget is
  shared with the profile's other instruction files. What the file says instead is the lesson: keep what
  must not be cut near the top, and treat the tail as advisory.
- A forty-third read, on the transport a lane walked at 437911a (2026-12-31 review): five bullets,
  and the first round in a while whose most serious finding was not in a word list at all.
- **One vendor answer, two transports, four different outcomes** — and the fallback was the one that
  landed things. A `307` whose Location answers 200 made `login` send the POST twice and save a token
  on the machine with no build for its platform, while the Go proxy refused the same answer; a
  `Location` carrying a tab or a full-width host was read by WHATWG and refused by net/url, so one
  header meant a 200 here and a 502 there; a self-referential `Location` cost the proxy five
  credential-bearing requests where `hopOf` stops at one; and the frame parser took `xchunked` for
  chunked, refused a `Content-Length` written twice alike, and skipped a status below 100 as if it
  were interim, which ate the real head. All four now answer the way the proxy does, from both sides,
  and the proxy's own half of the redirect contract — which had no test at all — is pinned in
  `main_test.go` (adding a `GetBody` turns it red, and the fallback rows name the divergence).
- **The proxy's error text quoted the wire.** `proxyErrorText` passed net/http's
  `failed to parse Location header "…"` through, which put an address and a one-time code on the card
  as the plugin's own sentence — the same file that says elsewhere the address inside this proxy is
  not the plugin's to read. It cuts the quoted span now, and the plain-text body at the refusal site
  goes through `scrubLine` with every other echoed sentence.
- **Our transport spoke English internals on a Chinese card.** `read ECONNRESET` and
  `codar-proxy: connection closed before the answer` reached `checkin.message` and `usage.error` as
  themselves. `scrub` now maps that connection-class vocabulary to 「和科搭的连接中断了，请重试」 and
  nothing more: the proxy's *gate* sentences stay (2026-11-29 kept them for naming which rule
  refused), and no claim about the day is made there, because `scrub` serves three roads.
- **The sign-in page's `/send` had no lifetime bound.** Its cooldown is given back when the vendor
  refuses, and the captcha gate is presence-only, so one solved captcha replayed the route 100 times
  and the vendor answered 100 times with no 429 — the only write road in the page without a budget.
  `maxSends` spends an attempt per refusal, the way `/verify`'s has always done.
- **A comment left behind by my own revert, and a file that had outgrown its budget.**
  `modelsOf`'s outer comment still described first-wins after the code, `recordsOf` and the rows had
  settled on the later record; and AGENTS.md had grown past the size at which it is read whole, so
  the transport section went to CONTRIBUTING.md and the prose was tightened until the file fits
  again. Re-staging the five platform packages after the Go change moved the totals the docs quote
  (31,068,286 B unpacked, 13,085,999 B of tarball), which is what that sentence is for.
- A forty-second read, on what the two lanes found at 8bae8a3 (2026-12-31 review): five
  bullets, none of them about the plugin's behaviour — this round's findings were about this loop's
  own claims, and the largest one is that no runtime defect was found at all.
- **No P0 anywhere, and the numbers hold.** A lane re-derived every figure the docs state as
  measured today — the packed 407 kB / 1,230,626 B / 17 files, the suite-restored 24 files, the test
  payload 1,497,779 B = 54.9%, all ten platform-package numbers, both sums (31,064,190 B and
  13,084,672 B), the four 0.3.4 registry figures, and all four clone/with-builds test counts — and
  every one reproduced, the suite-restored pair within the spacing caveat CONTRIBUTING already
  states. The sweep tally reproduced too.
- **A commit message that contradicted its own tree.** The previous commit said "229 naming a row,
  69 silent, 57 moved"; the run in the tree it shipped says **228 / 70 / 56**, because the last rows
  landed after the message was written. main is append-only, so that message stays wrong and this
  one says so: the figures in AGENTS.md are the measured ones. Same class of slip in the same entry:
  "53 scope members" where the run counts 54.
- **"(a planted word fails it, by test)" was true in spirit and false in letter.** The audit only
  fails for a word planted inside an alternation it has an anchor for — a bare new state word
  elsewhere in `REFUSAL_STATE` stays green — and nothing ran the audit automatically. Both halves
  are fixed: the suite now runs `scripts/member-sweep.mjs --audit` as one of its assertions (inside
  an existing test, so the test count the docs quote does not drift), and AGENTS.md says plainly
  which words neither the audit nor the sweep can see, because both are driven by declared lists.
- **Three over-refusals pinned instead of smoothed.** 「签到成功，没有失败」, 「签到成功，无失败」 and
  「token 即将失效」 read as refusals (an outcome noun in the unconditional tier, which is deliberate but
  was un-named by any row even though AGENTS.md had claimed it since 2026-12-28), and a healthy
  「remaining quota: 50」 refuses on the balance road while 「the cap is 100 requests」 lands. Widening the
  Han negator class with 无 was tried first and changed nothing — the arms deny phrases, not a
  negator beside a bare noun — so the code stayed and the answers became rows, cheap side, recorded
  as measured rather than as correct.
- **One stale comment survived the revert it was meant to fix.** `modelsOf`'s outer comment still
  said "the first record wins" after the code, the inline comment, `recordsOf` and two rows had all
  settled on the later record. It says what the code does now.
- A forty-first read, on what the two lanes found at 74a0a30 and then again here (2026-12-31
  review): seven bullets — two about readers that never asked the body's sentence, four about this
  loop's own instruments (a row this loop wrote the day before that a lane correctly called a pinned
  bug, and a "redundant" classification this loop invented and a lane disproved), and one about the
  claims the code disproved.
- **Five roads landed what the prose denied, because they read codes and only codes** — and the
  second lane to read the road list found three more the first cut had left out. The QR poll
  finished a sign-in and saved the token beside a body whose `message`, `msg` or `data.msg` said
  「登录失败」, and so did `login` and `refreshToken`: those are the roads that write
  `plugin-auth.json`, so a credential the vendor's own body denied was handed to the host as a
  finished sign-in. `wechatQrOf` drew a code whose answer said 「二维码生成失败」 and started
  polling it. `freeModelOf` named a campaign a refused answer had described, which spent the
  claim write below it, and `claimFreeModel` put 「已领取免费模型」 on the card over 「领取失败」
  and latched the campaign so no later check-in tried again — the same permanent latch the
  2026-12-12 and -13 reviews were about, reached by a channel those fixes never read. The
  sentence gate is on all of them now, and it says the refusing sentence rather than the
  envelope's success word. The public catalog answer carries no wrapper at all
  (measured 2026-12-20), so on that endpoint the sentence is the *only* channel a refusal has,
  and every gate above it read a field the vendor does not send. One walk, `proseRefusal`, asks
  each node of the chain whether that node's own sentence refuses — `saidBy` stops at the first
  non-blank string, so reading it alone left 「查询成功」 answering for a denial under `data.msg`
  (four rows, and the day row's deliberate silence about prose is unchanged: a boolean the
  vendor states is the vendor's claim, a token this plugin saves is not).
- **The balance road's sentence fix was one field short of the same shape elsewhere** — the
  lane that read the 2026-12-22 note about 受限 and the client gate found its third and fourth
  instances in the same file, which is what "ask what the other readers of that shape do" is
  for. The phone number and identity number that reached the card whole inside the vendor's own
  SMS sentence belong to the same family: the shape scrub was credential-only, so both are
  masked now, with enough left to say which number the sentence means and with a row that a
  figure which is nobody's number is not touched.
- **A row can pin an over-refusal, and one did.** Last round's quota tense went into the window
  and not into the assertion look, so 「配额下周才耗尽」 — a forecast beside a day that had already
  landed — was written into the table as `failed`, with a sentence in AGENTS.md explaining the
  asymmetry as if it were the design. The look's list gained 后天/下周/下月/明年 (the words it
  already had for 明天), `test/token-rules.test.mjs` now holds the two alternations against each
  other by naming which words belong to both, which to the window alone and which to the look
  alone, and the row reads `claimed`. What is left is stated rather than smoothed: the tense
  list is read where an *assertion* is judged, so 「限流阈值下周触发」 — the state word's own
  compound clause — still refuses, as its own row.
- **The sweep could not see its own coverage, so it was told to.** The lane that audited it
  found `LATIN_MACHINERY` carrying nine branches against eight declared members (`polic(?:y|ies)`
  was never swept), ten lists the readers consult with no group at all, and — for the second
  time — an alias written where a gap existed: `limits?` in the cap phrase's verb-first arm,
  whose deletion answers 「exceeded the limits」 with a landed day, now pinned by two rows
  instead of by a paragraph. `--audit` splits each declared literal at its top level and prints
  every branch no member names; it is green today because the lists were filled in (24 groups,
  295 members), which is the only way this entry can stay true. The run it now reports is 298 cases
  (295 members plus the driver's three tighten/widen cases): **228 name a red row, 70 do not** — this
  bullet first said 229/69, which no tree reproduced, and the next read found the figure and the
  拦截 story below both wrong (2026-12-31 re-review; the current run is 297 cases, 228 red, 69 silent).
  Every silent one has a named mechanism rather than an adjective.
- **Two more single-spelling slips, one avoided.** The lift head's clause arm knew 下线 and
  `LIFT_VERBS` did not. Adding the word there would have let a busy system's noun take it as a
  lift — 「网关已下线」 is the outage, not its end — so it came out of the arm instead and both
  roads now read the same eleven-plus-one list and refuse; the choice a live sentence would
  settle is left to that sentence. The quota markers, meanwhile, were spelled twice again by
  this very round's first cut, and one of the two is a character class, so the guard is the
  set relation above rather than a shared constant the regex literals cannot read.
- **The loop's own claim about its silent members was wrong, and a lane proved it wrong twice.**
  First the tool: `--audit` compared the driver's own snapshot strings of each list, so a lane that
  added a word to `REFUSAL_STATE` was told "0 holes". It now reads the source: a drifted anchor is
  `DRIFT`, a member the anchor lacks is `PHANTOM`, a structural case is `SKIPPED` instead of counted
  as covered, and the run exits nonzero — a planted word makes it fail today, by test. Then the
  entry: it had split the silent members into aliases and a second bucket it called *redundant*,
  "the word is not what decides the answer", and that was an artifact of deleting one spelling while
  another arm of the same expression kept the meaning. Deleting `所有` answers 「所有用户还没有签到」 the same
  because that sentence names no day, so the class gate is never asked; name the day and
  「所有用户今天还没有签到」 turns on the word. Sixty-one rows later — one per class modifier, one per
  bracket lift noun, one per lift verb that had no sentence, plus the two machinery-breach shapes —
  57 members moved from silent to red. What is left is the masked send road, the substring aliases
  (`每个`/`每位`/`各类`/`各个` behind `每`/`各`), the arm shadows, and one negator (`without`) that neither lane
  could make decide anything. The sentence that credited the cap phrase's noun-first arm for
  `restrictions?` named the wrong arm: it is the state tier's own `restriction(s)` that catches it
  (2026-12-31 reviews and sweeps).
- **A lane's claims that the code disproved, kept as evidence rather than edited away.**
  An absent `remaining_quota` is not a renamed one — nothing in the tree can tell them apart,
  and 「不限量」 is what today's production answer means (the endpoint has never returned a live
  activity), so the entry is a known unknown, not a fix. And the loader, the config hook, the
  QR scene and image gates, the header road, the wrapper depths, the boolean spellings and the
  day row's two-way silence were driven again on this commit and answered alike: a 200 with a
  refusal under `data.data` is refused, a token-shaped name is cut, `context:"9"` is not read as
  a number, and no prose invents 今天已领.
- A fortieth read, on what the two lanes found at 9ec1c8c (2026-12-31 review): eight
  bullets, two of which are this loop's own evidence failing rather than the code, and one
  where both lanes' mechanism was wrong while their sentence was right.
- **A balance road read the vendor's refusal as a wallet.** `pointsOf` asked `errorCodeOf`, which
  looks at `code`/`error.code`/`detail.code`, and never asked the body's sentence — so
  `{code:200, msg:"quota_exceeded", token:0}` drew 「0 点」 on the card and
  `{code:200, message:"配额已耗尽", token:5}` drew 5, while the check-in called both bodies a
  refusal. This is the 2026-12-22 note's shape again one field over: the road had been fixed for
  受限 and for the client gate and still trusted the number. Both balance roads now ask
  `refusalSaid` of the sentence, with its underscores opened for the code-spelled-in-prose
  form (`saidBalanceRefusal`), and the day readers keep the letter boundary they were built
  with. Four refusal bodies and three success bodies that must keep their number are rows.
- **The quota window had no tense.** The assertion road has always excused 明天 and 之前; the
  window added last round reads a bare tail after up to eight characters, so 「配额三天后才会耗尽」
  and 「配额会不足」 refused a day that had already landed. The gap now stops at the markers of a
  time the sentence has not reached, twelve of them, each with its own row, and the list is
  spelled once — an earlier cut of this fix wrote the guard into both quota arms, which is the
  second spelling of a word list this file has warned about twice. Two asymmetries are recorded
  instead of smoothed: the guard lives in the quota match, so 「配额下周才耗尽」 still refuses on the
  breach road, which knows a modal only standing right before its verb; and 将来/未来 were
  dropped from the list once the sweep showed 将 and 未 already cut those gaps.
- **One figure, two answers.** A full-width 「１０００」 balance made the general road throw
  「点数查询没有返回余额」 while the agent road answered null, and `0x10` read as 16 because
  `Number` will swallow a JS literal. `balanceOf` now folds the full-width digit set and accepts
  a decimal shape only, so both roads agree on both bodies.
- **A credential spelled in escapes was sent as a credential.** `tokenOf`'s gate was "visible
  ASCII", and `&#115;&#107;…` and `%73%6b…` are visible ASCII — the roads that *recognise* a key
  decode those shapes, so one road understood them and the other put them in a header bound for
  a 401. A key that is nothing but an entity or escape run is now no key; one escape inside a
  real key still goes out as written.
- **The lane that measured the last round's measurements was right, and its number joined the
  pile.** Three rounds had each reported a different count of members whose deletion turns no
  row red, from three drivers that lived in /tmp and died there. `scripts/member-sweep.mjs`
  (`npm run sweep:members`) is that driver in the repository: one member at a time, an anchor
  that must resolve to exactly one place or the case is BADCONTEXT and never green, a scratch
  copy of the tree, and two operators — delete for a member, tighten for a quantifier, because
  deleting the member of `(?:范围|区间)内?` is the identity, which is what made last round's
  `内?` result wrong in both directions. Its first run produced two false reports of its own —
  a mutant left in the file (13 following members came back BADCONTEXT) and per-member anchors
  in a file where `|限流|` occurs four times — both fixed, both recorded here because they are
  the failure this repository keeps meeting: the harness reporting about itself.
- **Four "aliases" were gaps, and the alias list was wrong because of them.** 风控, 频率 and
  限频 are state words in their own right, which is true of the *word* readers; the anaphora
  route needs the *noun*, so 「风控已解除，然后超出了」 depends on the entry being in `MACHINERY`, and
  「hit the caps」 on the `hit` in the cap phrase's verb-first arm. Those four sentences are rows
  now, which is the difference between a member nobody can pin and a member nobody had tried.
- **The claim that all four row loops collected was false**; three did. The send road's two
  loops still asserted row by row, which is why that lane's own sweep reported the `cap` and
  `restrict` send cases as RED-NOROW — the rows existed and were not printed. Six loops collect
  now. And the noun-head class keeps 位 for the wrong example: 位图's head is 图, so the row that
  pinned it pinned a single-character class seeing the first character of a compound; 位 stays
  (it is what makes 「超限单位已重置」 land, and 单位's head is 位) with the over-reach named.
- **Two findings were about the reader, not the code.** A lane asked the foreign-subject gate to
  answer 「流量超出上限」 and 「上限被流量超出」 alike and, when told the pair is the subject's, asked
  why the gate saw the second; it does not — the clause before the verb is empty, and the 被 side
  refuses because 上限 is itself a quota noun with 被流量 in its gap (「上限被汇率超出」 refuses for
  the same reason, which is the sentence that tells the two mechanisms apart). A second lane
  read `usage`'s silence when the general balance failed and the agent figure lived as a blank
  card; it is the host's contract — magpie draws only the error line when `error` is set, so an
  error there would hide 「Agent 7 点 可用」, the figure that did arrive. Both sentences now say which
  reader answers, and the row for each order stands.
- A thirty-ninth read, on what the two lanes found at 18b2037 (2026-12-31 review): eight
  bullets: two about what this loop's own evidence could not show, and one where a lane asked for
  a change the code was right to refuse.
- **The send road had a second copy of the machinery nouns, and the words had stopped being
  copied.** `SEND_SCOPED` knew `quota` and `limit` but not `cap`, `restriction`, 余额 or 耗尽 — every
  word the state tier gained in the two previous rounds — so 「验证码已发送，cap exceeded」 answered 200
  and started the page's 60-second countdown over a code the vendor refused, while the check-in
  called the same body a refusal (lane A, three P1s). The scope test now reads `MACHINERY` itself
  through `machineryNamed`, and the list keeps only the send's own words (号码, 通道, 有效期 …);
  「验证码已发送，配额被击穿」 is the row that says the two roads read one list, because 配额 is nowhere
  in the send's copy.
- **A quota was not breached unless the sentence glued the words together.** The adverb gap excluded
  a space of either width and stopped at four characters, so 「配额 不足」 and 「配额到今天已经全部不足」
  landed while 「配额不足」 refused: the same sentence, decided by a breath in it (lane A, P1-2 — and the
  same shape AGENTS.md has now caught four times: a mark's width or a window's length answering a
  question the clause answers). The gap cuts on the marks every window cuts on, reaches eight
  characters, and gained 突破/击穿, without which 「配额被击穿」 read as no condition at all: the phrase
  needs a *tail*, and a breach verb was not one.
- **A `cap` was read only in the order it happened to be written in.** The arm knew 「cap exceeded」
  and 「exceeded the cap」 but not 「we reached the daily cap」, and its gap had no negators, so
  「the cap is not exceeded」 refused while 「配额未被超出」 landed — one sentence, two alphabets, two
  answers (lane A, P2-1). The verb-first arm reaches over two words and neither arm crosses a
  negator now.
- **The trigger noun reached one road and not the other.** `NOMINAL_HEAD` learned 器 last round so
  that 「触发器状态正常」 stopped being an assertion; the lift head's own list never learned 触发器, so
  「限流（触发器状态正常）」 and 「限流触发器状态正常」 still refused while 「限流阈值触发器状态正常」 landed —
  three answers for one sentence (lane A, P2-2). It is in `LIMIT_NOUNS` now, read by both roads.
- **A lane asked the code to answer two orders of one predicate alike, and the code is right.**
  「流量超出上限」 lands while 「上限被流量超出」 refuses: the gate reads the clause's *subject*, and a 被
  moves the ceiling into it. The pair is pinned by two rows and written into AGENTS.md rather than
  smoothed over, because "word order decides" and "the subject decides" are different claims and
  only the second one is measured here.
- **The member-per-row theory from last round was half true.** Lane B deleted 107 members and 73
  stayed green: the batch had added one row per *group*, not per member. This round's 137-mutation
  sweep ends with 125 members naming a row and 11 that cannot: 风控/频率/限频/黑名单 in `MACHINERY`,
  用尽 in the quota tails, `no one` in the scope nouns, two members of the cap phrase and
  its verb-first `hit`, the send road's 耗尽, and the shared `machineryNamed` call itself (and the
  send's 余额, whose anchor the trimming broke, so it is unmeasured rather than judged) —
  each an arm another arm or another road already answers, so the
  *reading* has a row and the *member* has none. That difference is the entry AGENTS.md keeps, and
  every green was re-run by hand before being called an alias: the scripted sweep reported
  「内?」 on the denied containment as unpinned because its own anchor was not in the file, and the
  same deletion by hand turns two rows red. The lane's own arm-shadowing pass found two more aliases
  the deletion test cannot see: `服务器错误` behind `错误`, and `黑名单` behind `名单`, inside one alternation.
- **Three of the table's four row loops still asserted in line**, so the collection this round
  depends on was only half true (lane B, P2-2): the claimed-day loop, the not-open loop and the
  undisclaimed loop each stopped at their first red row. All four collect now, and one assertion
  per loop reports every miss.
- **Two prose corrections and one dead branch.** `verbDemoted` tested `open?.[1] ?? ""` on a regex
  whose every part is optional, so the fallback could not run; it is `open[1]` now. `BREACH_HAN` and
  `FIRED_HAN` carried a real newline inside their pattern text where `\\n` was meant — harmless in
  a character class, and the third visit of the same escape trap in a week, so it is fixed with the
  others. `MACHINERY`'s comment names the run of four nouns it shares with `FREQ_NOUNS`, because a
  scripted edit anchored on that run hits the wrong list.
- A thirty-eighth read, on what the re-review of 22a29f0 found (2026-12-31 review): eight bullets — a
  backward look that refused an aside it was supposed to keep, a noun set with no rows, a Latin half
  that had never matched anything, a comma width that decided a reading again, a cap that refused
  policy sentences, a scope word the list had not thought of, the day row turned into a contract, and
  two prose claims about lists that already had the words.

- **The look added last round refused an aside it was written to keep.** 「触发器状态正常，限流已解除」
  became a refusal, because the noun-head veto never had 器 while the compound road had had it all
  along — the same list spelled twice, and the wider one was the newer reader (2026-12-31 review).
  `NOMINAL_HEAD` is now one constant; the compound road keeps its narrower subset on purpose, since
  taking 率/数 there would land 「限流命中率高」.

- **A guard shipped dead inside a regex literal.** `FOREIGN_SUBJECT`'s Latin half carries two
  backspace characters instead of `\b` (48f660a), so `rating`/`price`/`cost` never matched: the Han
  half carried the only row, and the row stayed green while the half was inert. Third visit of the trap
  in one week, now written into AGENTS.md with the scan that finds it; the new row
  (`a budget named in English`) is the one that would have caught it, and the meter nouns (带宽, 流量,
  磁盘, 连接数) joined the list beside it.

- **A list anyone could shorten.** The re-review deleted one member at a time and the whole gate stayed
  green: `位于` and `落入` in the outside-range spelling, and `everyone`/`all`/`none` in the scope nouns,
  had no rows. Each member has its own row now, which is the only way a word list survives a cleanup.

- **The width of a comma decided a reading again.** The adverb gap added last round excluded 。， but not
  、, so 「配额、内存不足的告警已恢复」 read as this account's quota while the same list with a full-width
  comma did not. The gap now cuts on the marks every other window cuts on, and gained 余额/金额/点数,
  which the sentence 「限流已解除，余额已耗尽」 had been missing since the quota words went in.

- **A cap is only a condition when something is said about it.** The bare nouns added last round made
  the informational bodies refuse — 「the cap is 100 requests」, 「the daily cap applies to free plans」 —
  which is exactly the cost the previous read cited as the reason *not* to widen further. `cap(s)` now
  reads only in a breach phrase (「cap exceeded」, 「cap 已超出»), while `limiting`/`restriction(s)` stay
  state words; both bare words are recorded as measured gaps, not as fixed readings.

- **The scope list had not thought of everyone but this account.** 「rate limit is not in effect for
  anyone else, only this account」 landed on the clause road while its bracket twin refused — the
  sentence that names the others is the one that leaves this account limited. `anyone else`/`anybody
  else` are scope words now, and 「for anyone」 stays the plain denial.

- **The day row is a contract, not an accident.** The status road's silence was written down twice as a
  reading and tested nowhere; there is now a test that feeds one body to both readers and pins all three
  shapes at once — `isSigned:true` keeps 今天已领 while the check-in refuses, `isSigned:false` is not
  pushed the other way by the same prose, and with no boolean there is no row (2026-12-31 review).

- **The table could hide a row behind another row.** Until this round the reader table asserted inside
  its loop, so a mutation that broke four rows *reported one* — and a lane read the other three as
  unpinned, which is how last round's "eleven mutations" was actually ten with one row named twice. The
  loop collects its misses now, so a mutation prints every row it broke; the fifteen mutations of this
  round are listed with their rows, and the earlier count is corrected here rather than in the pushed
  message.

- A thirty-seventh read, on what the re-review of e0b7012 found (2026-12-31 review): eight bullets —
  a quota match that only worked when nothing stood between the noun and the state, in either alphabet;
  a machinery noun nobody had thought to share; an assertion that could only be read behind the word; a
  containment seen from outside; a scope rule that knew one preposition and one side of the clause; the
  English names of the same condition; two prose claims the code had outgrown; and the card's day row
  finally driven with a real payload.

- **The quota words matched only as glued bigrams.** 「配额已耗尽」 landed while 「配额耗尽」 refused — one
  已 between the noun and the state, which is how the answer is actually written; and 「quotas
  exceeded」 landed while 「quota exceeded」 refused, because `MACHINERY` spelled those two nouns
  singular-only while `LATIN_LABEL` two lines away already wrote `quotas?`. The Han match now allows
  a short adverb between (and no negator, which is what keeps 「配额未耗尽」 an excuse), and the Latin
  nouns carry their plurals (2026-12-31 review).

- **The traffic the limit exists to stop was not machinery.** 「限流已解除，请求超出」 landed: 请求/调用/
  访问/接口 are in `LIMIT_NOUNS` and were not in `MACHINERY` — the same noun read as "this condition"
  by one road and as "somebody else's number" by the other. The two lists now share those words.

- **The assertion could only be read behind the state word.** 「阈值已触发，限流已解除」 landed while its
  mirror order refused: `stateDeniedAfter` looks at `text.slice(end, end + 400)`, so the order of two
  clauses decided the day, and a 阈值 written in front of the lift had no road to the walk at all. The
  look now runs both ways from the word, which is what "the two halves answer the same sentence" had
  always meant in AGENTS.md.

- **A containment can be written from the outside.** 「限流已解除，用量在可控范围外」 and 「…用量不在可控范围
  内」 landed where 「…用量超出可控范围」 refused — the same statement, and only one of them had a verb in
  the breach list. Both spellings are breach forms now, and the lead verbs (在/处于/位于/落入) carry the
  *inside* reading: 「错误率 100% 处于可控范围内」 and 「用量在可控范围内」 stay asides (2026-12-31 review).

- **The scope rule knew one preposition and one side of the clause.** Last round widened `for` to
  「on/in/to/against/among」 but the head window never consulted the rule at all, so 「no such
  restriction applies to other tenants」 — the scope words standing *after* the state word — excused it,
  and 「for other users it is not hit」 excused the verb it stood between. Both windows now read the
  clause; the noun list gained nobody/no one/none/everyone/all (2026-12-31 review).

- **The English half had no name for the condition without a `rate` in front.** `limiting`, `cap(s)`
  and `restriction(s)` are state words now. What is still missing is recorded with a row *as measured,
  not as correct*: a bare 「this limit」 names no condition and lands, because adding bare `limit` would
  also refuse 「the daily limit is 100 requests」 and every informational body that mentions a cap.

- **Two prose claims the code had outgrown, and one that was never true.** A comment written this
  round said an unanchored `rate` matched 「rating」 — `rating` does not contain `rate`; the word that
  was matched is 「generated」, which is what the row is named for. The same comment credited the lift
  lists with 额度/上限, which come from `REFUSAL_STATE` (额度已满/已达上限). The re-review also found the
  duplicated comment line the patch left behind, and AGENTS.md still describing the machinery gate as
  reading a head clause with singular Latin nouns. All four are corrected; a new trap records the
  class: a regex source built as a JS **string** needs doubled backslashes, and `"\b"` in a string is a
  backspace that compiles to a pattern matching nothing — the same accident as the negator list, twice
  in one week, and both times the file's text looked right.

- **The card's day row was driven for the first time.** A lane spent its first road feeding the real
  status payload to `p.auth.usage`: the row renders, and on the seven bodies where the check-in refuses
  while `isSigned:true` it says 今天已领. That is the split AGENTS.md already records as a reading, and
  the new evidence goes with it — the prose is muted **both ways** (the `isSigned:false` side never
  flips), and with no boolean in the body there is no row at all, 93 sentences and 93 `no-row`. The row
  can correct a claim the vendor made; it cannot invent one.

- Twenty-two rows came out of this round and eleven mutations (the adverb gap, the plurals, the shared
  noun, the look behind the word, the outside containment, the foreign subject, the scope rule in the
  excuse, the scope rule in the head window, the English nouns, the lead verbs, the bracket scope) each
  turn one named row red.

- **The message of `48f660a` is garbled where it named the lists.** It was written through an
  unquoted heredoc, so the two inline code spans were *executed* before git ever saw them: the word
  after 「a singular-only」 is a `quota(1)` disk-usage table, and the name that should read
  `LATIN_LABEL` is empty. The code and the rows are what they were described to be; the sentence
  belongs here instead, and the trap is recorded with it.

- A thirty-sixth read, on what the re-review of af91f94 found (2026-12-31 review): eight bullets — a
  gate that read one side of the verb, a state tier that knew the noun in one alphabet only, a scope
  rule that trusted one preposition, a cancel count that crossed a comma, a containment the guard
  could not see, two arms with no row, a known unknown the code had already closed, and arithmetic in
  the record that did not add up.

- **The machinery gate read only what stood before the verb.** 「限流已解除，请求超出阈值」 and
  「…请求超出配额」 landed: the gate asked the head clause for a machinery noun and the noun was the
  verb's object. It now reads the whole clause around the verb. The same sentence also showed two
  lists disagreeing about one noun — 配额/用量/额度/上限 were in the lift roads' lists and not in
  `MACHINERY`, so the same word was "this condition" on one road and "somebody else's number" on the
  other; the lists now share the words. What a bare substring match would have cost is a row too:
  unanchored, `rate` matched 「generated」 and 「the generated file exceeded spec」 became this
  account's breach, so the Latin side is word-anchored
  (`a machinery word has to be a word`).

- **One alphabet's state tier knew `quota`, the other did not.** 「限流已解除，fuse exceeded the
  quota」 refused while the same fact written 「配额不足」 landed, because the Han half had
  额度已满/余额已满/已达上限 and no quota words at all. The Han half gained 配额不足/耗尽/用尽/已满 and
  超出配额/用量超出, which is the shape the English half has always had.

- **The scope rule trusted one preposition.** The guard that withholds a disclaimer reading
  「for other users」 was spelled with `for` only, so 「is not in effect **on** other accounts」 and
  「**in the other region**」 landed — the scoped subject is the signal, not the preposition
  (2026-12-31 review). 「for this account」 is still the denial itself.

- **The cancel count ran over the whole tail.** Two negators in one clause cancel
  (「it is not true that the limit was not hit」), but the count read the entire tail, so
  「rate limit is not triggered, no data lost」 lost its denial to a reassurance two commas away.
  Each side of the count is now bounded by the clause it stands in.

- **A range inside a containment verb is the measure again.** The complement rule added last round
  excluded 可控/正常/良好 before 范围 — right for 「超出可控范围」, wrong for 「错误率 100% 在可控范围内」, which says
  it stayed within and differed from 「100% 可控」 only in spelling. A containment lead
  (在/处于/位于/落入) now restores the demotion.

- **Two arms the record credited with no row.** The re-review deleted the bracket's scope guard and
  the excuse side of the cancel count in turn and the whole six-file gate stayed green: the arms
  worked, nothing could see them. Both have rows now (`the same scope in the bracket`,
  `a denial the excuse arm cancels`), and nine mutations — clause window, anchoring, quota words, the
  machinery words, the prepositions, the bracket guard, the tail count, the containment lead, the
  excuse count — each turn one named row red.

- **A known unknown the code had already closed.** AGENTS.md still described 「限流阈值超出可控范围」
  as landing on the compound road while the clause road refused it. The complement rule had already
  made both roads refuse it; the note said so in the past tense and was rewritten, the stale
  `verbDemoted` spelling next to it corrected, and the degree words the veto gained last round added
  to the prose. The genuinely open question beside a containment (「限流在可控范围内」) is recorded
  instead.

- **Arithmetic that did not add up, twice.** The previous commit message counted "twelve new, two
  flipped" rows where its own diff had fifteen and one, and the thirty-fifth read claimed every
  mutation it named turned a row red when two of its eight had no row to turn. Both are corrected
  here with the counts re-derived from `git show`. One coverage gap is recorded rather than papered
  over: this round's reader lane could not drive the card's day row (its stub did not carry the
  points payload the row reads), so the day-row road is unverified for these shapes and is the first
  item for the next round.

- A thirty-fifth read, on what the re-review of f734f9d found (2026-12-29 review, finished
  2026-12-31): eight bullets — a machinery gate that mistook a reference back for another subject,
  one missing -ing, a demotion guard that swallowed its own breach, a disclaimer scoped to somebody
  else, a double negation, a degree word and its neighbours, a neither pair about nothing, and a
  record whose row count and guard were one step out of date.

- **The machinery gate took back what the sentence itself had lifted.** The 34th read's gate asked
  whether the breach verb's own clause named the machinery, and so landed 「限流已解除，然后超出了」,
  「…又被击穿」, 「…超出阈值」 and 「Rate limit lifted, exceeded again」 where the clause before it had
  named the limit and the second clause had no subject of its own — the expensive direction, with
  「汇率超标」 and 「the fuse exceeded its rating」 still landing as the gate intended. Anaphora
  (`breachAnaphora`) now lets a subjectless breach clause refer back to the sentence's machinery,
  and the state word is threaded into `assertedTail` so the bracket road reads the same sentence.
  The gate also gained `BREACH_EN` in the previous commit: its Han half had not reached the English
  verbs at all (「the fuse exceeded its rating」 refused while 「汇率超标」 landed).

- **One -ing decided the day.** `REFUSAL_STATE` knew `rate limit`, `rate limits`, `rate limited`, not
  `rate limiting`, so 「Triggered rate limiting outside the normal range」 landed where
  「Triggered rate limit outside the normal range」 refused — and where the Han twin 「触发正常范围
  之外的限流」 refused. The list now allows `-ing` too.

- **A demotion guard swallowed its own breach.** The 34th read unified `verbDemoted` on both roads
  and pinned 「限流已解除，阈值超出可控范围」 as a measure. The re-review read that sentence, and
  「限流阈值超出正常范围」, as a breach: 可控/正常/良好 followed by 范围/区间 state that the bound was
  crossed, not that the error was harmless. The guard now excludes that complement; the rows that
  pinned the old reading are flipped, and the genuinely demoted spelling (「错误率 100% 可控」) stays
  landed. What the guard does *not* settle stays recorded: a demoted verb is not a disclaimer, so
  the bare state word still refuses.

- **A disclaimer scoped to somebody else implies this account is still in it.** 「限流 is not in
  effect for other users」 and its bracket twin landed while 「限流（其他用户未触发）」 refused — the
  Han arm has read another subject's denial as a refusal since 2026-12-27, and the Latin arm never
  did. `OTHER_SCOPED` now withholds the disclaimer for other/another/free/premium/new/vip users while
  「for this account」 still excuses; the 24-character qualifier cap that had decided 「D4」 is no
  longer the only guard.

- **Two negators cancel, even when one is far from the verb.** 「It is not true that the rate limit
  was not hit」 landed because `englishExcused` took the last negator and excused the verb beside it,
  and the Latin disclaimer arm read the same clause as a lift. Counting negation *starts* (with
  `nor` excluded — it continues the denial it follows) now refuses that sentence while keeping
  「neither hit nor exceeded」 a denial; both the excuse and the disclaimer arms take the check.

- **A degree word borrowed the negation.** 「The rate limit is not always in effect」 landed: `not
  always` is not `not`, and `always`, `usually`, `often`, `consistently` joined the scope veto so it
  cannot settle a day. In the same clause `nor` joined the negator list, so
  「The rate limit was not hit, nor was the quota exceeded」 lands again; the distributed denial
  under `or` (「No timeout or rate limit was hit today」) still refuses — the cheap side, now a row
  rather than an untested compromise.

- **A neither pair about nothing.** 「限流（neither tested nor verified）」 landed under the 34th
  read's `neither [a-z]+ nor [a-z]+` arm, whose two words could be anything. The arm now requires the
  second conjunct to carry this condition's verb, so 「neither hit nor exceeded」 still excuses and
  「neither tested nor verified」 refuses.

- **One record kept two promises it had not checked.** The previous commit message said "eighteen
  more" rows when `git show` had 17, and claimed `verbDemoted` was one function both roads read
  while `actedIn` still carried an inline copy of the same two regexes. The eighteenth row now exists
  (and exposed the English half of the machinery gate), and `actedIn` calls `verbDemoted` — one
  spelling in one place. Every mutation in this read (anaphora, -ing, range complement, other-users
  guard, both sides of the cancel check, degree words, `nor`, the bracket neither arm) turns a named
  row red.

- A thirty-fourth read, on what the re-review of 9eb8ffc found (2026-12-29 review): eight bullets — a
  conjunction that was not a veto word, a reach that answered for another thought's negator, a breach
  that read anybody's number, a guard one road had and one road had not, contractions and idioms the
  arms could not spell, a share built from two different measurements, claims the record made without
  the rows to carry them, and two gaps pinned instead of widened.

- **The conjunction in the join was not a veto word.** 「rate limit is not in effect but triggered」
  refused and 「rate limit is not in effect **and** triggered」 landed — one word decided whether the
  day was claimed (the bracket twin refused both). `and`, `so` and `or` joined `NEG_VETO`, and the
  「so」 that vetoes must not eat the negator's own idiom, so 「not so much as hit」 excuses again.

- **The head window answered for another thought's negator.** The same four-word reach the tail road
  uses let 「no timeout so rate limit hit」, 「without a token the rate limit hit」 and 「no errors and
  rate limit hit」 silence the condition from up to four words away — the Han arm has always demanded
  adjacency, so the same sentence in Han refused. The head bound is two words now
  (`MAX_HEAD_NEG_WORDS`), 「no rate limit applied」 still excuses, and the row 「a temporal clause in
  front of the word」 turns red if the bound is loosened.

- **A breach verb read anybody's number as this breach.** 「限流已解除，汇率超标」 and 「…今日费用超出
  预算」 refused, because 突破/耗尽/超限/超标/超出 only asked whether a limit was crossed, never whose.
  The assertion walk now requires the breach verb's own clause to name the machinery
  (`MACHINERY`: 阈值/限流/风控/配额/冷却/名单/规则… and threshold/limit/rate/quota/rule/policy/window),
  which is the reading 「拦截规则已开启」 has always had.

- **One demotion guard, read by both roads.** The compound road has treated 「超出可控」 as a measure
  since 2026-12-25; the assertion road refused the same predicate, so 「限流阈值超出可控范围」 landed
  while 「限流已解除，阈值超出可控范围」 refused. `verbDemoted` is one function both read. What this
  does *not* settle is recorded: a demoted verb is not a *disclaimer*, so the bare state word still
  refuses — 「限流阈值超出可控范围」 lands and 「限流超出可控范围」 refuses, and no live body of that
  shape has said which is right.

- **Contractions and idioms the arms could not spell.** `isn't` reached `englishExcused` but not the
  Latin disclaimer arms (「限流 isn't in effect」 refused where 「is not in effect」 lifted), `neither`
  was no negator and no denial opener (「rate limit neither hit nor exceeded」 refused), and
  「not so much as hit」 was eaten by the new 「so」 veto. The arms now read all three, in the clause,
  in the bracket and behind the label, and the bracket twin lands with its clause.

- **A share built from two different measurements.** The 0.3.4 sentence said the published package
  carried 212 kB of tests against 1,359,788 unpacked bytes, about 16%. The 212 kB is the size of the
  tarball *with the test entries removed* — a packed figure — and it was set against the *unpacked*
  total. Unpacking the registry tarball and summing the files gives 717,796 B ≈ 52.8%; the direction
  of the old conclusion survives (the suite's share grew), the number did not. This top bullet and
  the thirty-second read both carried it.

- **Claims the record made without the rows to carry them.** The thirty-third read said the two
  known-unknown shapes had "a row each": 「hits 0」 had one, 「applying 该补丁后恢复」 had none — the row
  exists now. It said "eleven rows pin the marks": five do, beside the thirty-second read's two. And
  the four-word bound had no row on either side, so a mutation 4 → 3 or 4 → 20 stayed green across
  the whole gate: the near side is pinned now (「a four-word reach still excuses」), and the far side
  is documented rather than pinned — every five-word sentence this review could write is a denial,
  and a row that pins a wrong refusal would pin a mistake.

- **Two gaps pinned instead of widened.** 「rate limit hit? no」 and 「rate limit hit. Not today.」
  refuse: the negator walk reads only what stands before the verb, and a negator after it belongs to
  the next thought often enough (「hit, not the counter」) that reading it would risk the expensive
  side. 「rate limit no-hit day」 refuses: the hyphen is one of the marks that ends a negator's reach.
  Both are rows now, so a change to either has to face them.

- A thirty-third read, on what the re-review of c9870e7 found (2026-12-29 review): seven bullets — two
  word lists that were not one list, a negator whose reach was counted in characters, a mark set that
  differed between the two windows reading it, a veto that could not see across a space, a byte figure
  that was true of an earlier tree, prose and comments that outlived their subject, and a rerun that
  was not a failure.

- **One breach list, not two.** 突破/击穿/耗尽/超限/超标/超出 have been assertions on the compound road
  since 2026-12-25 (「限流阈值被击穿」 refuses, pinned), and the later-assertion road had never heard of
  them, so the *same verb* answered two ways depending on whether a lift stood in front of it:
  「限流已解除，阈值被突破」, 「…配额已耗尽」, 「…阈值超限」 and 「…the rule tripped」 read as **landed** on
  the clause road while 「限流（已解除，阈值被突破）」 refused — the expensive direction (the card tells a
  person today's points landed on a day the limit fired). `BREACH_HAN` is now spelled once and read by
  both `FIRED_HAN` and `STATE_CONDITION_ACTED`, and the English road gained `trip/exceed/breach/exhaust/reached`.

- **The excuse was bounded by characters, and the characters were an adverb.** 「限流已解除，not truly
  hit」 (7 filler characters) landed while 「…not simultaneously hit」 (16) refused — the same denial,
  read differently because the adverb was long. The reach is now the *clause* the negator stands in
  (`negSegment`) and at most `MAX_NEG_WORDS` = 4 words, so an adverb of any length excuses and a verb
  belonging to a later thought does not; and a scope word in front of the verb borrows the negation, so
  「not only hit」 and 「not merely hit」 refuse where 「not yet hit」 excuses (both from this review).

- **The two windows that ask "is this negator still in the clause?" now use one set of marks.** The
  tail window had gained the full-width marks in c9870e7; its head twin had not, and read only
  `[^.!?;:,,\n]` — so 「限流 is not。系统繁忙」, 「…：系统繁忙」 and 「…（系统繁忙）」 let one clause's negator
  silence the next clause's condition, while the same sentence with a half-width stop refused. The
  review found the en-dash/hyphen half of it (「not – hit」 excused, 「not — hit」 not); the head window
  was the sibling nobody probed, and it was the expensive side. One `NEG_STOP` now cuts both, a quote
  deliberately absent so `isn't` survives to the verb it negates, and five rows pin the marks this read added, beside the two the thirty-second read had added for the tail.

- **A measure in one alphabet is a measure in the other.** The noun-head veto read the character right
  after the verb, and the English verbs are read on the *spaced* text, so the character it saw was
  always a space: 「限流正常，hit ratio 已回落」, 「trigger count is 0」 and 「the hit counter reset」 refused
  where 「命中率已回落」 and 「触发次数已回落」 landed. The veto now steps over the space and reads an English
  measure noun, and 次 joined the Han head list. What is left is documented rather than widened: a bare
  count with no noun (「hits 0」) and an English verb followed by a Han word (「applying 该补丁后恢复」) still
  refuse — the cheap side, with a row each so the gap is measured rather than remembered.

- **A byte figure true of the previous tree.** c9870e7's size bullet says the suite is 1,422,275 B of
  2,573,944 B; that commit's own test blobs are 1,422,348 B, 73 more. The convergence loop had run
  *before* a three-line comment in `test/signinpage-ui.test.mjs` landed, and the as-ships half of the
  figures was unaffected because `test/` is not packed — which is why nothing else noticed. The
  review re-derived the numbers from the commit's blobs and caught it; the method is now a trap in
  AGENTS.md: measure last, edit nothing after it.

- **Prose and comments that outlived their subject.** The `assertedTail` block carried the same
  2026-12-28 sentence twice, which is how a list gets a second spelling; three of the forms the
  thirty-second read named (`auto_blocked`, `already_fired`, and the Han twin 「限流（未触发）命中」) had no
  row at all, and the two known-unknown shapes were written as "measured" with nothing in the suite to
  measure them — five rows now exist and each is red under the mutation it names; that read also
  attributed the 12→16 widening to the re-review of a9aa07c when `git log -S` says 1e60f18 did it on
  the re-review of 7498b41, and claimed the parent had read the Han forms as refusals without having
  run one — both fixed here, and the Han twin is now a row rather than a sentence.

- **A red mark that was never a red test.** Run 52409354838, whose commit (`11ea9a3`) was amended away,
  shows failure on the branch, and the jobs that failed are `macos` and `bun (macos-latest)` with
  `steps: 0` and no log — the starved hosted runner of AGENTS.md's trap, not a defect to fix. Run
  52416631503 (`c9870e7`) lost `macos` the same way; every other job of both runs passed, and
  `gh run rerun --failed` is the whole answer.

- A thirty-second read, on what the re-review of 1e60f18 found (2026-12-29 re-review): four bullets —
  a filler that stopped at the ASCII punctuation only, a boundary that hid the verb in a field name, a
  documented width no row reached, and a number whose referent read as somebody else's.

- **The excuse filler crossed a full-width stop.** The look-back widened to 16 characters in
  1e60f18, on the re-review of 7498b41, and the filler inside it excluded only ASCII
  `,.;:!?()` — so 「限流 rate is not in effect。triggered」, 「…，triggered」, 「…；triggered」,
  「…：hit」, 「…、triggered」 and 「…—triggered」 all read as **landed** where the same sentence with a
  half-width `.` refused and where the bracket road refused: a stop is a harder edge than `but`, and
  the mark's width was deciding the answer (expensive direction, new in 1e60f18). The class now
  excludes 「。，；：！？、—」 and a newline.

- **`\b` hid the verbs that are written with one.** This round's 「限流（未触发）rate_limit_triggered」,
  「auto_blocked」 and 「already_fired」 landed because `_` is a word character, and 「hitting the
  limit」 and 「applying to you」 landed because the stems allowed none of those inflections — while the
  same sentence written in Han, 「限流（未触发）命中」, refused on the parent too, which is the agreement these
  rows exist to keep. The boundary is a letter boundary now
  (`(?<![A-Za-z]) … (?![A-Za-z])`), which still refuses to see `hit` inside 「whitelist」, and the
  stems tolerate the form a log line uses: dropping the `fir…ing` stem turns 「an assertion in a
  prefixed field」 red, dropping `命中` from the Han list turns 「the same assertion in Han」 red, and
  putting `\b` back turns 「an assertion in an identifier」 red. What the letter boundary does *not* fix is recorded as a known unknown: the noun-head veto
  (「命中数 0」 is a measure) is Han-only, so 「hits 0」 refuses — the cheap side, and widening it is
  what risks the expensive one.

- **A documented width needs a row on each side of it.** Narrowing the slice 16 → 12 and the filler
  13 → 9 each changed no row: the sentence the comment names (「is not currently in effect」) was in no
  table. Two rows now sit inside the window and outside it, and each of the two mutations turns one
  red — which is also the pattern the thirtieth read's own bullet promised and had not delivered for
  the 400-character cap.

- **Two claims in the docs were about the wrong thing.** The size bullet said the suite is 55.3% of
  「a package that still carried them」, which reads as the published 0.3.4; it is *this* tree re-packed
  with the entries appended; the true 0.3.4 share is 717,796 B of 1,359,788 B, about 52.8% — the
  212 kB ≈ 16% written here was a packed-tarball size read against an unpacked total, corrected in the
  thirty-fourth read below). The `isChrome` comment credited its `name !== ""` clause with the withholding,
  but an empty name already fails the regex — the clause states the rule and is kept for that; the
  sentence says so. And the Windows half, which no macOS run could reach, is now closed by the
  evidence: run 52322327033 failed `its module load swept a profile whose owner is gone` at `a9aa07c`,
  and the `windows` and `bun (windows-latest)` jobs of `1e60f18` both passed.

- A thirty-first read, on what the re-review of 7498b41 found (2026-12-28 re-review): five bullets —
  two alphabets forced into one pass, an excuse that lost to the reading without its spaces, a
  guard that consented when it could not ask, a temp directory under another name, and a row that
  passed by saying nothing.

- **The English verbs were read inside other words.** One `FIRED` alternation covered both
  alphabets, and without boundaries 「限流（未触发）whitelist cleared」 fired (`hit` inside
  `whitelist`), as did 「firewall on」 (`fire`) and 「please see the architecture doc」 (`it…`). The
  check-in refused a day that landed and the send refused a code that went — the cheap side of the
  ledger, but a cheap side reached by the reader inventing a verb that was never written. The list
  is two lists now: the Han verbs, which are wordless, and the English ones between `\b`, and
  `trigg(?:ered|er|ers|ed|ing)` because 「triggered」 is neither 「trigger」 nor 「triggered」's stem
  (the first cut matched 「trigg」+「er|ed」 and read 「triggered」 as no verb at all).

- **The reading without spaces won every argument.** The veto became `assertedTail(bare) ||
  assertedTail(tail)` last round so an English verb could keep its word breaks, but an OR of two
  readings is dominated by the one that sees more assertions: 「rate is not yet triggered」 lost its
  `not` in the space-free clause (`notyet` has no boundary) and refused, where the spaced reading
  excuses it. The alphabets are separated instead of duplicated: the Han verbs are read on the
  space-free clause, where 「（未 触发）」 is the denial it is, and the English verbs on the clause with
  its spacing kept, which is the only text in which a boundary exists.

- **The guard consented where it could not ask, and the window in the comment was not the
  window.** A missing `ps` or a failed `tasklist` returned "yes, a browser" on one road and "no" on
  the other; both now withhold the kill when the platform cannot name the pid, which is what
  AGENTS.md's sentence said all along. The excuse window quoted as "fifteen characters away" is in
  fact bounded by a 12-character slice, which no row could reach — widened to 16 and the comment
  names the slice, not a number that cannot bind.

- **The nested run's temp directory has another name on Windows, and one row passed by returning.**
  The no-browser sweep row set `TMPDIR`; `os.tmpdir()` on Windows reads `TEMP`/`TMP`, so the child
  swept the real temp directory and not the fixture root. All three are set now — unverifiable
  here, and the Windows job is the check. The row also began `if (typeof Bun !== "undefined")
  return`, which is the silent non-coverage this file exists to print a reason against; it skips
  with one.

- **A seam, so the guard is testable at all.** `identifyPid` is held apart from `isChrome` because
  the branch that matters — no answer — cannot be produced by a machine that always answers. The
  row takes the answer away and asks that the process still live; making "no answer" consent turns
  that named assertion red, and the mutation that reads the English verbs on the space-free clause
  turns the boundary rows red.

- A thirtieth read, on what the re-review of da6ac67 found (2026-12-28 re-review): seven bullets — an
  English verb the assertion walk could not see, a bound pinned only from one side, a future word
  dropped without being asked, a sweep no row could reach, a fixture namespace two runs shared, a pid
  guard that had no way to ask on Windows, and a nested run handed a POSIX-only path.

- **The later-assertion walk learned the English verb.** The trailing qualifier added to the
  bracket's English arm opened with the alphabet of an assertion: 「限流（rate is not in effect but
  triggered）」 read as landed, where the same sentence in Chinese — 「限流（未触发）但已触发」 — refuses,
  and where the previous commit refused in both. The walk only knew the Han firing verbs, so
  `triggered`, `fired`, `blocked` and `in effect` passed under it; they are one list now, read in
  both roads, and a negator excuses only as the word standing next to the verb in either language:
  「no longer in effect」 lifts, 「is not in effect but triggered」 does not, because 「not」 sits
  fifteen characters away. The walk is read with the spacing kept as well as without, since an
  English verb needs its word breaks — and a Han denial keeps working across them, so
  「限流（未 触发）」 is still the aside.

- **The bound is now pinned from both sides, and 今后 came back.** Rows sit just inside and just
  past the 400-character cap, so a raised cap is caught (an earlier mutation to 4000 changed no
  row at all). And removing 之后 and 以后 from the walk's skip list had taken 今后 with them:
  「限流（未触发）今后阈值已触发」 went from aside to refusal with no doc and no row behind it. 今后 names a
  time the sentence has not reached, the way 将来 and 明天 do, so it stayed in the list and is pinned.

- **The no-browser sweep has a row.** The commit's own message said the sweep runs even when the
  file drives no browser, and no test could see it: forcing the call back behind `if (CHROME)`
  changed no row, while the behaviour differs decisively — a seeded dead-owned profile survived
  the guarded tree and vanished in the fixed one. The row runs this file in a nested `node --test`
  with `CODAR_UI_TESTS=0` and asserts its module load swept, which also required dropping
  `NODE_TEST_CONTEXT`: the runner's own marker makes a nested run stand in for the parent and
  load nothing.

- **The nested run's file path was POSIX-only.** The no-browser row handed the child
  `new URL(import.meta.url).pathname`, which on Windows is `/C:/Users/.../file.mjs` — a leading
  slash no Windows path has — so the child exited 1 with "Could not find" instead of loading the
  file, and the row failed there while passing on Linux and macOS. `fileURLToPath` is the function
  that means this (CI run 52317052225, 2026-12-28 re-review).

- **Windows had no way to answer the pid guard, and the new row said so.** `isChrome` returned
  true on `win32` — there is no `ps` — so the sweep signalled whatever pid it remembered, which
  is what the guard exists to prevent, and the CI row failed exactly there. `tasklist` answers the
  same question, so it is asked on Windows; where neither program exists the old behaviour stays,
  and the row skips with a printed reason rather than asserting nothing.

- **The sweep tests got a private root.** They create `magpie-page-*` fixtures in the shared temp
  directory and then ask the sweep about them, so a second concurrent run of this file sweeps
  their fixtures first: the row went red under one reviewer's copy and passed alone under
  another's, and neither was wrong about the code. Each now points the sweep at its own
  `codar-sweep-*` root.

- **The doc's 24 characters were never reachable there.** AGENTS.md said a trailing run of up to
  24 ASCII characters is allowed, but the bracket's own 40-character content cap binds first, so
  「（rate is not in effect <24 a>）」 and 「（rate is not in effect <25 a>）」 both refuse and the pair
  discriminated nothing. The sentence says what bounds it now; a comment splice that had eaten a
  dated sentence in `assertedTail` was repaired in the same pass.

- A twenty-ninth read, on what the re-review of 06cb1fd found (2026-12-28 re-review): four bullets — a window that the bracket's own length ate, a look that a longer window lent across a clause, an English aside that would not take a qualifier, and a sweep that trusted a remembered pid.

- **The look past the state word is a cap, not a window.** 06cb1fd raised 24 characters to 48 so a bracketed English aside would fit, and the number became the rule: 「限流（rate is not in effect）」 followed by filler and 「已触发」 read landed once the bracket ate the window (the parent refused, because its English bracket was never parsed at all), while 「限流（未触发），提示内容…已触发」 — the same shape, 22 to 45 characters out — flipped the other way and refused. The tail is now a 400-character bound with no cut at a stop: the later-assertion walk crosses clauses on purpose (「限流未触发。才怪」 is a refusal, and stays one), and the arms carry their own edges.

- **An English aside may be qualified.** 「限流（rate is not in effect in the log）」 refused in the bracket while the clause lifted it: the bracket arm was anchored at the end of the segment. A trailing run of ASCII (up to 24 characters) is allowed now, and nothing Han, which would be another subject inside the same bracket.

- **之后 is not a past marker.** It sat with 之前/昨天/下次 in the walk's skip list, so 「限流（未触发）之后阈值已触发」 — and the same with an English aside — read as landed. An assertion introduced by 之后 is later in this sentence, not in another time; the marker came out, and the shape is pinned.

- **The sweep stopped trusting what it remembered.** `process.kill(pid, 0)` answers EPERM for a pid that exists under another uid, which the bare catch read as dead; a browser pid recorded a day and a half earlier is a pid that may have been recycled to something else, and the sweep SIGKILLed it. A remembered browser is now killed only when `ps` says the pid is a Chrome, EPERM counts as alive, a symlinked profile is unlinked instead of followed (`rmSync` on a link removes the target's tree), the sweep runs even when the file drives no browser, and the signal handlers keep the shell convention 128 + signum (SIGHUP was exiting 143). Rows for each shape above, and three harness tests: a marked profile whose owner pid is gone is swept while a live one is kept, a symlinked profile is unlinked without touching its target, and a remembered pid that `ps` says is not a Chrome is left running (whether `EPERM` counts as alive cannot be tested without a second uid, so it is read from the code).

- A twenty-eighth read, on what the re-review of 8801eb0 found (2026-12-28 re-review): four bullets — a bracket road with no English arm, a window that cut a long label, a compound lift missing from the clause's rest words, and the rows that pin them (the leak the same night found is the bullet above).

- **The bracket road reads the English aside the way the clause does.** 「限流（rate is not in effect）」 refused while 「限流 rate is not in effect」 lifted, although 8801eb0's own bullet said "clause and bracket alike": `bracketDenies` had Han arms only, and its content cap (18) and the 24-character tail could not hold the English sentence. It takes an English arm over raw segments (label prefix, an auxiliary, `not`/`no longer`, the lift words), the bracket cap is 40 and the tail 48, so 「（rate limit is not in effect）」 and 「（is not in effect）」 lift and 「（gateway is not in effect）」 refuses like its clause twin.

- **A label is one token before the English disclaimer, however long.** The eight-character window swallowed the leading label for `frequency`, `rate limit`, `rate-limit`, `rate_limit` and `ratelimit`: 「限流 frequency is not in effect」 refused while its bracket lifts. The clause's Latin arm strips the label before it reads (from the one `labelSource`), so every label the patterns accept now reaches the disclaimer; 「限流 ip is not in effect」 still refuses.

- **The rest and expiry arms take `恢复正常` and `稳定`.** 「限流冷却已过恢复正常」 and 「限流正常）已恢复正常」 refused while 「限流正常恢复」 lifted, and 「限流稳定」 refused while 「限流（稳定）」 lifted: the bracket's lift list carried the compound and 稳定, the clause's rest words did not. Both now read `正常|良好|无误|可控|稳定|尚可|恢复正常`, and the trailing lift of a rest word or an expiry takes `恢复正常`.

- **Pinned and written down.** Twelve new rows (the bracket English asides, the long labels, the compound lift, 稳定 and its negation); the twenty-seventh read's "eight new rows" was nine; the Latin arm's comment now says what it does (trims the leading whitespace and a label) instead of the tail it once read.

- A twenty-seventh read, on what the re-review of 566a4e9 found (2026-12-28 re-review): four bullets — an English disclaimer that kept the old prefix, a label that could not be hyphenated, a stray mark that swallowed the lift behind it, and an opener that had already closed.

- **The English disclaimer takes the same prefix rule as the Chinese one.** 「限流 ip is not in effect」 lifted while 「限流（ip is not in effect）」 refused: the Latin arm still read the raw tail through an eight-character window, so any word could stand before `is not in effect` (2026-12-28 re-review). It reads the tail with its leading whitespace trimmed and accepts only its own words (`is`, `not`, `no`, `lifted`, …) or this condition's label before them, so 「限流 rate is not in effect」 lifts and 「限流 ip is not in effect」 refuses, clause and bracket alike.

- **A label may be written with a joiner.** 「限流 rate-limit 未触发」 and 「限流（rate_limit 未触发）」 refused on both roads while 「限流 rate limit 未触发」 lifts: the label spelled its two words with no separator. It takes a space, a hyphen or an underscore now; 「rated」, 「rateX」 and 「rates limit」 still refuse.

- **A stray closing mark is dropped, not obeyed.** 「限流正常）已解除」, 「限流正常已解除」 and 「限流冷却已过）已解除」 turned into refusals: once the mark stopped being an edge, the arm that had read through it stopped before the lift. A mark with no opener is removed from the clause before the arms read it, and the rest and expiry arms accept a lift that follows without a comma. 「（提示）限流冷却已过）未解除」 refuses — a bracket that the same clause already closed is not an opener (the look-back counts, it does not just search).

- **Rows and boundaries.** The shapes above are pinned (nine new rows, both directions), `LIFT_VERBS`'s prose list is the constant's list, and the two written boundaries stay written rather than guessed: a bare number carries two dots at most (「（10.10.0.1 未触发）」, 「（2.1.3.4 未触发）」 refuse; 「（v2.1.3.4.5 冷却已过）」 lifts) and 「（v8 未触发）」 is read as a version because it is spelled like one.

- A twenty-sixth read, on what the re-review of afb0406 found (2026-12-28 re-review): four bullets — a rule that reached one road, a window that swallowed a word, a closing mark with no opener, and a prose list that was not the list, with the rows and written boundaries that hold them.

- **The label rule now holds in the clause too.** afb0406 scoped the Latin half of the label to the limit's family inside the bracket only, while the clause head's non-Han atom swallowed any run of letters: 「系统繁忙 rate 已解除」 claimed the day and answered the send 200 while its bracket refused — the same sentence, two roads, the expensive side, and the roads had agreed before that commit. The atom lost its letters and the label is the only way a Latin token enters a head, from the one `labelSource(word)`, so the clause now refuses and 「限流 frequency 未触发」, 「限流 rate limit 未触发」 lift as their brackets do (a nine-letter word was also beyond the disclaimer's eight-character window).

- **A closing mark ends a clause only where a bracket was opened.** 「限流冷却已过）未解除」 landed after the previous round put closing marks in the two clause lookaheads: the mark was never opened, and the 「未解除」 behind it went unseen. The opener is now looked for in the clause before the state word as well as in the tail, so a stray mark leaves the refusal alone while 「限流（quota 冷却已过）」 still lifts.

- **Prose that names a list has to be the list.** AGENTS.md's `LIFT_VERBS` enumeration carried 「到期/到/过」, which are the separate expiry arm, and omitted 修复 and 移除, which are in the constant; its Latin-label list stopped at 「frequency」 and the code also takes 「frequencies」. Both sentences now match `lib/internal.mjs`, and the reads of 2026-12-28 are described without a range a later read can stale.

- **Pinned, and where the boundary stays.** Rows for the clause label (both directions), the stray closing mark against the opened one, 「系统繁忙（一切正常）」 (a qualifier is family-agnostic by intent), 「（2.1.3.4 未触发）」 as an address against 「（v2.1.3.4.5 冷却已过）」 as a version. The bare number's two-dot cap and 「（v8 未触发）」 being read as a version are written boundaries, not oversights.

- A twenty-fifth read, on what the re-review of a2ac8ae found (2026-12-28 re-review): four bullets — a label that was not the family's, a stem that was not a word, a bare number and an address, and a bracket edge that did not stop at its own closing mark.

- **A Latin label belongs to the limit's family.** One flat `LABEL` opened every family's arms, so 「系统繁忙（rate 已解除）」, 「维护（rate 已解除）」 and 「超时（quota 均已解除）」 read as lifted — a refusal read as landed (2026-12-28 re-review). The version half still opens any bracket; the Latin words (rate/rates, limit/limits, rate limit, quota/quotas, frequency/frequencies) open only the limit's family. `frequenc` was a stem that matched only its own truncation; full words and their plurals match now. `rated` is not `rate`.

- **A bare number is a numbered denial, an address is not a version.** The label's version half now takes `2`, `2.1`, `v2.1`, `v2.1.3.4.5` and `v2.1-beta`, but a bare dotted number carries two dots at most, so 「（10.10.0.1 未触发）」 refuses; a `v` number takes no bare letter run after its digits, so 「（v2ray 未触发）」 refuses while 「（v2 正常）」 lifts. 「（v8 未触发）」 is accepted as a version because it is spelled like one; that boundary is written in AGENTS.md.

- **A closing bracket ends the clause it closes.** 「限流（quota 冷却已过）」 refused while 「限流（rate 冷却已过）」 lifted, because the English word `quota` is also a state word whose own tail ends at `）` and the expiry lookahead knew only opening brackets; and a lift qualified by 一切 (「限流（未发生数据，一切正常）」) refused where its clause twin lifted. Both lookahead classes take closing brackets and 一切 joins the lift qualifiers.

- **Docs.** The twenty-second read's fixture count says eight bad, its read-order sentence was reworded so that no later read can make it stale, and the twenty-third read's enumeration matches its four bullets. The unconditional outcome tier still reads 「未发生失败」 as a refusal (a sentence denying a failure is a failure sentence); that is recorded with the other known gaps rather than changed here.

- A twenty-fourth read, on what the re-review of 952c6d0 found (2026-12-28 re-review): four bullets — an object rule that lived on one road only, a label that could not sit beside a lift, a bare digit read as a version, and a scan that stopped at a closing brace.

- **The clause took the bracket's object rule for 发生/影响.** 「限流（未影响用户）」 was a refusal while 「限流未影响用户」 lifted, and 「限流未发生数据丢失」 with it: the bracket read 「影响用户」 as reassuring about another noun and the clause arm matched 未影响 with no object at all (2026-12-28 re-review). 发生/影响 now deny the condition only with a short own object (错误/异常/失败/数据/限流/重试/风控) or with the clause ending there, on both roads. This was the expensive direction on a pre-existing edge.

- **A label sits beside a lift too.** 「限流（v2.1 已解除）」 and 「限流（v2.1 冷却已过）」 refused while their unlabeled twins lifted; the version label now opens the bracket's lift and expiry arms as well as its denial arm, from one `LABEL` constant at module scope so the two arms cannot spell it twice.

- **A version label, not any word with a digit.** After the previous round 「限流（http2 未触发）」 lifted because the rule was "contains a digit"; the label is a version (a `v` number or a dotted number) or this condition's own Latin word (rate/limit/quota/frequenc), so 「（rate 未触发）」 lifts while 「（http2 未触发）」 and 「（gateway 未触发）」 refuse. A label is not a subject. The class takes `v2.1-beta` now (it was eight characters in total).

- **A regex literal opening a line after `}` is scanned, and the order sentence counts what is there.** The scan read a slash after `}` as a division, so a dead literal on the line after a block closed stayed green; it opens a literal when nothing but spaces precedes it on its line, and the fixture list grew an eighth shape. The twenty-second read's stale "the four reads added on 2026-12-28" was reworded to name the descending order only, which no later read can stale (a range written here went stale twice in a day). The `${…}` template gap stays written down.

- A twenty-third read, on what the re-review of 25f6b9c found (2026-12-28 re-review): four bullets — a space count that was still a count, a line-ending half of a rule, a label that could be any word, and two claims the round made without a row behind them (a change with no test, and a scan arm reading the wrong side of the slash).

- **A run of spaces is one space, of any count.** The clause's denial arm still read the original tail with a window of four characters, so 「限流未     触发」 refused while its bracket lifted, and 「限流冷却     已过」 lifted because that arm read the space-free tail (2026-12-28 re-review). The Han half of the disclaimer reads the space-free tail now; the Latin half keeps the original, since `is not in effect` has no space to lose.

- **A CRLF that only wraps a bracket is not an edge inside it either.** The segment trim named spaces, tabs, a full-width space and a line feed but no carriage return, so 「限流（\r\n未触发）」 refused where 「限流（\n未触发）」 lifted, and inside one segment the trailing-break behaviour differed from the leading one. Carriage return joins both ends of the class.

- **A leading label has to look like a label.** The bracket arm took any Latin word before the denial, so 「限流（gateway 未触发）」, 「（user 未触发）」 and 「（client 未设置）」 read as this limit's own release — the expensive direction — while the same subjects in Han characters refused (2026-12-28 re-review). The label now carries a digit, which is what a version is: 「（v2.1 未触发）」 lifts, 「（gateway 未触发）」 refuses. The dead whitespace class left in the expiry arm by the same commit came out.

- **Two rules were claimed and not defended.** Reverting the send road's separator-preserving tail left the suite green, so 「验证码已发送，限流（。未触发）」 — a bracket a clause stop opens — is a row now (red under that revert, green on the tree); and the scan's `)` arm tested the text after the *opening* slash, which no real pattern starts with, so `if (a) /…/.test(b)` was still a division to it. It reads what follows the closing slash now, with that shape in the pinned list. The docs also say which file the suite total counts (`native/cmd/codar-proxy/main_test.go`, not a bare `main_test.go`, which matches no file) and name one bullet as the figure of record (2026-12-28 re-review).

- A twenty-second read, on what the re-review of faafc61 found (2026-12-28 re-review): four bullets — a send road that repaired what the bracket said, a line break at a bracket's edge, a run of spaces, and a guard that still could not reach a keyword position.

- **One space is not a run of three.** The clause arms now read the tail with its spaces removed, of any width and any count, so 「限流冷却     已过」 and 「限流（冷却     已过）」 answer alike, and a spaced denial (「限流（未 触发）」, 「限流未 触发」) no longer reads as an assertion the sentence never made — the later-assertion walk and the negation arm take the space-free tail, while the English arms still read the original, because `is not exhausted` needs its word break.

- **A line break that only wraps a bracket is not an edge inside it.** Each bracket segment is trimmed of the whitespace that only wraps it, and keeps a line break between two words as an edge: 「限流（冷却\n已过）」 still refuses with 「限流冷却\n已过」, while 「限流（黑名单已清理\n）」 and 「限流（未触发、\n未命中）」 lift, as their clause twins do. A version label may lead the denial now as well as trail it (「限流（ v2.1 未触发）」).

- **The send road keeps the separators it split on.** It rejoined a split sentence with a comma, which turned a bracket cut by a newline into a clean denial the tail veto could not see: 「限流（\n未触发）」 was a refusal to the check-in and a sent code to the prefixed send. The tail is the original substring from that part onward, and the three roads agree.

- **The guard scans for the shapes it names, and the scan is pinned.** `return /…/` and `if (a) /…/.test(b)` open a literal now, a closing slash is found escape-aware, and one test carries eight bad and seven legitimate shapes so that reverting the scan cannot stay green while the tree happens to be clean (the scan does not walk the `${…}` inside a template: a dead literal written there is still a green suite, 2026-12-28 re-review). Two read sections whose counts ran into the next section (twelfth, ninth) say four; the reads of the 2026-12-28 re-review sit in descending order, newest first.

- A twenty-first read, on what the re-review of 1ccb310 found (2026-12-28 re-review): three bullets — a whitespace class that was not the class it named, a strip that erased a line break, and a guard that missed the shape it was written for.

- **A space, of any width.** The previous round wrote the expiry arm's allowance as three ASCII spaces while its own sentence said a space, a full-width space or a tab, so 「限流冷却　已过」 and 「限流冷却\t已过」 refused where 「限流冷却 已过」 lifted (2026-12-28 re-review). The class names the three now, with rows for the full-width and tab forms.

- **A line break is an edge in the bracket too.** The bracket's own whitespace strip removed every run of whitespace, including a newline, so once the clause stopped at a line break the two roads answered 「限流冷却\n已过」 and 「限流（冷却\n已过）」 differently — a disagreement the previous commit had exposed rather than fixed. The strip takes spaces and tabs now, and the bracket refuses exactly where the clause does.

- **The guard could not see the shape it names.** The new test looked for a regex body that seemed like syntax with a predicate that parsed as an optional group, so `/^(?:（|${LIFT_VERBS})/`, `/" + LIFT_VERBS + "/` and any literal sitting behind a URL or a trailing comment on the same line passed it, while a block comment or a template quoting the old arm was reported. It scans the file with its own state over strings, templates and comments now, treats a character class as literal, and flags `" + `, `+ "` and `${` outside a class; verified against a scratch file holding four bad shapes and five legitimate ones.

- A twentieth read, on what the re-review of e5d89f2 found (2026-12-28 re-review): four bullets — an arm written in the wrong syntax, a window noun in one list and not the other, a space that was not a space, and a verb list nobody can pin.

- **One of the three arms never existed.** The bare-bracket arm had been turned into `/(?:" + LIFT_VERBS + ")/` — inside a regex literal that is the text `" + LIFT_VERBS + "`, so it matched nothing anything could send, and the previous round's sentence about "both bracket arms" described a road that was not there. `node --check` passes it, the suite passes it, and removing it changes nothing; it is gone, since the lift arm of `bracketDenies` was always the one answering a bracket, and `test/style.test.mjs` now fails any regex literal that carries concatenation syntax.

- **A window noun in one list and not the other.** `WINDOW_WORDS` gave a busy system 时间 while `BUSY_NOUNS` did not carry it, so 「系统繁忙有效时间已过」 lifted while 「系统繁忙（有效时间已过）」 refused — the same drift, in the other direction, from the round before. A window noun now has to be in the family's own noun list, and 时间 joined the busy and degree lists (「冷却」 deliberately did not).

- **A space is not an edge; a newline is.** The expiry arm allowed `\s*` between a window and its verb, which crossed a newline the every-other-window list stops at (「限流冷却\n已过」 lifted). The allowance is a space now, which is what the bracket's own stripping does, and the sentence in AGENTS says so.

- **Both halves of the verb list have rows.** 移除 was pinned only in the bracket, so dropping it from the clause arm cost nothing; 「签到成功，限流已移除」 is a row now, and so are 「限流已发布」 (not a lift verb) and 「频繁（已解除）」 (a degree with no count).

- A nineteenth read, on what the re-review of a64aa2c found (2026-12-28 re-review): six bullets — a rest word outside the family, a window that differed again, a head with no length, a degree unscoped in one road only, a verb list spelled three times, and pins that prove less than they claim.

- **A rest word names the condition too.** 「限流原因已恢复正常」 lifted in the clause while 「限流（原因已恢复正常）」 refused, because the arm for 正常/良好/可控/尚可 still crossed any six characters and ignored the family lists. It reads the same scoped head now.

- **An expiry names its own family's window.** A busy system's window is its maintenance window, not a rate limit's cooldown, so 「维护窗口已过」 lifts both ways while 「超时冷却已过」 refuses both ways; the busy and degree lists gained 窗口/期限/有效 and the limit list gained 配额/用量/风险, which is the noun 「限流配额已恢复」 always was.

- **The head reaches as far as it is told.** `liftHead` was a repeated group inside a repetition, so `{0,8}` bounded nothing and 「限流 xxxxxxxxxxxxx 已解除」 lifted on a run of letters (it claimed here, refused on the parent). The atom is one token now and the caller counts them.

- **A degree asks in both roads.** `NEEDS_HEAD` lived in the bracket only, so 「频繁均已解除」 claimed beside a bracket that refused; the clause asks for the count now too.

- **One verb list.** The lift verbs were spelled three times — inside `bracketDenies`, in the clause arm and in the bare-bracket arm — which is how 发布 came to lift a clause and not a bracket, and why the previous round's own instruction ("add it once, not per road") was false the day it was written. All three arms read `LIFT_VERBS` now.

- **What the pins prove.** Nine of the fourteen rows the previous round added fail on its parent; five (「频繁（调用次数均已解除）」, 「错误名单已全部清理」, 「限流名单已清理」, 「系统繁忙名单已清理」, 「超时窗口已过」) are regression pins, not evidence for that round, and are named as such. The send road's 频率/频繁 joined a list no row exercised — the tail veto on 「验证码已发送，请求过于频繁」 — so it has one now.

- An eighteenth read, on what the re-review of 51fb876 found (2026-12-28 re-review): three bullets — a head scoped in one road only, a window list that differed between the roads, and a family that could not be reached.

- **Both roads read the same head.** The previous round scoped the bracket's lift head to the condition's own nouns and left the clause road's head as any eight characters, so 「系统繁忙（冷却已过）」 refused while 「系统繁忙冷却已过」 settled the day as claimed, and 「限流冷却已过未解除」 lifted because nothing asked where the clause ended. The clause road now uses the same per-family head, requires the expiry forms to close their clause, and the noun lists are one set of three constants in `lib/internal.mjs` rather than a spelling per road.

- **A window the limit owns is a window the limit can name.** The bracket's limit list had 冷却/时间 but not 窗口/期限/有效, which the clause list carried, so 「限流（窗口已过）」, 「限流（期限已到）」 and 「限流（有效时间已过）」 refused beside their lifting clause twins. One list now serves both, and it gained 次数/调用/访问 and the verb 移除 (「限流（名单已移除）」).

- **The degree family was unreachable.** 频率 and 限频 sat in both family tests and the limit test ran first, so the arm written for a degree word could only ever be reached by 频繁, and a limit's own word was left to demand a noun: 「频率（正常）」 and 「限频（均已解除）」 refused beside 「限流（正常）」. 频率/限频 are the limit's words and only 频繁 names a degree (2026-12-28 re-review). The send road's scope list also carried 频率 but not 频繁, so a send refused by frequency read as sent there while the check-in refused it.

- A seventeenth read, on what the re-review of 9f71fe4 found (2026-12-28 re-review): three bullets — a class window lost with the span, a lift list that split in two, and a head that cancelled any word in the sentence.

- **The class word counts through a filler, and the day's subject is not an escape hatch.** Dropping the four-character window to an account noun also dropped 「别人的账号还没有签到」, 「已领取的账号还没有签到」, 「各位用户还没有签到」 and 「新来的你今天还没有签到」: the guard only met the noun when it stood *directly* in front of it, so a 的/位/个/名/类/来 between the class and its noun let those state this account's day open (2026-12-28 re-review). The filler is allowed now, and so is the person the sentence addresses — while an adjunct still is not a class: 「登录后今天还没有签到」 and 「签到活动今天还没有签到」 stay open. The guard's verb half had no row at all; it has one.

- **One lift list, read the same way in the clause and the bracket.** Adding 到期/到/过 to the bracket alone broke the parity the previous bullet claimed: 「限流（冷却时间已过）」 lifted while 「限流冷却时间已过」 refused. The clause arm takes the same forms now, and a bare 到/过 counts as a lift only behind a window the reader can name (冷却/时间/期限/有效/窗口), so 「超时次数过多」 is still 「过多」 — a refusal — and 「限流（已过期）」 says nothing about what expired and stays a refusal too.

- **The head of a lifting bracket belongs to the condition it cancels.** A flat head list let 「系统繁忙（冷却时间已过）」, 「错误（名单已全部清理）」 and 「超时（已到）」 read as asides — a real refusal settled as a landed day, the expensive direction — because 冷却/名单/通道 are somebody else's nouns. The head is now chosen per family (the limit's own words, a busy system's own words), and a word that names a degree rather than a condition (频繁) requires its bracket to name what was frequent.

- A sixteenth read, on what the re-review of ecc7e63 found (2026-12-28 re-review): two bullets — a lift head that was closed where the clause was open, and a class guard that was wider than the class.

- **The bracket's lift head takes this condition's nouns and adverbs in any order.** Closing it to a bare vocabulary list refused 「限流（已恢复正常）」, 「（均已解除）」, 「（都已解除）」, 「（彻底解除）」, 「（自动解除）」, 「（已自行解除）」, 「（限制已解除）」, 「（恢复正常）」, 「（状态恢复正常）」 and 「（冷却已过）」 while the clause lifted the same words — the bracket had become a narrower reading again, in the expensive direction: a landed check-in answered failed and a send answered 429. The head now admits the machinery's nouns and adverbs in any order plus the verb forms 恢复正常/到期/到/过; 「（缓存服务正常）」, 「（支付通道正常）」, 「（告警已解除）」, 「（风控模型正常）」, 「（白名单正常）」 still refuse, and the 拦截 caveat (a bare 拦截 is read as the asserted verb) is written down.

- **An adjunct before the day word is not a class modifier.** 「登录后今天还没有签到」, 「签到活动今天还没有签到」, 「免费试用今天还没有签到」 and 「本次领取今天还没有签到」 were read as classes because the guard crossed any four characters; it crosses only an account noun (账号/用户/账户/会员, with a 的/位/个/名/类/来 filler in front of it) or the person the sentence addresses, so a class word still counts in 「别人账号今天还没有签到」, 「新用户今天还没有签到」 and 「别人的账号还没有签到」 while an adjunct leaves the day open (2026-12-28 re-review).

- A fifteenth read, on what the re-review of e13a4c7 found (2026-12-28 re-review): three bullets — a bracket that lifted for any eight characters, a class word that stopped counting one word away, and the send road's own period.

- **The bracket's lift head is this condition's vocabulary, not any noun short enough.** The round that widened the head to 「any own noun up to eight characters, unless it is on a list」 let 「限流（缓存服务正常）」, 「（支付通道正常）」, 「（短信通道正常）」, 「（告警已解除）」, 「（风控模型正常）」 and 「（白名单正常）」 settle a refused day as claimed — the deny-list is finite, and AGENTS says a bracket may not reassure about *another* noun. The head is now built from the machinery's own words (风控/限流/阈值/规则/策略/拦截/防护/名单/黑名单/冷却/时间/通道/状态/服务/系统/流程/平台/今日/本次 …), so an unlisted subject cannot lift, while 「（黑名单已清理）」 and 「（冷却时间已结束）」 do.

- **A class word is still a class when the day's own word stands between**: 「别人账号今天还没有签到」, 「新用户今天还没有签到」, 「注册账号今天还没有签到」 opened this account's day because the guard only looked immediately in front of the subject. The lookbehind crossed up to four characters of the clause (2026-12-28 re-review), a window the sixteenth read narrowed again. 某些 was already on that list — the row carried from e13a4c7 pins it, and this commit only dropped the repeated alternative.

- **The send road split a claim sentence on a bare period**: 「验证码已发送，限流阈值1.已触发」 answered 200 there while the same sentence is a refusal on the check-in road, because the split cut 「限流阈值1」 from 「已触发」 and the compound noun lost its verb. The split takes a period as an edge only when no digit stands on either side, matching every window. The inner state word's lift arm reaches six characters now, as the bracket's head does (「限流（风控黑名单策略正常）」), 不需/不必/不用 are need-not beside 无需 (「未必需解除限流」 is still a negated lift), and the passive in a bracket is pinned by a body whose head cannot swallow it (「（风控黑名单策略状态被解除）」).

- A fourteenth read, on what the re-review of c002909 found (2026-12-27 re-review): two bullets — an answer lost to a period rule applied one window too widely, and the readings the clause and the bracket still did not share.

- **A numbered answer still answers the success word.** 「签到成功1.否」, 「签到成功 1. 否」, 「签到成功。1. 否」 and 「签到成功？1. 否」 stopped denying when the next-clause look took the both-sides digit rule: `1.` has a digit on one side, so it was not a stop. That look now treats a period as an edge unless a digit follows it (a decimal is the only spelling that is not a stop), so the denial lands again — and the row that pinned the wrong reading was moved to the denial table.

- **A negated lift whose qualifier sat further back than the class** — 「限流还没有完全解除」, 「限流未完全恢复正常」, 「限流没有完全恢复」 — still settled a refused day as claimed. The class now carries 完全/大致/基本/真正/彻底/恢复, 「无需解除限流」 is an aside (need-not is not a negation of the lift), and 「限流（通道被关闭）」, 「（已被解除）」, 「（风控名单已清理）」 and a seven-character own noun (「（风控黑名单策略未命中）」) lift just as their clause twins do. 网络/带宽 are another subject in the bracket, and 别人/某些 joined the class list.

- A thirteenth read, on what the re-review of 877447e found (2026-12-27 re-review): five bullets — one family read backwards outside its bracket, one branch brought back, two readers that still asked different questions, and the docs.

- **A negated lift is the condition standing, bracket or not.** 「限流未解除」, 「限流尚未解除」, 「维护未完成」, 「限流未关闭」, 「未解除限流」 all settled a refused day as claimed — 294 spellings of the shape — while the bracketed twin 「限流（未解除）」 had been pinned as a refusal one round earlier. Both lift arms now refuse a lift that a negator governs, and 「限流不正常」 is not 「限流正常」.

- **The bracket takes the same lifts as the clause**: 「限流（通道已关闭）」, 「（基本正常）」, 「（大致可控）」, 「（已大致解除）」, 「限流状态尚可」 read as asides exactly as their unbracketed forms do; a five-character noun prefix (「（风控黑名单未命中）」) is still this noun's own.

- **The plain-negation branch came back**: it measured inert over the suite's literals, which is what the twelfth read said, but it decides 「别想签到成功」, 「勿签到成功」 and a negator standing further than the failure list looks back — and the cheap answer there was a claimed day.

- **One question, both readers**: 「没有今日已签到」 made the check-in answer failed and the card draw 今天已领, because `dayOpenSaid` never asked `negatedDayClaim` (2026-12-27 re-review). The class words 「一些用户」, 「有的用户」, 「任何一位用户」, 「每一位用户」, 「个别」, 「其余」, 「若干」, 「他人账号」 joined the list that says a modifier makes it a class, and the send road's tail veto now reads the tail from the clause it is in onward, so 「验证码已发送，限流已解除，阈值已触发」 answers 429 as the same sentence already does on the check-in road.

- **Docs**: 「a period is an edge only when no digit stands on either side」 now holds in the next-clause look as well, and the CHANGELOG's own read intros name the number of bullets they have.

- A twelfth read, on the evidence lane of the same re-review (2026-12-27 re-review): four bullets — one rule that measured inert over the corpus, and the statements the code did not keep.

- **The plain-negation branch of `successDeniedIn` measured inert** and came out: a body whose word stands behind a negator (「并没有领取成功」, 「not successfully checked in」) is a failure sentence by the list already, so the branch that asked whether it carried no failure word had nothing left to decide. A denial written *after* the word (「稍后再试：签到成功？否」) is the surviving rule, and the merge request's 「Check-in successful - no points were added」 stays a claim because the aside after a dash is not a denial after a stop.

- **The negation walk stops at a bracket, the acted rule's clause walk does not** — AGENTS had them sharing the stops — and a period is an edge only when no digit stands on either side in all three, which the windows now do.

- **Docs corrected**: 67a4a8f did not cut 「这个账号还没有签到」 (its one-character look behind never saw the 个), the eighth-read intro named three causes for five bullets, the leading-bracket strip came from ac016c8 and not the previous round, and the rows that pin behaviour predating this round say so.

- **Pins added** for the shapes the lane measured unpinned: 「限流已解除，配额能触发」, 「签到成功，不 用重复领取」, "not 10.0 今日已签到" and a padded 「今日已签到…。不，还没有」 whose denial sits past the old 48-character window.

- An eleventh read, on what the re-review of 4558439 found (2026-12-27 re-review): six findings that answered the expensive direction, one family of them — a rule written as a list of characters where the clause was the question.

- **A negated lift is the condition still standing.** 「限流（故障未解除）」, 「限流（未解除）」, 「限流（并不正常）」, 「限流（未恢复正常）」 read as asides, because the bracket arm looked only for a lift word at the end of a segment; 「限流（其他系统正常）」 and 「限流（未触发,账号正常）」 did the same, because the noun check lived in the other arm only.

- **A blacklist anchored at the prefix start is no blacklist.** 「限流（该账号未开启）」, 「（外部账号未触发）」, 「（他人未触发）」, 「（数据库未触发）」 passed the test that rejected 「（用户未触发）」 — one character in front of the blocked word hid it (2026-12-27 re-review).

- **会/能 are a modal only where a modal can sit.** They were added to the clause-head list as bare characters, so 「限流已解除，智能拦截已开启」, 「…防护能力已生效」 stopped reviving while 「…拦截规则已开启」 did; now only 会/能/将/要 ending the clause excuse the verb, and 会议/会话/机会 stay another subject.

- **发生/影响 take the condition's own object.** 「限流（未影响他人）」, 「（未影响业务）」, 「（未影响用户）」 were asides because the rule measured the object's *length*, and 「（未影响数据）」, 「（未发生错误）」 stay the denials they are.

- **One period rule everywhere**: 「限流1.未触发」, 「限流已解除，会议已取消.黑名单生效」 and 「限流未触发。才怪」 each answered differently from their full-width twin; the windows now cross a period when a digit stands on either side, and 「才怪」 is an assertion token of its own (「限流正常，才怪」 refuses, 「限流正常，说它触发才怪」 does not).

- **The day's subject**: the thirty-word class list had lost the bare 各/每/全 (「每用户还没有签到」, 「各用户还没有签到」 stated an open day) and wrongly blocked 会员 (「会员账号还没有签到」 is this account); 「签到成功，不是的」, 「不 是」, 「不 行」 deny as the bare forms do; the English open-day arm crosses a decimal (「You have not 1.5 checked in today」 drew 今天已领 beside a check-in that failed); and the next-sentence look — now the whole rest of the body — is what its comment said it does.

- A tenth read, on what the re-review of 67a4a8f found (2026-12-27 re-review): six bullets — three readings that decided by a word list where the clause was the question, two rules that had not been carried to every window, and the evidence lane's count of what no row could see.

- **A later clause about the condition's own machinery puts the refusal back.** The assertion check had been told to skip clauses headed by 阈值, 请求, 用户, 系统, 账号, 名单 or 规则 — but those are what fires, not somebody else: 「限流已解除，阈值已触发」, 「…黑名单生效」, 「…本次请求已触发」, 「…拦截规则已开启」 read as an aside and settled a refused day as claimed. Only a marker of another subject, a possibility or the past (「其他请求可能触发」, 「明天触发」, 「之前触发过」) now excuses the verb.

- **A bracket may name what it denies, and may reassure.** 「限流（限流未触发）」, 「限流（风控未命中）」, 「限流（未 触 发）」, 「限流（未、未触发）」, 「限流（未触发 v1.2）」 and 「限流（未触发,限流正常）」 refused, because the arm required the negator to open the segment and split on spaces; 「系统繁忙（未发生数据丢失）」 went the other way and read as an aside, because 发生 was allowed any object — a reassurance about the data is not a denial of the busyness.

- **An open-day subject may carry a modifier, and this account may be pointed at.** The single-character look behind the subject missed 「每位用户」, 「所有用户」, 「新注册用户」, 「普通用户」 and 「注册账号」 — a class read as this account's day — while 各/每/全 covered only the one character that touched the noun (2026-12-27 re-review).

- **The period between digits is guarded on both sides** (「限流阈值1.已触发」 refused as a numbered clause while the same sentence with 「10.0」 refuses as a threshold), the bare 不 no longer bridges a space or a newline (「签到成功，不 用重复领取」 is advice, not a denial) and 不行/不是 deny as plainly as 否, while the next-sentence look reads the whole rest rather than a 48-character slice, so the answer no longer depends on how far into the body the word sits.

- **The card and the check-in read the success word the same way**: a denial written after the word answers it whoever spoke beside it (「稍后再试：签到成功？否」 drew 今天已领), the 才怪 token only takes a denial back inside its own clause, and the leading-bracket strip ac016c8 had added measured dead across 17 shapes and came out.

- **Evidence**: eight rules reverted one at a time, each red (the clause-head list, the bracket's lift segment, its space handling, its noun prefix, its object rule, the subject modifiers, the numbered clause, the bare 不). The rows the evidence lane found missing — 「从未触发」, 「均未触发」, the 也/根本/目前/暂时/完全/仍/已/早/的/都/并 fillers and the 还没领 card rows — were added too; several of them pin behaviour that already held, which is what makes them regression pins rather than evidence for this round.

- A ninth read, on the evidence lane of the same re-review (2026-12-27 re-review): four bullets — three reader splits and the documentation slips that only a mutation run could see.

- **An advice clause no longer cancels the denial of the success word.** 「稍后再试：签到成功？否」 drew 今天已领 on the card while the check-in answered `failed`: the shared reader skipped any sentence the failure list could read, which is right for 「Check-in successful - no points were added」 (a claim with an aside) and wrong for a denial written after the word. The reader now separates a negator *inside* the sentence from one that *answers* it.

- **才怪 is not a verb.** It sat in the assertion list, so any sentence mentioning the talk (「限流正常，说它触发才怪」) revived a refusal; it now takes a denial back only in the clause that carries it (「限流不触发才怪」 refuses), and the verbs the clause could be about gained 说/讲/认为 (2026-12-27 re-review).

- **The bracket is read as one clause.** 「限流（未命中命中）」 refused because the walk looked past the bracket's own negation, while the denial inside the bracket is what the noun says; the leading-bracket strip ac016c8 had added before that look answered 17 bracket shapes identically and came out.

- **Docs**: the tarball comment's share (it still carried the previous round's figure while the package bullet and CONTRIBUTING moved), the eighth-read intro (it named three causes for five bullets), and a bullet without the bold head its siblings have.

- An eighth read, on what the re-review of ac016c8 found (2026-12-27 re-review): five answers that moved, from three causes — the two narrowings that round added (the anchored open-day subject, the bracket denial) each lost the common spelling of what they were meant to read, the assertion check reached clauses about other things, and the decimal exception had not been carried to every window. The evidence lane's findings for the same commit are closed in the ninth read below.

- **The open-day subject is still that subject when the clause carries it whole.** 「你今天还没有签到」, 「您的账号还没有签到」, 「（您还没有签到）」 and 「今日：还没有签到」 answered `claimed` — the anchoring demanded the subject at a clause start and nothing but 还/尚 between it and the negation — while 「新用户还没有签到」, 「用户协议未领取」, 「您的奖励还未领取」 and 「你还没有领取免费模型」 keep the reading that they predicate another noun.

- **A bracket's denial may be worded in full.** 「限流（暂未触发）」, 「限流（从未触发）」, 「限流（未触发、未命中）」 and 「限流（没有触发，也没有命中）」 refused after the bracket arm required the negator to be the first thing in the bracket; every segment of the bracket is now asked, and one that is a hedge or a reassurance instead (「限流（未触发、请稍候）」) keeps refusing.

- **A verb about another subject, a possibility or the past does not put the condition back.** 「限流已解除，其他请求可能触发」, 「限流已解除，拦截规则已开启」 and 「限流已解除。之前触发过」 read as failed because the assertion scan took every verb in the tail; a noun head (拦截规则) is not the verb either, while 「限流（未触发）但已触发」 and 「限流正常，已触发」 still refuse.

- **A decimal is not a clause stop for the acted rule either.** 「限流阈值 10.0 已触发」 and 「限流阈值 ip 10.0.0.1 已触发」 read as claimed — the clause-edge walk inside the compound rule still split on the period — and the lift now ends on a half-width stop as well (「限流正常.服务良好」).

- **The success word's denial reads its bare forms.** 「签到成功，否」, 「成功：否」, 「签到成功了。不，还没有」 and 「check-in successful? No.」 now answer `failed` and draw 还没领, while 「签到成功，不需要重试」 and 「Already signed today. No further action needed.」 stay claims.

- A seventh read, on what the re-review of b6069bc found (2026-12-27 re-review): the new bracket and lift rules read from the wrong side, the new subject list biting inside a noun, and one claim the previous commit said it had closed and had not.

- **A bracket denies this noun, or it denies nothing.** The rule added last round silenced any negation inside brackets, so 「签到成功，限流（其他系统未开启）」, 「超时（客户端未设置）」 and 「限流（未触发）但已触发」 answered `claimed` for a refused request. The denial now has to open the bracket (it belongs to the noun) and nothing after it may assert the verb again: 「限流（未触发）」 is an aside, 「限流（未触发）但已触发」 and 「限流（未触发，稍后重试）」 are refusals.

- **The lift words end the clause, not the message, and a later clause can take them back.** 「限流正常，服务良好」 and 「限流正常，已解除」 read as failed because 正常 had to be the last thing in the string; 「限流正常，已触发」 read as an aside because nothing looked past the lift. Both halves are now checked: the lift closes its clause, and a verb asserted anywhere later in the sentence (「限流状态正常但已触发」, 「限流但没有触发」, 「限流不触发才怪」) silences the lift, while 可控 and 不相干 came back as the asides they were.

- **The open-day subjects are subjects.** 你/您/账号/用户 as the clause's own subject, at a clause edge and with the verb ending it: 「新用户还没有签到」, 「用户协议未领取」, 「您的奖励还未领取」 and 「你还没有领取免费模型」 predicate another noun, and the previous round's list read them as this account's open day — a landed day reported open on both readers, asked again every half hour.

- **The card reads the success word's denial like the check-in does.** 「签到成功？否」 beside `isSigned:true` still drew 今天已领: the previous commit's message said otherwise, and its test only asked 「Signed in today? Not yet.」. One reader (`successDeniedIn`) now answers both roads, and a body that claims in one node and denies in another is settled on the 400-beside-a-wait road as it is on the 200 one.

- **A period divides a clause unless a number follows it.** The ASCII full stop became an edge in the before-window and the negation walk this round (「未开启.限流阈值已触发」 refuses, as 「未开启。…」 already did), which took 「已处理 3.5 个限流」 with it; a digit on the far side is a decimal.

- **The note exempts the refusal it introduces, not the rest of the sentence.** The conjunction split was replaced by walking every refusal in the part: 「旧的 code 无效 号码已被冻结」 answered 200 with a countdown over a frozen number, and 且 was only ever the spelling of it.

- **Measured and kept:** `statedClaim`'s `CLAIM_RULE` guard cannot be separated from its unguarded form through the roads (the day's own negation walk answers first), and the `^没有…` arm was subsumed by the contiguous-negator arm beside it, so it came out.

- A sixth read, on what the re-review of c17f69e found (2026-12-27 re-review): the open-day list without the vendor's own subject, the note exemption crossing a conjunction, the bracket and clause rules read from the wrong side, and one question answered differently in two nodes.

- **The day stated open knows its subject.** 「你还没有签到」, 「您还没有签到」, 「账号还没有签到」 and 「该账号未签到」 answered `claimed` — a 200 whose message the open-day list could not read fell through to the 2xx road — while the card's row said 还没领 off the vendor's own boolean. The subject list now carries the person and the account beside 今天/今日/本次 (2026-12-27 re-review: the most expensive direction, and the split was the reader).

- **A bracket that wraps the noun's denial is not a clause boundary, and a negation reads the particles that join it to its verb.** 「限流（未触发）」 refused while its compound twin 「限流阈值（未触发）」 was an aside; 「限流不会被触发」 refused while 「限流阈值不会被触发」 was an aside. Both now read the denial, while 「限流（已触发）」, 「限流（已被清理的旧记录）」 and 「系统繁忙（未影响其他用户）」 keep refusing, because a bracket that names another thing or another clause is not this noun's lifting.

- **The lift is a clause of its own.** Adding 正常/良好/无误 to the after-window silenced 「限流状态正常但已触发」 and 「系统维护正常进行」 — the words describe another predicate, and the clause then says the condition fired. The normal reading must now be the end of the clause, and the negated idioms dropped 相 so 「限流不相干但已触发」 refuses; 「并非未触发」 reads as the double negation it is.

- **A note exempts its own fragment, not the rest of the clause.** 「旧的 code 无效且号码已被冻结」 answered 200 with a countdown over a frozen number because the marker words short-circuited every refusal after them; the veto now splits the part on 且/并 again (the split the previous commit had measured identical, on rows that did not include this shape).

- **The rule stated in the negative is a cap, not a denial, and the body's claim outranks a denial in another node.** 「不能重复领取」 answered failed and 「{message:"今天还没有签到", data:{message:"今日已领"}}」 answered failed with 今日已领 as its message — the first because a negated cap was read as a day denial, the second because each sentence was asked on its own. A negated *day* claim is still the denial (「You have not already claimed today」), 「你还没有签到」 and 「今日已签到？否」 are the day stated open, and the 否 after a full stop now reads as the word it is (`\b` ends a word, not a Chinese character).

- **The negation walk stops at the ideographic comma and at an opening bracket**, as the state windows do: 「尚未、今日已领」 read open while 「尚未,今日已领」 read claimed.

- A fifth read of the same answers, on what the re-review of cd732ed found (2026-12-27 re-review): a negator rule that had been widened past the verb it belongs to, a bracket that opens a new parenthetical read as the noun's own wrapping, the day's cap still outranking the day's own open clause, and the two readers split again by which scan each one ran.

- **A negator silences only the verb it governs.** Reading *any* negator earlier in the clause — the fix for 「不会被触发」 — also let 「限流阈值不低但已触发」, 「风控名单未更新但已命中」 and 「限流阈值未经核实已触发」 through as asides, because 不 and 未 belong to 低, 更新 and 核实 rather than to the verb that fired. The look-back is now contiguous: a negator plus the light particles that may stand between it and the verb (2026-12-27 re-review: six refusals read as landed days).

- **A bracket that opens a new parenthetical is an edge; a pair that wraps the noun is not.** 「限流（已解除）」 is the condition gone, while 「系统繁忙（未影响其他用户）」 is a refusal with a reassurance beside it — the previous entry's reasoning, applied to both, cancelled the second. The windows stop at an opening bracket again, and one new branch reads a bracket holding nothing but the lifting itself. The same cut fixed 「无权限（超时）」: the negator reaches its object through 《》 when a verb stands between them, and 「未开启《限流》」 stays an aside while 「无权限（超时）」 refuses, which the colon twin 「无权限:超时」 already said.

- **The day's own open clause outranks a bare cap, on the hook as on the row.** 「今日未签到，每日仅可领取一次」 settled the day for 24 hours while the card said 还没领: the cap branch matched first and the denial list was never asked. The order is now the claim stated, the claim stated by code, the day stated open, then the cap — and 「You have not already claimed today」 beside the word code keeps its refusal, because a claim the sentence negates is the denial said with the claim's own subject.

- **Both readers run one scan.** The hook took the bare first match of the whole list while the row scanned for the first *unnegated* one, so 「不能重复领取，今日已领」 — a negated cap ahead of a stated day — answered open to the hook and claimed to the card (2026-12-27 re-review: the expensive direction again, back through the reader that had kept its own walk).

- **A next-sentence answer is the day stated open, for the card too.** 「Signed in today? Not yet.」 beside `isSigned:true` drew 今天已领: the claim's own clause is clean, `negatedAt`'s next branch is what says so, and the row fell back on the boolean the hook had just overridden.

- **The shelf-life note exempts only what it states, and 失效 is a refusal unless it names an old code.** 「验证码已发送，10分钟内有效且号码已被冻结」 answered 200 with a countdown over a frozen number because the note sat to the left of the refusal in the same clause; 「号码已失效」 self-exempted because 失效 was in both lists. A timed note now covers its own span, 旧的/原来的/上一次 mark the whole clause as another code's business, and 已拦截 joined 被拦截 so the passive without 被 is not invisible.

- A fourth read of the same answers, on what the re-review of the round before it left open (2026-12-26 re-review): the edges that divide a clause, which had swallowed the predicate they wrapped; one negation walk shared by the card and the hook instead of a walk only the hook had; the day's claim split into the day stated and the account capped; the inability words a condition was already assuming; the shelf-life note that exempted its whole clause; and four rules no test could tell apart, removed rather than argued about.

- **A bracket wraps a noun; it does not end a clause.** The edges the round before agreed on included the wrapping pairs, which cut the predicate off the thing it was said of: 「限流阈值（已触发）」, 「限流阈值：已触发」 and 「风控名单（已命中）」 answered as no refusal at all while their square-bracket twins refused — one sentence judged by which glyph someone typed. Brackets and quotes are out of every window's edge class now; a colon standing right behind the noun is a label, so it is crossed there and nowhere else. Measured, not assumed: 「未开启《限流》」 and 「签到成功，「限流」已解除」 are asides, 「限流阈值（已触发）」 refuses, and 「系统繁忙.维护已完成」 refuses because an ASCII stop divides clauses the way a full-width one does.

- **One negation walk, and the day's claim split into what it says.** `negatedAt` lived inside the check-in hook only, so the card drew 今天已领 for 「I haven't checked in today」, 「You have not already claimed today」 and 「尚未,今日已领」 — the last because the walk's window knew the full-width comma and not the half-width one. The walk moved to `lib/internal.mjs`, its edges joined the windows', and both readers ask it. Separating the lists was the other half: `CLAIM_DAY` says this day landed, `CLAIM_RULE` says the account is capped, and a cap written as a rule settles an attempt while saying nothing about today — 「今日未签到，每日仅可领取一次」 beside the vendor's own `isSigned:false` read claimed on both readers once the two lists were merged. The two tests now say which agreement is required and which difference is meant.

- **A condition word learned the inability words it was already assuming.** 无法签到, 被拦截, 被阻断 and 失效 lived only in the *predicate* list, so a body that said nothing but 「今日无法签到」 or 「限流规则已清理，本次请求被拦截」 carried no refusal for any of the three readers, and the bare-disclaimer branch cancelled the condition in front of it: 「维护结束，今日无法签到」 settled a day the vendor had refused.

- **A shelf-life note exempts the note, not the sentence.** The send road dropped any clause that mentioned an expiry, so 「验证码已发送，今日次数已达上限（过期不补）」 told the page a code had gone out and started a countdown while the same sentence written with a full-width comma answered 429. The exemption compares positions now — a refusal spoken before the note stands — and the note learned 过时, 到期 and the negative spelling 「5分钟内无效」, while 「通道已失效」 became a live refusal instead of a dead entry in a scope list.

- **The rates stopped being read as digits alone.** 「错误率 100% 的样本已剔除」 and 「失败率百分之百可控」 named a measure and were refused, because the exemption asked only whether a high word appeared; a predicate now yields when what follows it makes a modifier (的, 可控, 以内, 不超过), in both tiers.

- **Four behaviours no test could tell were taken out, not kept.** The wrapping-pair skip in the acted window, the fall-through for a claim negated inside its own clause, the contraction arm of an anchored denial branch, and the decimal-point mask each measured identical to the simpler spelling — one reverted at a time, the whole suite green every time — so each went back out, and the surviving rules were given rows that do turn red.

- The third read of the same answers, on what the re-reviews of this release left open (2026-12-23 review): the send's two roads — a 200 whose body refused, and an HTTP rejection carrying one — now ask **one** reader whether the vendor said the code went out (`claimsSent`, `refusedSaid` and `sendReason` in `index.mjs`), so `发送成功` in the envelope over a `detail.message` of 「手机号格式不正确」 answers that sentence at any status where it used to answer 发送失败, a landing claim (`The verification code was sent. Do not share it.`) under a 500 no longer hands the person advice for a code that never left, and a qualified claim (`验证码已发送，10分钟内有效，过期无效`) is still read as the send it states. The QR status reader always answers a `message` string (empty where the state has nothing of its own to say; waiting passes on a vendor sentence, and the HTTP 404/410 expiry road answers the same shape) so the page and the host read the same field the same way, and the credential pre-filter that decides it is one named function shared with the pass it feeds. `scripts/native-packages.mjs` reads the build manifest on `--stage` and `--check` and not only on `--publish`: a `native/bin` whose bytes are no longer the ones `builds.json` recorded was staged and reported ready by that gate while `build-native --check --strict` and `release-digest` both refused the same directory (measured on a copy with an appended chunk — `--stage` exit 0 then, exit 1 and named now). `scripts/catalog.mjs` refuses a record whose id or name carries a credential shape **with no token to compare against**: every leak gate it had read the answer against the token it sends, so on the anonymous read — a fresh clone, a lapsed credential, which is what the weekly slot runs as — a planted `sk-…` display name or an old sign-in's JWT id was written into the fallback the package ships, while `catalogOf` given a key dropped the id-carrying record and fell the name-carrying one back to its id (measured on a copy: exit 0, "wrote 3 models", both strings present). The generator now keeps the same records as `catalogOf` with a key (an id-carrying credential dropped, a name-carrying one kept under its id), and the key-independent gate uses a stateless scan so one match cannot leave the next credential unread. The sign-in page keeps a `done` that hands over no token on the side it belongs to; the refusal branch has waited for the QR tab since 2026-11-27 and this one settled the host from any tab, so a QR poll answering a token-less `done` ended the SMS sign-in the person was completing.

- The CI suite steps name every file instead of discovering them. `node --test` with nothing discovered prints `tests 0` and **exits 0**, and a quoted glob that matches nothing does the same, so one suite file renamed was a green run that had tested five of six: `package.json`'s `test` script and both checkout jobs list the six files, and `test/style.test.mjs` holds those lists against the directory and against the list the tarball gate copies in. Every job that unpacks `native-bin` into `native/bin` now restores the exec modes before a gate reads them — upload-artifact and download-artifact carry bytes, not modes, and the tag's `release-digest` job went red on exactly that (`codar-proxy-darwin-arm64 not executable`, reproduced from a copy with the files at mode 644), with a new guard reading the workflow step by step so a future job cannot forget it. Two of the suite's own waits were measuring the machine rather than the code: the fallback stream's bound test paused 1.2 s against a 400 ms head bound and so ended on the head deadline once in a full run before the head had reached the transport (now 6 s against a 1 s bound, still red when the switch is undone), and the shipped proxy's start paid a cold 6 MB binary's page-in inside the plugin's own five seconds (5205 ms in a full `bun test` on this volume); it reads the file before starting it and retries once through `closeProxy`, which a handshake that is genuinely broken still fails.

- A second read of the same day's work, on what the first pass left open (2026-12-22 re-review): every reader that turns a vendor answer into a token, a scene, a list, a day's state, a claim or a balance refuses the account restriction and the client gate wherever their sentence or word-code sits — the restriction first, the order the balances, the check-in and the send keep — so a 200 body whose `detail.message` said 「API access is restricted」 and whose envelope said 「签到成功」 is no wallet, no token, no scene, no list and no claim, and a word-code gate beside a success word shows the policy sentence where it used to report 「登录成功」 or 「查询成功」; the sign-in, renewal, QR scene and status, free-model campaign and claim, catalog, running-activities and status-row readers ask the one walk, a renewal's 403 answers the policy sentence where the hook scrubbed the envelope's success word (and a policy refusal inside an early-renewal body is the policy's, not the early hand-back), a QR answer refused as a policy says its sentence instead of 二维码数据不完整 even when `request()` throws it on an HTTP status, and `usage` reads the restriction out of a 403 body instead of marking the account expired. The send road's HTTP-error rejection reads the two policy refusals off the error and its body rather than the envelope's success word, and its whole-answer sentence fallback when `data` is an empty wrapper (`{"data":{},"error":{"code":"rate_limited"}}` answered the plugin's own 「发送失败，请稍后重试」) skips a sentence whose head clause claims the send landed (`{"code":200,"message":"验证码发送成功","data":{"code":500}}` no longer answers 验证码发送成功 as the reason nothing went out; a landing claim with retry or expiry advice, `验证码已发送，如未收到请稍后重试` / `验证码已发送，10分钟内有效，过期无效`, stays a claim) while a refusal that merely carries the success word keeps its own reason (`验证码发送不成功`, `验证码已发送次数过多` and `The verification code was not sent` keep their advice). The catalog cache fences its refusal delete and its list write by the reset generation and by the account's newest read — a sequence, not a wall-clock stamp — so a read that began before another can neither clear the newer list nor refill after a newer refusal; the key is only counted for reads that reach the vendor, so a cached render cannot strand a refresh in flight. Only the host's *empty* `options`/`variants` maps are skipped in a model diff, a person's own settings survive the refresh, a model with no base row loses the host's stamps too, and dropping the plugin's own address keeps the rest of `api` (a person's `npm`). The gateway address is compared as a URL — scheme, trailing dot, case, `/v1` or not — where two literal strings let `http://api.claw.speedai.com` read as a person's proxy. The keyless scrub folds a whole encoded run including its `=` padding and takes the shaped span off the folded text, so a base64 copy of a JWT beside the plain one no longer leaves a tail of the signature on the card. The fallback follows a hop from a trailing-dot spelling of the vendor's host the way the proxy does, and a Windows `%TEMP%` with a trailing dot or space, a `\\?\` prefix or a `\\?\UNC\` prefix (`\\?\UNC\server\share` is the UNC path it names) is the shared directory it names. `build-native --check --strict` refuses a present build with no manifest beside it, a manifest written for another source, and a leftover `codar-proxy-*` file that is none of the five targets. The sign-in page reads a code's name with one bound at `/qr` as well as `/status`, ends on the listener's own refusal of the request (a 413, or a name past its bound, which the listener marks `invalid`) instead of polling it forever, and keeps the form on a wrong code or a vendor failure that the listener also answers 400 for. It also keeps a parked answer's veil off a code that has just loaded. `release-digest.mjs` inspects each file the way `--check --strict` does — executable bit, header, architecture, embedded fingerprint and age against the source — before printing a digest, and `--check --strict` on a directory that is not there prints the five missing rows instead of an ENOENT stack. CI's conclusion job reads any ref that is neither a branch nor a pull request as a tag, so an unknown ref cannot take the looser rule, and `README.md` says plainly that the SMS code is what the captcha script can reach.
- Reader agreement again, on the shapes that still answered one body two ways: the client gate and the account restriction are now read in every sentence field of a wrapper node (`detail.message`, `error.message`, `msg`) rather than only the envelope's own `message`, so a refusal sitting beside 「签到成功」 no longer fabricates a claim or a sent code; the agent balance refuses a body whose business code is a word the way the general one already did; the send road answers the gate's and the restriction's own sentence rather than the vendor's success word; and the check-in's claim is answered by one function, so the credit and the 「点数变动未读到」 note ride on every road that settles the day, the HTTP-error ones included.
- Two readers of one limit: the fetch fallback took the caller's byte ceiling on its own, so a caller naming 100 MiB read 100 MiB there and was cut at 64 MiB through the proxy, and both transports now ask one `answerCap`. A redirect is judged the way the proxy judges one (a trailing dot is the same host, an authority that writes `@` names a user even when the parsed fields read empty, and a hop from a dotted spelling is still on the vendor's origin). A Windows `%TEMP%` spelled through a `.` or a `..`, or in another case, is read as the shared directory it is, so the proxy's token neither moved to a per-user tree it did not need nor stayed in a world-readable one.
- The echo scan's matcher reads a card-sized prefix: a 4 MB field of newlines cost 1.7 s there while the general reader cost 1 ms on the same text, and one activity answer carries a list of them (measured 3.6 s inside the usage hook). The scrubber asks a keyless span of the string it is about to cut rather than of the whole field.
- Both build gates refuse a binary their own manifest does not name: deleting one `builds.json` entry beside a modified file used to leave `build-native --check --strict` at exit 0 and `release-digest.mjs` printing the tampered digest, while `--buildinfo` refused the same directory. CI's conclusion job also stopped forgiving a skipped `release-digest` on a tag, where that job is exactly what a release is compared against.
- The models hook reads what the person edited rather than what magpie stamped: the host's own `providerID` and its *empty* `options`/`variants` are no longer merged over the vendor's live record, an address the plugin wrote follows the provider when the person re-points it, the split-echo rename copies a row instead of writing into the host's (and so survives a frozen table), and the catalog cache drops a held list when the vendor answers a refusal inside a 200 body rather than serving it for the rest of the window.
- A check-in whose caller gives up mid-await is answered as its own cancellation rather than by the write another caller already had open. The join road asked only whether the shared entry was still alive, so a caller whose cancel arrived while the account was being read was handed that write's 「签到成功」; the suite's own cancel test waited 60 ms rather than for the write to start, which is why the same assertion was green under node and red inside the packed run (2026-12-22 review).

- A re-read of the 0.3.5 candidate on 2026-12-24 closed the gaps it found: the build-manifest test stages its own copied tree before `--check`, so it no longer fails on a built checkout without `native/packages` (the macOS CI job runs the suite before staging); `catalogCredentialShaped` asks `jwtShape` with a stateless search, so alternating credentials are each refused; the generator keeps a record whose credential-shaped name falls back to its id, matching `catalogOf` with a key; the send reader refuses a head claim whose tail reports the send itself failed (send-specific, and a conditional clause beside a claim such as `如发送失败请稍后重试` / `If the send failed` stays advice, while a standalone conditional refusal such as `若手机号欠费，验证码发送失败` still refuses); keyless `catalogOf` (the generator path) applies the key-independent shape gate too; the QR status HTTP 404/410 road answers the same `message` field as the reader; the suite's skip count on a tree with no `native/bin` is stated as nine; and the development commands name the six suite files instead of relying on discovery.

- A second read of the same candidate the next day found three more questions with two answers. A send body that denies the send in its **only** clause (`验证码未发送`, `没有发送短信`, `The code was not sent`, `SMS was never sent`, `手机号不存在`, `Invalid phone number`) carries that endpoint's success number 0 and answered the page 验证码已发送 with a 60-second lockout: the send's rule only ever looked *behind* a claim, and the refusal list had no negated send verb — nor any English spelling of the 无效 it has carried in Chinese since it was written, so one body answered two ways by language. A check-in body that states the day as open (`今天还没有签到`, `尚未领取`, `You have not checked in today`) beside `code:200` or `success:true` settled the day, because the denial gate knew only the *negated* already-claimed wording: magpie stopped asking and the claim was lost. And `catalogOf` without a token served the names the keyed reader cuts — a JWT-, `sk-`- or invisible-separator-shaped `display_name` went into the fallback list the plugin ships while the live path named the same record by its id — because the keyless gate pre-filtered with `credentialish`, which cannot see a separator `\s` matches, and re-listed four shapes by hand instead of asking the shape pass itself. Each is pinned by a test that goes red when the fix is reverted; the generator's output for the vendor's live catalog is unchanged (23 models, `catalog.mjs --check` still clean).

- The re-review of that round caught the new words over-reaching, which is the same defect in the other direction: `不存在` and `invalid` on their own turned an aside into a refusal — 「今日已签到，不存在重复领取」 answered 签到失败, and "Code sent (invalid numbers are skipped)" and 「验证码已发送（本通道不存在延迟）」 answered 429 — while the day-open list had no subject, so 「今天已签到，昨天还没签到」 and "Checked in successfully. The bonus is not claimed yet." denied a day that had landed and magpie retried a claim that had gone through, every 30 minutes. Both lists now name their object (the send, the phone number, today or this window's opening), the day's own claim outranks a denial sitting elsewhere in the sentence, and a window that has not opened (「活动尚未开始」, "The check-in is not open yet") states the day open instead of settling it. The card's check-in row now asks the same two lists rather than the four boolean spellings alone, so `{isSigned:true, message:"今天还没有签到"}` no longer draws 「今天已领」 over the check-in's `failed`, `{isSigned:false, message:"今天已签到"}` no longer offers a claim the vendor stated as gone, and a sentence about another day (「昨天已签到」, 「活动奖励已领取」) moves neither way.
- The credential left the two remaining module-level maps — the shared renewal and the in-flight check-in — which are keyed by its digest like the rest.
- The sign-in page waits its own turn instead of asking over an open poll (a refresh answered the new code with 「上一次请求尚未完成」), keeps a parked failure's veil from dimming a code that still works, bounds a scene by what a poll may carry at `/qr` as well as `/status`, and ends on a 413 or the listener's refusal of the request itself (a name past its bound, marked `invalid`) rather than retrying it forever.
- `scripts/catalog.mjs`'s header told the reader that an unsendable token falls back to the anonymous read; the code has refused one with exit 2 since 2026-12-15, and a test pins that. The package's recorded sizes are the numbers `npm pack` gives on this tree (378 kB packed, 1,147,580 B unpacked, 740 kB packed with the suite put back; the tree has moved since, and the bullet at the top of this file carries the current measurement — this one is kept as the reading of its own date).

- The provider list's echo scan is memoized by a digest of the key and the fields (eight entries, oldest out first; the digest is one-way but lives as long as the host process): repeated renders of the same 23-model table measured about 1.8 ms each instead of 11 ms on this machine (2026-12-21 review).
- The fallback transport's bound follows the answer's form: a streamed answer's silence after its head is measured by the stream's own bound, the same switch the proxy path makes, so a chat answer that pauses between chunks is not cut as "no answer in time" where the proxy answered; a refusal head keeps the caller's short bound, and a refusal body read with text() is capped by the caller's own ceiling and fails with the shared `answer_too_large` shape.
- The renewal's early-refusal memory is keyed by a digest of the token and prunes its own stale entries, and the catalog cache and its in-flight reads are keyed by a digest too, so the credential does not sit in a module-level map; the in-flight entry is deleted by identity, so a reset cannot make one finisher drop a newer caller's read.
- Reader agreement: `refusalOf`'s message keeps a non-finite code's string spelling (`"1e999"`, not "Infinity", at any depth under error/detail), the QR status reads one refusal walk instead of scanning twice, a restriction and a client gate speak before a 401/403 in the check-in's deep and error roads as `refusalOf` already ranked them, and `successDenied` reads the shared success word instead of a copy without the rate lookahead.
- CI's tarball gate runs with `--require-builds`, so an empty `native/bin` fails instead of skipping, and the docs and comments it drifted from match the code (the registry environment variable, the native-packages gate's stage step, the echo memo's lifetime).
- Every CI job carries a budget above the sum of its steps', and every step that runs a process carries one of its own (the suite steps 8–12 minutes), so a hung run fails with a log instead of dying as a cancellation; CI also sets `CODAR_OFFLINE=1` for the suite and fetches tags in every job that runs it, and `test/style.test.mjs` holds all three. A `bun (macos-latest)` job can still be cancelled with zero steps and no log — GitHub gives up on an unacquired hosted macOS arm64 runner about 15 minutes after the job is queued, measured with both a 15- and a 45-minute budget — and `gh run rerun --failed` is the answer.
- `lib/internal.mjs` builds the key's derived views once per turn again. The memo added on 2026-12-13 was dead code from the day it landed — the `return` that built the views sat above the assignment that stored them — and no test read a number, so it survived four days. A 500-record scan is 148 ms instead of 250, and a 2000-record one 462 ms instead of 904.
- `scripts/release-digest.mjs` reads the directory's own `builds.json` instead of printing this tree's source line over another tree's binaries; a manifest naming a different source, a file changed after it was written, and a directory with no manifest are each exit 2.
- The sign-in page bounds a request body at 15 s: a client that sent its headers and stopped held the handler open until the runtime's own five-minute timeout. Such a request now gets 408 with a sentence, and a later request still answers.
- The Go proxy's head bound is twenty seconds longer than the plugin's own two minutes, so a silent vendor reaches the card as one sentence rather than whichever of two timeouts fired first; a test holds the order.
- `scripts/catalog.mjs` no longer stops on an expired token: the endpoint is public, so a dead credential is worse than none, and refusing it made the drift gate fail on a machine whose Codar sign-in had lapsed.
- An early renewal is no longer a failure: on `400 "Token is not close to expiration"` the hook hands the same token back instead of showing a broken sign-in.
- Refusals share one order: a restriction (`account_restricted`, any case) outranks an inner expiry (no more 「登录已过期」 over a restricted account), `error.code`/`detail.code` refusals read like `code`, `already_claimed` is not settled over an expired sign-in, and the loader refuses a past-exp token.
- The vendor's client gate ("restricted to Codar") is answered in the card's words on 403 and 429 (issues #9, #10); an ordinary 429 passes through.
- Proxy and transport failures name themselves: the Go start reason travels, a stale ready says another start held the port, the deadline is «请求超时», a plain-text 502 beats «HTTP 502», an unreadable refusal keeps the vendor's status, and a package missing its binary names the path.
- A finished sign-in screen cannot be overwritten: a rejected QR long-poll used to flip 登录成功 to 登录失败 after the token was saved.
- QR failures recover: a failed redraw on the SMS tab leaves the refresh button usable, a failed image load says so and clears when the code loads, and a vendor failure replaces a held 「请使用微信扫码」.
- The QR box fits a 320 px phone: under 360 px the padding shrinks and the box follows the image's aspect.
- The sign-in tabs keep separate state: a background QR poll cannot overwrite the sentence under a typed code, and a QR failure waits for the QR tab instead of ending the sign-in.
- Check-ins serialize per account (`POST /v1/daily-sign` is not idempotent): two callers both posted and both showed the balance delta. A shared run stops only when its last waiter leaves, the shared claim no longer inherits the first cancel, and a cancelled check-in whose POST was sent says the result is unknown.
- Balance numbers: a float is read as a whole number, and `remaining_quota: -1` (the vendor's "no number") shows as unpriced instead of 「还剩 -1」.
- SMS sends: an accepted answer with no inner code starts the countdown, a send refused inside a 200 is a failed send, and a closed or failed captcha box leaves 「发送验证码」 usable with the cooldown unspent.
- Card sentences: 「签到成功」 cannot show over a failed outcome, both rows say 「今天已领」, a failed point read says «点数变动未读到» instead of "+0", and an unparseable check-in fails into 「签到失败」.
- `{"stream": false}` is answered as JSON again (`chatFetch` passed `stream: true` regardless, so the host's `text()` threw); `chatFetch.transportOf(response)` names the transport per request, not the last chat to finish.
- The temp sweep runs after the spawn, not inside the ready deadline, so a busy temp root no longer forces every request onto silent plain fetch.
- The fallback's bounds cover the body: the idle deadline re-arms per chunk, a cancel ends a stalled body, and abort listeners are released.
- Readers agree once more (2026-12-19 review): the expiry words are one shared `expiredWord`, `freeModelOf` and the usage status row read every code in the chain (a stated 0 refuses like the balance readers treat it), a wrapped `already_claimed` on 200/400/409/500 settles the day instead of answering «HTTP 400» — and only when the body names no failure and no denial, on both the 200 and the error road — the SMS `sentOk` uses `refusalWithin` and is the send endpoint's only reader (its own success word 0 now works at any depth), `expiresAt` keeps a value a date can hold, and an opaque credential's catalog takes no cache slot it could never be read from. The two spellings of the day's statement — the wording and the `already_claimed` word code — now read alike on every status: the word-code road has the same envelope-code gate, the same wrapped-refusal veto and the same denial veto (`Check-in successful? No, not yet` beside an already-claimed code is no settled day), so the same body can no longer answer `done` over HTTP 200 and `failed` over 400/409/500, and a flat `success:false` beside the day's statement loses to it in both roads. The failure wording is one shared `failureSaid` reader in `lib/internal.mjs` (with `NO_ERRORS`), read by the daily check-in and by the SMS send: `sentOk` now refuses an answer that numbers itself 0 while stating its own refusal (「发送过于频繁，请稍后再试」), refuses every word code including the check-in's exempt `already_claimed`, and answers the page's own 429 for a refusal the vendor spoke with an HTTP status as well as for one in the body (2026-12-19 review). The proxy serialises its ready-file snapshot and write (two concurrent publishes raced for one `.part`; the critical section is a named function, `TestPublishReadySerialisesSnapshotAndWrite` holds the write interleaving and `TestPublishReadySnapshotsInsideTheCriticalSection` holds the snapshot inside it — moving the snapshot above the lock turns both red), a successful start re-arms the retry pause, the sign-in page answers 413 to an oversized body instead of resetting the request, a tab announcement can hold a failure for the page that is on SMS but never fabricate one: a script's `/tab` cannot end a sign-in the page is doing by SMS, a failure that lands after the switch to SMS is held for the QR tab, and a reloaded page's own poll is read by the side it names rather than the side before it, a captcha widget that answers after the page's own bound is dismissed instead of appended under the retry line, and `showQr`/`veil` clear the click-to-redraw handler. The tarball gate strips the caller's `npm_config_*` flags from every child, and the test guards now cover every YAML step spelling, the checkout step's own `fetch-depth`, block-style steps, child budgets spelled as constants or expressions over them, anchors over all markdown with titled links and fenced blocks read right, plus the MAX_HOPS agreement between the fallback and the proxy.
- Test suite: spawning tests carry a budget above the child's (`test/style.test.mjs` enforces it), the packed artifact runs all six test files, and stand-in proxies stop on stdin close like the real proxy.
- CI tests what ships: Bun pinned to 1.4.5 (what magpie downloads), a `cancelled` run with green jobs now fails via a `conclusion` job, Node 20 passes (page tests skip without `WebSocket`; `launch()` kills its Chrome), and a weekly workflow runs the catalog check off push CI.
- Release gates: `catalog.mjs --check` runs on a fresh clone (its endpoint is public) and is step one of a release, with a test failing any unwired script; the check no longer hangs on the proxy's stderr pipe; and a half-finished publish resumes with `--publish`.
- Packaging compares bytes: `build-native --check` refuses stale or unusable builds, staging replaces each platform package whole, `native-packages --check` requires the LICENSE and every `files` spelling, and Windows runs `check-packed-install.mjs` and `check-proxy-start.mjs`.
- The day's word is the day's word in its rewritten spellings too (2026-12-20 review): "Already_Claimed" and "already claimed" are read the same way by the check-in, the card, refusalWithin and errorCodeOf; a refusal sitting beside the day's word is the refusal (the card draws no day over it), and refusalOf names the restriction when the body carries one beside another word.
- The deep spellings read like the shallow ones (2026-12-20 review): a restriction beside a day's word is named at every depth (the family's own order — the wrapper's error and detail speak before its code), a refusal one level down is not buried under a business word two levels down, a refusal beside the day's word is the refusal whatever slot it sits in, and the card's daily row reads the day's word one wrapper deeper, so the card and the check-in settle the day the same way.
- A dead sign-in is named dead wherever the gateway put the 401 (2026-12-20 review): a day-statement word riding along in the wrapper no longer outranks the 401 beside it, so the balance, refresh and QR readers keep the status the host marks the account signed out by.
- A refusal one wrapper deeper is named like the one above it (2026-12-20 review): the refusal walk finds a refusal deeper than the readers that name it could see, and the readers that name it read only the node they were handed, so the same body was a refusal to one reader and an empty answer to another — a card with no reason, a dead sign-in that was not marked expired, and a word refusal (`account_restricted`, `already_claimed`) that nobody read at all. The sentence a refusal carried one wrapper down is the vendor's sentence too, at every HTTP status.
- The readers read one sentence at every node (2026-12-20 review): a refusal or a denial wrapped one level deeper (`error:{detail:{message}}`) and a denial in a second field of a node are refusals to the daily check-in and the SMS send alike, the day's statement is read at every wrapper node (its word code already was), and the road that settles a day from a deeper node respects the chain's vetoes. A body that states `code: 200` answers alike over the statuses — claimed at 200, 400, 409 and 500 — and a code-less body is still not trusted under an HTTP error. Every reader now refuses a 0 under `error` or `detail`, the catalog and the free model included: `refusalWithin` dropped every 0 because the envelope's own 0 is the send's success word, and a 0 under `error.code` is not the envelope. The rule is the family's, so it is the family's cost: a success answer carrying `error:{code:0}` would be refused everywhere — nothing of that shape has been seen (the vendor's public catalog answer carries no `error` object at all, measured 2026-12-20).
- One reader reads the vendor's sentence (2026-12-19 review): the failure wording is now read at every node of the wrapper chain and in every field that can hold one — `message`, `msg`, `error`, `detail`, the `data` inside them and the words inside all of it — so a refusal under `error` or `detail` — or two `data` levels down — is a refusal to the daily check-in and to the SMS send alike (the two spellings of the day's statement answered differently on the same body), and a numeric refusal under `error.code`/`detail.code` is a refusal to every reader: the check-in, the SMS send, the catalog and the free-model read. The send needs a positive signal before it paints 验证码已发送 and starts its countdown: an answer with no code at all (`{}`, or a refusal the vendor numbered in no code) was read as a sent code; retry advice now rides with a sent code (「验证码已发送，如未收到请稍后重试」) while the refusal tier (失败, 频繁, 限流, ...) still refuses. The day's statement settles the day only when its own sentence comes first, so a code-less success sentence no longer settles the day as `done` over an HTTP error. The gates read the workflows' job names as GitHub spells them, hold the catalog drift gate to a weekly cron, and CONTRIBUTING says which preflight serves a local registry.

- A stated 0 is a refusal to every endpoint but the SMS send (2026-12-20 review): the shared refusal walk dropped a wrapper's own 0 everywhere, so a login or refresh answer with an inner `code: 0` and a stale token finished the sign-in while the same 0 on the envelope was already refused. Only `sentOk` asks for the 0 reading now (`zeroOk`), `refusalOf` names the stated 0 instead of answering an empty code, and a 0 or `1e999` under `error`/`detail` is a refusal at every depth the reader walks.
- The readers walk as deep as each other (2026-12-20 review): the refusal walk reads `error`/`detail` five levels down (it stopped at three while `deepCodes` read five), the sentence walk reaches the same fourth level, the nested `catalog` object takes the shared walk, and the word order puts a wrapper's detail/error before its own business word. The QR status 404 is read in `error.detail.code` and `error.error.code` too, `refusalOf` names Infinity for `1e999` instead of an empty code, and `deepCodes` states each code once.
- The Go proxy keeps the sidecar's framing and bounds: a bodyless POST is sent with `Content-Length: 0` (not chunked), an oversized request body answers 413 instead of 502, `localhost` must resolve to loopback, a relative `CODAR_PROXY_BIN` is resolved against this process's cwd, and a late stdin nonce replaces an inherited environment nonce. The JS side drops a stale `CODAR_PROXY_NONCE` from a native child's environment and keeps a streamed answer's own 64 MiB ceiling when the caller names none.
- Test and release guards close the gaps the review measured: `.yaml` workflow files are read, flow-style steps and step-level `if`/`continue-on-error` are refused, `npm test`/`test:tarball` aliases are recognised, a test that calls a spawning helper (or states `timeout: 0`) needs its own budget, `native-packages --check` requires LICENSE and a `files` list carrying bin+LICENSE, a corrupt `builds.json` is exit 2 in `build-native --check`, test-code filenames outside `test/` (`*.test.mjs`, `*_test.mjs`, `*.spec.js`, `*_test.go`) are refused, the `echo` of a script path is not wiring, and `check-packed-install` answers an early missing build with one line and exit 2. The macOS job unpacks the native artifact before running the suite, and `check-proxy-start.mjs` has its own test.

- The hook's answers fit the host's bounds and requests (2026-12-20 review): a check-in message is cut inside the 300 code points the host keeps, so the wait and free-model suffixes are not dropped; an early-refused renewal is remembered per token for a minute, so the host's five-minute lead costs one POST instead of one per request; an explicit `options.refresh` bypasses the catalog hold; a live catalog read keeps the vendor's fields for whatever the person did not edit and folds in only their actual edits, so a vendor rename, limit raise or wire change still reaches magpie while a user's name, limit or wire protocol survives, as the README promises.

### Security

- Sign-in POSTs must name the page's `Origin`: the 128-bit path token in the host-opened URL (readable from argv on a shared machine) was the only gate, so a local program could finish a sign-in as itself. Page loads send no Origin and need none.
- The IP-check handover is gone: one module-level handover served every account, so B's refused password sign-in left a temp token that A's page took and the host saved under A. The vendor's SMS check now finishes in Codar's app, the refusal says so, and the temp token is kept nowhere — not even on the thrown error.
- The listener remembers its QR scene: a poll for a replaced code answers "waiting" instead of settling the page, an in-flight poll is re-checked, and a 404 with a stale `data.status:"SUCCESS"` and token is the 404. QR routes allow one vendor call at a time under a lifetime cap, so a local script cannot hold the long-polls open. A `done` needs the account name, a closed page clears its unhanded token, and a renewal must answer with this account's token.
- The page cuts what it knows from every sentence — the phone it sent and the code it was given, on any route (`/status` carries `{scene, tab}`, so a QR failure quoted the SMS-side number). Character references and percent escapes are folded before the secret check (a password spelled `&#115;&#104;…` reached the card), a known key's base64/base64url/hex forms are cut at any length, and a short key only on whole tokens. It sends `frame-ancestors`, `base-uri`, `form-action`, `object-src: 'none'` and `Referrer-Policy: no-referrer`.
- The one-second derived-views cache holds a digest of the key, never the key itself.
- The app's config is read through one descriptor with size and write time re-checked: the old `stat`-then-read let a same-user process swap `~/.codar/config.json` for a FIFO and block the shared host process for ever.
- The proxy and its ready file bind to this start: the ready must echo the spawn's nonce and name exactly this start's socket, and the tcp token is never passed in argv, where `/proc/pid/cmdline` reads it. On Windows the private directory is per user under `%LOCALAPPDATA%\codar-plugin`; a shared root (`%windir%\temp`, `%ProgramData%`, `C:\Users\Public`) is refused.
- The proxy is not a general client (the fallback matches): only GET, HEAD and POST (other verbs carried the user's Authorization to a vendor), 32 MiB bodies, 32 connections per host, 32 handlers then 503, no target whose path misses `/`. Redirects: 301/302/303/307/308 only, same origin and port, no userinfo, four hops; plain `http` beyond loopback is refused (it could redirect the key off-origin); TLS 1.2 is pinned. A refused redirect's target and a transport failure's URL stay out of the error text.
- Release integrity: `v*` tags run CI, workflow `uses:` pins are 40-character shas, the macOS job starts the darwin package, and `release-digest.mjs` prints the fingerprint and five digests for the release to compare. `native/bin/builds.json` (sha256, platform, toolchain, TLS defaults per file) lets `--buildinfo` refuse an appended fingerprint marker, a copied linux build, the wrong Go version or `DefaultGODEBUG`, or a build older than its source; the fingerprint covers every compiler input (assembly, `.syso`, assets, `go.mod`/`go.sum`).
- Builds are hermetic: `GOENV=off`/`GOWORK=off` keep the releaser's go env out (empty `GOFLAGS` was treated as unset, so a `-overlay` build passed); `GOPROXY`/`GOSUMDB` default public unless `CODAR_GOPROXY`/`CODAR_GOSUMDB` override, `GOPRIVATE`/`GONOSUMDB`/`GOINSECURE` are cleared; amd64 is `GOAMD64=v1`, arm64 `v8.0`.
- A sign-in, a refresh or a renewal whose token names no account is refused where it is read, not where it is shown, and a failed renewal hands the host a cut sentence rather than an error whose body echoes the token.
- The installed artifact is exercised: the packed-install check starts the installed proxy and requires each refusal (no token, wrong token, foreign host), and `--publish` compares the registry's digest with the one it meant to upload.

## [0.3.4] - 2026-11-21

### Fixed

- The QR sign-in showed "二维码获取失败：二维码数据不完整" instead of a code: the vendor now answers `POST /v1/wechat/login/qrcode` with WeChat's own image endpoint (`https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=…`, measured 2026-11-21), and the page's image allowlist held only the vendor's own hosts, so the answer was dropped. That one path on that host is allowed now — still https, no port or userinfo — and every other URL is still refused.

## [0.3.3] - 2026-11-21

### Fixed

- The suite's "only the vendor's official hosts and only the proxy's binary are used" test asserted the checkout's `native/bin` path for every platform, so a normal npm install — where the lookup correctly opens the platform package it landed — failed that one assertion on Windows (issue #8). It now checks the file name the lookup answers and still requires the exact checkout path when that is what the install resolves, so both documented layouts are covered. No runtime code changed.

## [0.3.2] - 2026-11-20

### Changed

- The embedded fallback catalog had drifted from the vendor's list: it was missing `deepseek-v4.1-flash-economy`, `gemini-4-argon`, `gemini-4-argon-official`, `gpt-6.2-astra` and `gpt-6.2-sol`, and carried older context windows, modalities and credit rates for twelve more (`gpt-6.1-sol` had 128000 context where the vendor states 1050000, `gpt-5.6-sol` had 128000 with no reply ceiling where the vendor states 1050000 and 128000). Regenerated from `GET /v1/codar/models` (20 models) with `node scripts/catalog.mjs`, whose records are the plugin's own `catalogOf` rules. The file is only the fallback — a signed-in magpie refreshes the live list every start — but an offline start used to show five models the account has and understate the rest.

### Fixed

- The Go proxy sent `Host: <vendor host>:443` on every request to the vendor. Its target URL was built with the port spelled out, and net/http writes a Host header from the URL as it is. The desktop sidecar joins a path onto a bare `https://<host>` base, so its Host carries the name alone, and no official request has `:443` there; the proxy now builds the same shape. Captured on both sides of the wire (the 0.3.17 sidecar and this proxy against the same server): everything else — the TLS ClientHello, HTTP version, User-Agent, Authorization and Content-Type — already matched.
- A proxy build that existed but did not come up (a spawn the OS refused, an exit before the ready file, the five-second deadline, no private temp directory) was reported as `no platform package for this machine`, and during the new retry pause as nothing at all: the sentence sent a person reinstalling a package they already had. A failed start now says which failure it was, while an absent build still says it is absent.
- A refusal nested five `data` wrappers deep was read as a claim: the check-in's deep walk stopped one node short of where `unwrapped` reads, so `{code:200, message:"签到成功", data:{data:{data:{data:{data:{code:500}}}}}}` settled the day at 0 points, and a free-model answer with a refusal that deep was read as `available` and claimed. Both walks now go as deep as the other readers do (eight nodes), so a wrapped refusal is reported as one and no claim is written against it; the failed card line is the refusal's own words or `签到失败`, never the outer success wording it was wrapped in.
- A `403 {"detail":{"code":"client_not_supported"}}` — the vendor refusing a login credential that is meant for its own client — reached the usage card as `登录已过期，请重新登录` and would mark the account signed out, so magpie asked for a sign-in that cannot fix it. The card, the check-in line and both balance reads now name the refusal (`client_not_supported`) and say to use a vendor-supported API key or contact Codar support, without marking the account expired; the plugin does not impersonate the vendor's client. The refusal is read anywhere in the wrapper chain, not only on the envelope: a success word outside with the gate under `data` settled the day as a claim, and a numeric 403 beside the gate sentence was reported as an expiry — re-login cannot fix a client gate. A word code spelled in upper case (`CLIENT_NOT_SUPPORTED`) is the same word.
- A vendor field of several megabytes stalled or crashed a hook: the key-shape scans (`echoesKey`, `credentialish`, the split walk) ran global regexes over the whole string, and an 8 MB field threw `RangeError: Maximum call stack size exceeded` out of the activities read, while a 4–8 MB field of newlines took two to four seconds in the host every plugin shares. They now read the prefix a card could show, as the cleaners already do; a contiguous copy is still cut from the whole string, and the split walk, which was capped already, no longer pays its regexes over bytes it never read. A string longer than that cap also stopped reading as credential-shaped: `shapeOnly` compared a truncated scrub against the whole field, so any 8 KB+ name of plain letters looked like a secret.
- The desktop transport's byte body was written from the caller's buffer a turn after the call: a caller that reused its `Uint8Array` right after calling changed the bytes on the wire, where fetch snapshots a body at call time. The bytes are copied when the request is made — and, through the proxy entry points, before the first `await`, since starting the proxy could take seconds and the copy used to happen only after it came up.
- The folded-key cut (`strippedHas`) ran two global replacements over the whole vendor string before answering: with a JWT-shaped key and a body of letter/newline pairs, a 4 MB field took over a second inside a hook, like the other shape scans that were already capped. It now reads the same card-sized prefix with the folded-key margin, a hundred milliseconds instead of a second.
- An answer that states both `account_restricted` and the client-gate sentence answered `client_not_supported` on the check-in, while the balance reads answered `account_restricted`: one hook's order, not two. The restriction's word now speaks first everywhere — its fix is the vendor's support.

## [0.3.1] - 2026-11-19

### Fixed

- The provider's `baseURL` ended at the gateway, without `/v1`: an OpenAI-compatible client joins `/chat/completions` onto the base and asked `https://api.claw.speedai.com/chat/completions`, which the gateway answers with a 405 page (issue #3). The loader now answers the base with `/v1`, as the vendor's own documents it, and the config hook passes a user's own base through unchanged.
- The fallback transport followed a redirect to any host. When the Go proxy could not run, requests and chat went through `fetch`, which follows a `Location` and carries `Authorization` to it; the proxy refuses a hop off the host and port it started on, and the fallback now applies the same rule (`lib/guarded.mjs`): at most five hops on the origin the request started on, a one-shot body stops at the redirect, and the redirect is returned as the answer.
- A user's own `api` written without a path was used as written, so the clients asked `host/chat/completions` and `host/messages` with no `/v1`: /v1 was there only when the user happened to type it. A user's address now follows the vendor's rule — an address that already ends in `/v1` is left as it is, any other is given `/v1`, as `https://api.claw.speedai.com` always was.
- The fallback transport refused redirects when the host handed it a `URL` or a `Request` instead of a string, and read an upper-case `HTTPS://` address as not https, which sent it out with no rule at all; both are now parsed the way the URL parser reads them. A `Request` is sent with its own method, headers and body (the URL alone was sent, as an unauthenticated GET), a `DataView` body no longer throws, and an `ArrayBuffer` or `Buffer` body is copied at the call.
- The fallback transport now follows fetch's own redirect rules for the method: a 303 asks for a GET with no body unless the request was a GET or a HEAD, a 301 or 302 after a POST does the same, and every other method (a PUT, a HEAD) keeps its own; before, it re-sent the POST through a 303 and turned a PUT through a 301/302 into a GET. A hop to a GET drops the headers that described the body (`content-type`, `content-length`, which the old code tried to strip from the wrong object and kept), 307 and 308 keep the method and the body, and the redirect's own body is cancelled instead of left holding its connection.
- A `Request` handed to the fallback transport with an init is now read as fetch reads one: the init's headers replace the Request's (a merge kept an `Authorization` the caller meant to drop), its `signal` overrides the Request's, and its stream body is sent with the `duplex` a stream request needs.
- A user's own `api` carrying a query or a fragment was used as written and then given `/v1`, but magpie and both clients join the endpoint by string concatenation, so `/gateway?route=chat` produced `/gateway?route=chat/v1/chat/completions` — the endpoint inside the query. The base is now read by scheme, host and path, with `/v1` on the end.
- The sign-in page's SMS resend cooldown was checked before an `await` and recorded after it, so several `/send` requests at once all passed it: a script holding the page's solved captcha could send SMS as often as it liked within the cooldown. The cooldown is now taken before the vendor is asked and given back when the vendor refuses the send.
- A redirect that turns a request into a GET now drops every header that described its body (`content-encoding`, `content-language` and `content-location` as well as the length and the type), as fetch does.
- A redirect whose `Location` names a user in its authority (`https://someone@api.claw.speedai.com/…`) is no longer followed as a hop on the same origin.
- The sign-in page took the account's QR code image from any URL the vendor's answer named. It is now only loaded from the vendor's own hosts over https.
- The proxy refuses a redirect that names a port, not only one that names another host: `https://api.claw.speedai.com:8443` is another service on the vendor's name.
- The install check in `scripts/tarball.mjs` passed without running when the checkout had no `native/bin` (a fresh clone, a `npm pack --dry-run`): it printed that the platform packages were "not installed" and exited 0. A tree without builds now says the check was skipped, and the release run (`prepublishOnly`) passes `--require-builds`, where it is exit 2 — a release cannot ship on a check that did not run.
- A sign-in the vendor answered with a refusal wrapped inside a `200` (`{"code":200,"data":{"code":201,"status":"ip_verify_required",…}}`) was saved as a finished sign-in, and its temp token — good for `/v1/user/verify_ip` alone — failed every request afterwards. A wrapped refusal is now the refusal it is, in the sign-in, the renewal and the IP check alike.
- A token the plugin returned to the host was checked only for being a nonempty string. A login, renewal or IP-check answer whose token carried a newline or invisible characters, or whose own `exp` had already passed, was saved and then rejected on every request; such a token is now refused where it arrives, with a sentence that says so.
- A vendor sentence that quoted a credential reached the sign-in page and the host's failure text: a QR status answer with `message: "… token=eyJ…"` was shown as written. The shapes the card already cuts for its own messages now cut these sentences at the source.
- Closing the sign-in page left its vendor calls running to their own timeouts (a QR poll holds 35 seconds): the listener went away, the requests did not. The page now cancels them with itself.
- The Go proxy answered a vendor that sent no response head within its two-minute bound as `200` with an empty body: the watchdog cancelled the upstream request and the handler returned before writing a head, and Go's own `finishRequest` wrote the success. The silence is now a `504` naming it.
- The Go proxy forwarded a request-side header that the incoming `Connection` header named hop-by-hop (`Connection: Authorization` plus an `Authorization`) — an input only another local process with the proxy's token could make, but one that put a value the plugin meant for the proxy on the vendor's wire. Named fields are now dropped, as the response side already did.
- A plugin process killed outright never ran the cleanup that removes the proxy's private temp directory, and the directory stayed in the temp root for as long as the machine ran — one per such death. The proxy now removes its own empty directory on the way out, while the plugin keeps removing whatever is left in it.
- The install check's probe found the platform package by splitting the resolved path on `/`, so on Windows — where the same path is written with backslashes — it answered `null` for a build that did come from the platform package, and the check would have failed for a reason of its own. Both separators are read now, and the check says `exit 2` when this machine has no build in the platform table rather than reporting a package it never looked for.
- The test that runs the gate against a tree without builds gave each of its two runs a 110-second bound; alone that is about a minute, and a machine running other suites ran past it — the run was killed and its silence read as a wrong exit code. Each run has its own generous bound now and the failure names a killed run as killed.
- The release-package test's three registry reads (a taken version, an unpublished one, a package that does not exist) had no answer for a registry that could not be reached: a dropped TLS connection under load read as a wrong preflight. A network failure now skips those three reads with a note, while a wrong answer is still a failure.
- The 9 MiB streaming-cap test had Bun's default five-second bound around a transfer that takes about 3.5 s under Bun: under load it timed out and read as a transport bug. It now states its own bound.
- A cancelled IP-check page left its `/v1/user/verify_ip` call running to its own timeout: the page's signal was passed among the call's fields, where the function never reads it, so the person had walked away and the plugin still finished the check at the vendor. The call is now cancelled with the page, as the SMS sign-in and the QR poll already were.
- The usage card could spell the account token across activities: each activity's model ids were checked on their own, so a vendor spreading the token over twenty activities, two or three characters each, put the whole credential on the card in activity order. The names that survive the per-activity read are now read once more as one list, and a hit turns every name into `…`.
- The sign-in page showed a vendor error sentence as it came: a non-2xx answer whose message quoted a token put the token in the page and its script, against the module's own "the token never reaches the page at all". Every route's failure sentence is now shape-scrubbed, as the status word's sentence already was.
- The catalog generator's fallback fetch followed a redirect off the vendor: with no proxy it used plain `fetch`, so a redirect could build the committed catalog from an answer the vendor never gave. It now goes through the plugin's guarded fetch, which reads a redirect off the vendor's origin as the answer.
- A QR sign-in whose status answer carried a token the plugin cannot keep (a newline or invisible characters, or one already expired) was saved as a finished sign-in and then could not be read on the card. The scan status now refuses such a token at the source, like the password, IP-check and renewal paths.
- The release preflight could hang a publish: `took()` asked the registry in a child process that followed redirects without a count and had no clock, so a registry pointing at itself held the publish for ever, and an unreadable answer was taken as "the version is free". The chain is capped at five hops, each request has a 10 s clock, the parent bounds the child, and a registry that does not answer stops the publish with a message.
- A password or SMS code short enough to fall under the spread walk's floor was not cut from a message that spelled it with a separator of its own alphabet (`h_u_n_t_e_r_4_2`, `1-2-3-4-5-6`): the strict projection keeps `_` and `-`, and the floor skipped short keys. A projection onto letters and digits alone now drops them from both sides, and a short key has to match whole.
- A token spelled in two-character groups around dots (`ey.Jh.bG…`, or with two dots between groups) passed the keyless shape pass: it knew one character between dots. Groups of one or two characters with one or two dots between are cut now; sixteen groups is far past any sentence, version list or abbreviation this pass meets.
- The tarball gate's required-file list did not name `native/cmd/codar-proxy/main.go`, `main_test.go` or `scripts/native-packages.mjs`: dropping any of them from `files` passed the gate. It now names every shipped file but `LICENSE`, and a test keeps the two lists the same size.
- The tarball gate's packed-run marker (`CODAR_TARBALL_GATE=1`) overruled an explicit `--require-builds` and skipped the install check the caller asked for. The explicit flag now wins, and a run that cannot do the check answers exit 2.
- A `native/bin` holding something that was not a build (a stray `.DS_Store`) made the install check fail as a broken artifact (exit 1). It is a tree the check cannot run on (exit 2), as a missing tool is.
- The install check ran one package manager, whichever came first on `PATH`, while its own comments said both must land this machine's package. It now installs with bun and with npm and requires each to land and start it.
- `scripts/build-native.mjs` ignored an argument it did not know, so a misspelt `--strict` (`--stirct`) let a release-time check run without it. Unknown arguments are exit 2.
- `scripts/native-packages.mjs --check` reported only what was staged: a `package.json` whose `optionalDependencies` no longer named a platform package still read as ready to publish. `--check` now checks that list too, and `took()` honours an `npm_config_registry` so a mirror's registry can be asked about a taken version.
- `prepublishOnly` ran the packed suite without `--require-bun`, so a release made on a machine without Bun silently skipped the runtime magpie loads plugins on. It now requires Bun.
- A refusal buried between the envelope and the fields was read as an answer: `{code:200, data:{code:401, data:{token:…}}}` was saved as a finished sign-in, a renewal, an IP check and a balance; `{code:200, data:{success:false, data:{balance:77}}}` put stale points on the card; and a claim refused the same way was reported as claimed. The wrapper chain is read node by node now, on the sign-in, the IP check, the renewal, both balance reads and the free-model claim, and the innermost object is only read once no node refuses.
- A daily-sign answer two wrappers deep reported the day already claimed as a failed check-in, while the flat form of the same sentence settled the day: the deep refusal was returned before its wording was read. The deep path now reads the rolling-window sentence and its wait the way the flat one does.
- A captcha that failed to load left the SMS tab disabled until the page was closed and reopened: the one-shot load flag is reset and the send button re-enabled, so the tab is a retry.
- A refusal deeper in the wrapper chain than the first one met was the one that mattered: `{code:200, success:false, data:{code:401,…}}` reported a generic read failure where the account was expired, and the same answer lost the expiry in the sign-in, the renewal and the IP check. The deepest node naming a dead sign-in or a restriction is now the refusal the caller gets, and the walk reads as many wrappers as `unwrapped()` does (eight) instead of stopping one hop short.
- The usage card's check-in row vanished on `{data:{code:"already_claimed",…}}`: the row's refusal walk read the word out of `data` and took the day's own statement for a refusal. It uses the shared walk now, which exempts `already_claimed`.
- A check-in answer whose outer message was a bare "success" and whose wrapped body said "Already signed today" was recorded as this attempt's claim, with no credit and the day settled off a claim that never landed. The wrapped sentence now speaks for the day when it names it.
- The verify page's send button did nothing after a failed captcha load: it returned on the missing widget without asking for one again, and the verify page has no tab switch to retry. A click without a widget now asks for it.
- A QR scan status that refused was read for the stale success inside it: a gateway answering `{"code":500,…}` (or `success:false`, or a word code) beside a leftover `{"status":"SUCCESS", token}` finished the sign-in with a token the refusal never handed over. A refusal anywhere in the wrapper chain is now the status, and the vendor's 404 expiry is still an expiry.
- A check-in answer whose wrapper carried the bare word `already_claimed` was read as this attempt's claim (the bare `code:200` path settled it), with no wait and credit off a balance that never grew. The word now settles the day, as its wording does, at any depth.
- A model id made of letters and digits (`a1b2c3d4e5f6a7b8c9d0e1f2`, `0123456789abcdefghijklmn`) was dropped from the catalog: the card's mixed-token rule cuts any 24+ run carrying a digit and a letter, and the catalog asked that same rule of every id and name, so a vendor listing ids in that shape lost them — and a list holding only such ids read as a refused read. Catalog fields are now judged by how a credential is written (an `sk-` key, a Bearer, a JWT, a run of hex, a field that names itself one, an encoded or split copy of the account's key), while the card's own messages still fail closed.
- A random mixed-case run (`Ab3xY9QwAb3xY9QwAb3xY9Qw`) was served as a model id and written into the committed catalog: with the shape pass asked only of strings that look like credentials, a 24–39 character mixed-case run with a digit no longer looked like one, although it is how a key's body is written and not how a vendor names a model. Such a run is credential-shaped again, while an id's own shapes (lower-case opaque ids, camelCase words with digits between them) stay served.
- A proxy start that failed (a spawn error, the five-second ready deadline, a machine waking from sleep) was cached as "no proxy" for the rest of the process: the desktop transport never came back and every request and chat left through the plain fetch without saying so. A failed start is now forgotten and retried after a 20-second pause (`CODAR_PROXY_RETRY_MS` overrides the pause), so a transient failure costs a few requests, not the session.
- A dead proxy whose replacement also refused set a process-wide latch, and `proxy()` answered null until an explicit `closeProxy()` the host never makes: one outage kept the whole session on the plain fetch. The refusal is now remembered for the same retry pause instead of for ever, and a later request starts another proxy.
- A refused streamed answer read with `text()` waited on the stream's five-minute idle bound even when the caller passed a short `timeoutMs`: a chat refusal that named a body and never sent it kept the card's sentence pending. The refusal body is now read under the caller's own bound and ends as `no_answer` with the socket released.
- `CONTRIBUTING.md` put the platform packages' `--publish` before the tarball gate, although publishing a version cannot be undone: a failed gate then left half a version on the registry. The gates now run first, and the README no longer says the suite starts a Go build (it runs built proxies; nothing in the suite invokes the Go toolchain).
- The install check added in 0.3.0 failed on CI (ubuntu runs of `node --test` and `bun test`, the Windows job and the `tarball` job) after the release was published: it copied a checkout build that CI runners without `native/bin` do not have, asserted an execute bit Windows does not have, and unpacked with `tar -C`/`-s`, which the tar on ubuntu and Windows reads as member names. The fix ships with the next version; the published 0.3.0 package itself is unaffected.

## [0.3.0] - 2026-11-16

### Changed

- **A release now publishes six packages, platform ones first (0.3.0).** The compiled Go proxy and its platform packages are built inputs, so this ships as a minor version rather than a patch. Nothing a magpie user configures changes, but the shape of a release does: the five platform packages must be published before the main package, or an install lands without its proxy (it then falls back to the ordinary fetch, the old fingerprint, without saying so). Publish them with `node scripts/native-packages.mjs --publish`, then the main package.
- **Each platform's proxy build ships in its own npm package.** `magpie-plugin-codar-<os>-<cpu>` (darwin/linux arm64+x64, win32 x64) carries one ~6 MB build and declares `os`/`cpu`, and the main package names all five in `optionalDependencies`, so a package manager installs only the one that fits the machine. An install drops from 32.0 MB unpacked (13.3 MB of tarball) to 7–8 MB on disk (about 3 MB of tarball: a 0.33 MB main package and one 2.4–2.8 MB platform package), and magpie's bun and npm both pick the right package. The `cpu` field is npm's spelling — `x64`, never Go's `amd64`, which npm refuses with `EBADPLATFORM` — and the plugin resolves the build through the installed package rather than computing a path from `process.arch`, so an x64 runtime under Rosetta gets the x64 build. Release: `node scripts/native-packages.mjs --publish` publishes the five packages before the main one, which `CONTRIBUTING.md` documents.
- **The release gate now performs an install.** `node scripts/tarball.mjs` served the packed main package from a local registry to a scratch project, and requires the install to land exactly this machine's platform package and the plugin to start it. It previously only unpacked the tarball, which is why five builds in one package shipped for two minor versions without anything checking the install path.
- The main package no longer carries `native/bin`; `files` and the gate refuse it, because the builds are the platform packages' now.

### Removed

- `requireNativeBin` no longer checks five builds in the tarball; the main package must carry none of them.

## [0.2.4] - 2026-11-15

### Fixed

- The shipped proxy binaries carried a VCS stamp that named the wrong commit:
  `go build` reads the checkout it runs in, and `native/bin` was last built
  before the 0.2.0 tree, so every binary said `vcs.revision=c90d4d9` (v0.1.2)
  with `vcs.modified=true`. `scripts/build-native.mjs` now passes
  `-buildvcs=false`; `go version -m` reports the module as `(devel)` and no
  commit, which is what a review should read. All five builds are remade from
  the current source.
- A `GOEXPERIMENT` set in the releaser's own `go env` reached the pinned
  toolchains: `greenteagc` made Go 1.24.3 refuse to build at all, and any
  value it accepted would have changed the binary behind the build's back. The
  build pins `GOEXPERIMENT=none` (`CODAR_GOEXPERIMENT` names another
  deliberately).

## [0.2.3] - 2026-11-14

### Changed

> v0.2.2 was published to npm before the README commit that this section describes
> landed, so its tarball lacks both sections; its GitHub release was deleted and the
> same change ships in v0.2.3. Two things this note used to get wrong, checked
> against the registry and the remote on 2026-11-30: the `v0.2.2` tag was **not**
> withdrawn — it is still on `origin` — and it names commit `58e6ce8`, while the
> published tarball's `gitHead` is `6b22cc7`. So the tag is not the commit that
> version was built from, which is the real reason to read the source from
> `v0.2.3`. npm cannot withdraw a version, so 0.2.2 stays installable.

- The README now says where the two things a review of 0.2.x asks about live: how
  the shipped proxy binaries are made (built locally by `npm run native:all`, not in a
  release workflow; not byte-reproducible from a tag, since Go embeds its build path and
  the binaries are not committed — what a tag fixes is the source and the toolchain), what
  CI and the publish gate do and do not check, and exactly where the account's name and
  password go (the vendor's own `POST /v1/login`, once, never kept).

## [0.2.1] - 2026-11-14

### Fixed

- The suite tried to bind unix sockets on Windows: twenty-one of
  `test/native.test.mjs`'s tests speak the proxy's unix transport, which Windows
  Node cannot listen on (`EACCES`), so they now skip there. The loopback TCP
  transport the proxy uses on Windows keeps its own test, which runs on every
  platform.
- The `tarball` CI job would not take the package it was given:
  upload/download-artifact carries bytes, not modes, so the builds the `native`
  job uploaded came back read-only, and the gate rightly refuses a package
  whose proxy cannot be run. The job restores the executable bit after
  downloading, as a local build leaves it.

## [0.2.0] - 2026-11-14

### Fixed

- A vendor answer that states `Content-Encoding` is read instead of refused.
  The reader rejected any compressed answer on the assumption that the bytes
  on the wire were what reached it; every transport used here hands back the
  decoded body, so the header described nothing left to guard against. The
  vendor began gzipping `POST /v1/wechat/login/qrcode`, and every QR sign-in
  failed with “厂商应答经过压缩编码，已放弃” before the code was drawn. The
  8 MB cap still applies, counted over the decoded body as it is read.

- The sign-in page's listener now holds the SMS resend cooldown and a submit
  budget itself. The page's 60-second countdown only ran in the page, so a
  script that knew the page's path could spend the account's SMS quota; the
  listener now answers `429` for a second send inside the cooldown and after
  five code submissions, refusals included, without reaching the vendor.
  Either limit is raised or lowered through `sendCooldownMs` / `maxSubmits`.

- A card request that falls back from the native proxy to `fetch` hands that
  fetch its own copy of the request options, so a body the native transport
  had already read is not handed on used.

- The sign-in page handed the vendor's captcha widget an undefined `captchaId`:
  the script said `captchaId: ${captchaId}`, which is spliced into the page's
  markup only, never into the script, so the page read a variable it did not
  have and the widget threw. The id is now written into the page as a quoted
  string, and a test checks the page's own script for it.

- A sign-in page whose listener had gone (magpie closed it, or its TTL ran out)
  said “登录页面已失效” in its status line but left the buttons in place, so the
  next click failed the same way. The page now ends on that sentence.

- The sign-in page's last screen still showed the tab bar above it. The page
  hides the tab bar by setting `hidden`, but its own `.tabs { display: flex }`
  rule outranks the browser's `[hidden] { display: none }`, so the bar stayed
  drawn. An author-level `[hidden] { display: none !important }` reset puts the
  attribute back in charge, and the now-redundant per-panel hidden rules are
  gone.

- A renewal refused inside a `data` wrapper (`{code:200, data:{code:401,…}}`)
  is read as the expired sign-in it is. It used to be reported as an answer
  with no token, which the host retries forever instead of asking to sign in.

- A check-in answer wrapped more than one `data` level deep is read at the
  depth the refusal reader already used: “Already signed today” two levels in
  is the day settled, not this attempt's claim, and a wrapped `already_claimed`
  is the day's statement rather than a refusal. The usage card's claim row
  reads the same depth.

- A free-model claim the vendor refused (`success:false`, a non-200 business
  code, or a code in words) is not reported as claimed: the card no longer
  says 已领取免费模型 over a write that did not land, and the campaign is not
  recorded as done. The campaign read refuses the same words at any wrapper
  level, so a refused read is not followed by a claim write. Two check-ins at
  once claim one campaign once.

- “Already signed in on another device” is a sign-in note, not today's
  check-in: the English already-claimed wording now needs the check-in's own
  words (“checked in”) or a “today” beside it, and no longer settles the day
  as done.

- A model list whose live refresh failed is handed back as the very table the
  host gave, which is how magpie reads a fallback. The table was always
  returned as a copy, so an outage replaced the account's models with the
  embedded catalog.

- A business code a JSON number can state but a double cannot (`1e999`, which
  parses to `Infinity`) is a refusal, not “no code”: a refused catalog,
  activities list, campaign, balance or check-in is no longer accepted on it.

- A token split one character per model field is caught by the catalog gate,
  and the generator refuses it too.

- The SMS page does not print the code or temp token a vendor echoes back in
  a refusal, and a WeChat QR sign-in the vendor ends with an error settles at
  once instead of waiting out the page's TTL.

- The native proxy follows a redirect only on the host the request started
  on: Go's client copies `X-Api-Key` to any target, so a cross-host redirect
  handed one service's credential to another. The proxy also refuses a TCP
  listen address that is not loopback (the plugin passes `127.0.0.1:0`).

- The release gate reads the architecture a build's header names (a build of
  the other architecture under a file name is refused; a fat Mach-O is read by
  its slices), not only the four magic bytes. The catalog generator's temporary
  file is created exclusively under a random name, so another process in the
  directory cannot pre-create it as a symlink. The tarball CI job now packs
  the native job's builds, and the style test covers JSON and YAML.

- A streamed answer never resolved its promise until the last chunk arrived,
  which buffered the whole answer despite streaming it.

- A phone-and-SMS sign-in (“科搭手机号短信登录”): the vendor will not send a
  code without a solved captcha (measured: `{"code":400,"message":"请完成人机验证"}`),
  and that captcha is a person's puzzle, so the plugin serves a page on
  `127.0.0.1` and opens it from magpie. The page loads the vendor's own
  captcha (`ct4.js`, its own captchaId) and shows the phone and SMS-code
  fields; every vendor call is made by the plugin, the page never sees the
  token, and the listener is loopback-only, behind a random path, for ten
  minutes at most.

- A password sign-in (“科搭账号密码登录”): the Codar account's own name and
  password, as the desktop and web clients take them (`POST /v1/login` on
  `api.kuaipaper.com`). The password goes to the vendor in that one request and
  is kept nowhere; what reaches magpie is the token. A vendor that answers
  `code 201` / `ip_verify_required` wants an SMS check no plugin can pass for
  the user, and the answer names “科搭手机号短信登录” instead.

- Sign-ins are now kept with their token's own expiry and renewed by magpie
  through `POST /v1/token/refresh` twelve hours before they run out, so an
  account signed in once stays signed in instead of waiting for the desktop app
  to renew it. A token that has already expired cannot be renewed — the vendor
  answers it with `code 401`, “Token has expired” — so that account is asked to
  sign in again.

- The catalog, check-in, account and activity requests now leave through a
  small Go proxy (`native/cmd/codar-proxy`) that rebuilds the Codar desktop
  sidecar's provider client from the 0.3.13 binaries — the sidecar's transport
  shape, its last-known-address `DialContext` and its direct connection to
  the gateway (with this proxy's TLS floor pinned to TLS 1.2), built with the Go
  toolchain each platform's sidecar uses — so those requests carry the
  desktop's TLS and HTTP shape instead of Bun's. The plugin reaches it over a
  private temp-directory socket (loopback with a token on Windows); it
  forwards only the desktop's four official hosts and only the desktop's own
  four fields (`Authorization`, `Content-Type`, `X-Api-Key`,
  `Anthropic-Version`), each host with the transport its own base gets (the gateway direct, the rest through the environment's proxy). Built
  per platform by `scripts/build-native.mjs`, shipped in `native/bin`; without
  a binary the requests fall back to fetch, which is the old fingerprint.
  The host and URL gate is the desktop's own `officialURL`
  (`electron/cloud-network.cjs` in the 0.3.13 packages): https, no userinfo,
  no port, and one of those four hosts.

- A split of the token into pieces of **one or two characters**, each piece
  wrapped in a label of its own, is no longer served or written: the list's
  raw strings are read in order at every piece width from 1 up to the square
  root of the token's length, and a list whose pieces spell the token is no
  list (the generator says "part of the account token" and writes nothing).
  The 3-character-window gate that stood in for this is gone: it refused
  ordinary catalogs whose prose happened to hold a three-letter run.

- An encoded echo is cut where it stands: a base64 (URL-safe or standard) or
  hex copy of the token, whole, folded over lines, behind a label, padded in
  front, or as a `\u00xx`-escaped spelling, is cut from the card and from a
  keyless shape pass (the `--check` print, a failed sign-in), and the
  generator's encoded gate reads the folded answer with its separators taken
  out.

- The check-in reads one envelope, one refusal and one negation on both
  branches: a refusal two wrappers deep is a failure whatever the HTTP status
  (it was checked on 2xx only), a success word the next sentence denies is no
  claim (a bare `code:200` beside it used to settle the day), and a flat
  `success:false` beside the vendor's own "already claimed" sentence no
  longer costs the day and its wait on the error branch — a refusal wrapped in
  `data`, or a code in words, still vetoes, as it does on 2xx.

- An account name is refused only when it is a JWT (three dot-separated
  base64url segments with header and signature), not for being long:
  `AlexanderHamilton` and `long_normal_user_name` sign in again.

- The credential-shape rule cuts a 24+ mixed run only when it wears a
  secret's marks (an underscore, all capitals, or word boundaries that spell
  gibberish), so the vendor's own ids (`claude-sonnet-4-5-20250929`,
  `DeepSeekR1DistillQwen32BInstruct`, `LongCamelCaseModelIdentifierV2`) are
  served, generated and left readable on the card; a bare 32+ hex run is
  still cut unless a digest label introduces it.

- The models hook and the check-in stay inside their budgets on hostile
  input: the key's window sets and encodings are computed once per key, only
  runs that carry the key's own encoding head are decoded, and the folded-run
  scan is bounded (an 8 MB word was 809 ms; it is ~15 ms). 2000 records ×
  120-character names take ~1.2–1.6 s on Node.

- Claude models are asked at `.../v1/messages` again under magpie's host. An
  Anthropic model stated the provider's `.../v1` as its own URL while magpie
  joins the SDK's `/v1` onto the loader's base after taking the path's `/v1`
  off (plugins.go's pluginRequestBase) — every Claude request went to
  `.../v1/v1/messages`. The loader now answers the bare base (`baseURL`) and
  an Anthropic model's URL is `base + "/v1"`; the provider's `cfg.api` keeps
  its `/v1`, and a chat model's URL is the bare base, which the host joins its
  `/v1` onto itself.

- The models hook answers the host's fallback signal the way the host reads
  it: the table it handed in, unchanged (a JSON copy, so identity is what the
  host compares), marked with `magpie.fellBack`; a table holding a null or
  string entry is answered from a clean copy instead, so the host never reads
  a non-record.

- More ways of echoing the token are cut: a fullwidth spelling, a JSON-escaped
  text, a dot between every character (or every other one taken), and base64
  or hex with a label an affix or a fold, in halves joined back together, past
  8 KiB, or after another encoding in front of it. Model names, ids, activity
  names, card messages and the catalog file all use the same cuts, and a name
  that would be cut falls back to its id.

- A token split into 5-character pieces, each with a label of its own, across
  model names is no longer served or written: the pieces in key order are
  still the token.

- Another provider's credential (`sk-…`, a Bearer token) or a JWT of an
  earlier sign-in in a vendor field is not served, printed or written — only
  the current key's shapes were checked before.

- A username claim that is itself a credential is not shown as the account's
  name nor sent as one.

- `--check` compares and prints old records as `JSON.parse` reads them (a
  token folded with a JSON escape was printed whole), fails on a field the
  catalog does not write, and prints parse errors through the shape rules.

- The check-in branch for an error status applies the 2xx path's order: an
  explicit `success:false`, a refusal wrapped in `data` (two levels deep
  included) or a business code in words (`invalid_token`,
  `account_restricted`) vetoes a success word; a next sentence that denies the
  claim ("…successfully today? No, not yet") is a denial; a 500 that says
  "Success" is a server failure, not a claim.

- `pointsOf` and the activities reader refuse any non-numeric business code
  instead of reading a refusal's `0` balances or stale list.

- The check-in status row reads the first wait that can be stated (wrapped
  body, top level, `Retry-After` header) instead of letting an unreadable one
  hide a readable one.

- A vendor answer that arrives gzip-encoded is refused at the size gate (the
  inflated copy was held before the cap applied), and the check-in's word
  rules read at most 8 KiB of an answer.

- No hook throws out to the host on a hostile or broken input: a failing auth
  reader in the loader, a null config, a frozen headers bag, a provider getter
  that throws, a model table holding a lone surrogate.

- The style test scans `.github`, which is where a CRLF checkout would show
  (`.gitattributes` claimed it already did).

- A token echoed as fragments is cut in every shape. The gates looked for a
  contiguous 8-character run; a gateway that folds a zero-width mark between
  every character, splits the token into 7-character pieces (with or without a
  label or affix), joins pieces with commas, or base64-encodes it left the
  account's token recoverable from a model name, an activity name, the model
  list the plugin serves, a card message, `--check` output, or the committed
  `catalog.mjs`. `echoesKey` now compares flattened text (the fold is removed
  on both sides) at six characters, `cutKey` projects a message onto the
  token's own alphabet so punctuation-separated pieces are cut whole,
  `scrubShapes` recognises a JWT that only reads as one after the projection,
  `catalogOf` blanks base64-encoded names and ids, and the generator's last
  gate checks the flattened and base64-decoded forms of every field and of the
  reassembled file.

- `cutFolded` no longer trusts a message after cutting the first folded copy:
  a second copy padded past the walk's reach used to survive with 123 of a
  125-character token still readable. The tail is now checked in linear time
  after the cut.

- A 400 that names this attempt's success is a claim, not "already claimed":
  「领取成功，24小时内仅可领取一次」 with `retry_after` (or a `Retry-After`
  header, on a 2xx or an HTTP 400) used to be reported as `done` with no
  credit and the vendor's words replaced. The success word vetoes the
  400-beside-a-wait pair, on both paths.

- The check-in reads a refusal wrapped in `data` the way every other reader
  does: `{code:200,data:{code:401}}`, `{code:200,data:{code:500}}` and
  `{code:200,data:{success:false}}` used to be reported as claimed (with a
  fabricated credit); an inner 401/403 now says to sign in again.

- A numeric string business code is a number: `" 200 "`, `"200.0"` and
  `"2e2"` used to be read as a business *word*, refusing a healthy catalog,
  dropping the check-in status row, and masking a real `account_restricted`
  behind a `" 200 "` envelope.

- The `--check` line folds every JSON escape a separator can be written as
  (`\b`, `\f`, `\u0000`–`\u001f`, not only `\n`/`\r`/`\t`), so a token folded
  with one of the others is not printed whole.

- The generator drops an id the cut had to change (`model-…`), as the live
  list does; the committed file no longer carries a record under an id the
  gateway never named.

- The generator's terminal message for an answer past the size cap is English
  like the rest of its prose (the card keeps the Chinese wording).

- Credit is omitted, not sent as `null`, when the two balance halves are each
  finite but their sum is not (1e308 + 1e308).

- A check-in status answer may state `retry_after` at the top level as well as
  under `data`; both are read, and the card says when the day can be claimed.

- `waitIn`'s de-duplication on the 2xx path only skips the appended wait when
  the vendor's own words do not name a failure; a refusal that says
  「签到失败，请稍后重试」 still reports when to try again.

- The failure words now cover the remaining "try later" spellings the vendor
  and gateways use (故障, 超时, 稍后再来, 系统开小差, throttled, retry later,
  please retry, try later, please wait, wait a moment, daily limit), and
  "Please try again tomorrow" no longer vetoes a genuine success. The English
  denial list is the one the failure words strip, so "No issues, without
  error" no longer fail a claim. A Chinese "not yet credited" no longer
  negates a claimed day.

- The README's clipboard command reads the config as `utf-8-sig`, so a
  Windows-written BOM no longer makes `json.load` refuse a file the plugin
  itself accepts.

- The tarball gate names every file the packed suite loads (including
  `scripts/catalog.mjs`, `README.md` and `CHANGELOG.md`), and a pack or unpack
  that fails exits 2 ("could not run here") rather than 1 ("the artifact is
  bad").

- The CI comment on the Bun job names the real dependency: the tarball-gate
  tests need `node` and `npm`, not the generator (which runs under
  `process.execPath`).

- Documentation no longer claims more than the style test checks: it covers
  `.mjs` and `.md`, and skips dot-directories.

- The check-in's success word, denial list and last-sentence narrowing are
  shared by the 2xx and the HTTP-error branches, and a check-in refusal's wait
  is not printed twice.

- The check-in reads the day's statement before this attempt's: when an answer
  names both the window and a success word, whichever comes **first** decides
  — "Already signed successfully today" is the day claimed (`done`), while
  "领取成功，24小时内仅可领取一次" is this attempt's claim with its credit. The
  success word used to win regardless of order, so an already-claimed day was
  reported as a claim with a credit of 0.

- A said-claimed day that is then negated is not claimed: "You have not already
  claimed today" and "Already signed today? No, not yet" used to be read as
  `done`. The negation may be the next sentence's opening (a question answered
  "No"), but a note after a full stop ("Check-in successful. No points were
  added") is not a veto.

- The negation now gates **every** road to a settled day, not only the
  wording: "Already signed today? No, not yet" beside a `retry_after` (on a 2xx
  or on an HTTP 400) and beside a bare `code:200` used to be read as claimed
  again through the 400-beside-a-wait pair and the code-200 positive signal.
  A next-sentence negation now has to deny the state ("No, not yet", "not
  yet", 尚未, 还没有): "Already signed today. No further action needed." is a
  claim, not a denial.

- "No errors" is not an error, however it is written: 没有错误, 没有异常,
  无任何错误 and 无任何异常 used to fire the failure word inside the denial and
  turn a success sentence into a failure. A dash ends an aside the way a comma
  does — "Check-in successful - no points were added" is a claim — and bare
  "denied"/"invalid" no longer veto one.

- The English negation no longer crosses a comma: "No errors, check-in
  successful" is a claim again, not a failure. A Chinese comma still joins one
  sentence, so 没有错误，签到成功 stays a success.

- A negation in one language vetoes a success word in the other ("check-in not
  成功"), and 成功率 ("success rate") is not a success word: a code-less answer
  saying only 成功率 is no longer a claim, and beside a failure word it is the
  failure it says. The failure words the veto was missing are read too (不可用,
  错误, 异常, 拒绝, 无效, "rate limited", "not available", "system error",
  "internal server error", "bad gateway", "gateway timeout", "try again
  later"), with 没有错误 / 无任何错误 / 未发现异常 and their English forms
  ("no errors", "without errors") left as the denials they are.

- The `success` flag is read as a JSON API spells it: `"false"`, `0` and `"no"`
  are refusals like the boolean `false`, in the check-in and in every balance,
  status, activity and catalog read. A refusal used to become "0 点" or an
  empty model list.

- A `Retry-After` header on a **2xx** answer reaches the card: a 200 whose
  business code refuses (a 429/503 in the body) says when to try again instead
  of losing the wait. The header is read only when it is a number of seconds or
  an HTTP date — a fractional value like "3600.5" used to parse as the year
  3600 — and a wait past a week is "cannot use it" (0), not clamped to a week
  and reported as if the vendor had said it.

- A business code is read wherever the vendor put it (`code`, `error.code`,
  `detail.code`, `data.code`), and a numeric code is no longer returned as a
  business code word.

- A check-in message stays within the 400 code points the card reads, wait
  included: the vendor's words were cut to the cap and the wait was appended
  after it, so a long refusal beside a wait came out past the cap on both the
  2xx-business-refusal path and the HTTP-error path.

- An activity whose `remaining_quota` cannot be read is not drawn as 「不限量」:
  the card read a null as unlimited, so an unreadable value said something the
  vendor did not. A null is still unlimited and a readable number is still
  drawn. A protocol the vendor states as a bare string is read rather than
  falling back to chat, and a token count past 10M is "not stated", not a
  context to plan for.

- Credential scrubbing normalizes every invisible separator before the shape
  pass: a token folded with a character `\s` does not match (U+180E, a
  combining enclosing mark such as U+20DD) used to pass through whole when
  there was no key to cut by. The folded-key walk's stripped-copy fallback
  looks at the whole text rather than the walk's reach window, so a key folded
  several separators per character near the card's cut is cut.

- The catalog generator cuts the token out of its `--check` diff lines — the
  old file's values were printed as they were written — and refuses to write at
  all when a fragment of the token survives in any string the file is built
  from (a token split across two fields), rather than committing the leak.
  The fragment check looks for every window of the token (8 characters since
  the final review; it began at 12) at every position: a gateway that split it
  into four 25-character fields used to pass a per-field cut and write all
  four pieces.

- The live model list cuts the token out of the raw display name before the
  120-character clean: a name of 80 characters of prose followed by the token
  left the token's first 40 characters in the list, where the post-clean cut
  could no longer match them.

- Both config readers (`appToken` and the generator) refuse a config that is
  not a regular file (a FIFO would block the read for ever) or larger than
  1 MiB, before opening it.

- The `models` hook drops a record whose id echoes the account's own token and
  cuts it out of a name; the usage card cuts it out of an activity's model ids,
  both before the 120-character clean truncates the string.

- The tarball gate treats a missing `npm`/`tar` as exit 2 ("could not run
  here"), like a missing Bun it is told to require, clears `npm_config_*`
  case-insensitively (Windows env vars can be upper case), and refuses an
  argument carrying `%` through cmd.exe (exit 2) instead of letting the shell
  expand `%NAME%` even inside quotes. The CI Bun job now sets up Node, because
  the suite spawns `node` for the generator tests, and the README's Windows
  clipboard command honours `CODAR_HOME` like the app does.

- The business body's `retry_after` wins over the gateway's `Retry-After`
  header on the error path too: the thrown message carried the header's
  number, and the check-in's "don't say it twice" rule then kept it over the
  vendor's own.

- A pack that exits 0 and writes no tarball is exit 2 ("ask again") from the
  gate, not exit 1 ("the packed suite failed"): there is nothing to run.

- `cutKey` scans before it allocates: `split().join()` builds a copy of the
  whole string even when there is nothing to cut, which cost an 8 MB error
  message two allocations for a key it never echoed.

- The contradictory-sentence rule is pinned as intended: a message with a
  failure word and a success word in different sentences reads as failure —
  a false claim settles the day at 0 points, while a false failure costs one
  more ask 30 minutes later, and the next answer resolves it either way
  ("签到失败。今天签到成功。" is reported as failed on purpose).

- An activity's model ids are cut out of the **raw** id before cleanText
  truncates it: a 134-character token echoed as an id left 120 of its
  characters on the card, and the same order bug as the model list's, which
  had been fixed in the catalog path only. Only the two ids a window names are
  cleaned now; the rest is counted.

- A restriction the vendor spells only in the words beside a 401/403 is no
  longer read as an expired sign-in: the branch discarded the vendor's words,
  so `{code:403, message:"api access is restricted"}` said "sign in again" and
  magpie marked the account expired.

- The separator normalization the shape pass uses now only fires between two
  characters of the credential's alphabet: a blanket pass over every invisible
  character took the combining marks out of ordinary prose (Devanagari, Thai,
  a decomposed accent) and word-split the message.

- An activity's `model_ids` is bounded: only the ids the card names are
  cleaned, so a hostile activity carrying a huge list costs the host no more
  than the two a window shows.

- The catalog reads a refusal stated on the nested catalog's own `success`
  (`{catalog:{success:false, data:[…]}}` returned a record), and a protocol the
  vendor named with a value that is not a string is no longer read as chat
  (`{protocol:{type:1}}` was served over the chat wire).

- The generator checks `res.ok` before it reads the body: on a runtime whose
  body stream throws for a non-2xx status, a plain refusal read as "this is a
  failed fetch" instead of `HTTP 500`.

- The generator's token-fragment gate reassembles each object's own strings
  and each property's strings across the answer, so a token split into pieces
  shorter than one window (11 fields × 11 characters) is refused instead of
  written piece by piece.

- The tarball gate maps cmd.exe's "not recognized" (exit 9009) to exit 2, the
  same "could not run here" an `ENOENT` is, so the Windows job cannot report a
  missing `npm`/`tar` as a failing gate.

- A claimed check-in carries `until` when the vendor states the next window,
  as the README promises; the claimed branch dropped it and magpie fell back
  to its own 30-minute cadence.

- The usage card's locally detected failures ("no key", "key without an
  account name") carry `signIn: ""` like every other failure, and the
  `FOLDED_ALL` table is gone (dead since the walk took over).

- A vendor refusal whose body words itself in an object `detail` is read
  again: the gateway answers `403 {"detail":{"code":"account_restricted",
  "message":"…"}}`, and `saidBy` read `detail` only as a string, so the card
  showed a bare `HTTP 403` and, worse, read that 403 as an expired sign-in.
  The plugin now carries the vendor's business code and tells
  `account_restricted` apart from a lapsed login, pointing at Codar support
  instead of asking you to sign in again; the README explains why the card
  can look healthy while chat is refused (the card reads account endpoints,
  which need no chat access).

- A claim needs a positive signal. A 200 JSON that says none of them (`{}`,
  `[]`, `{"ok":true}`, a maintenance note) used to settle the day as claimed
  at zero points. Code 200, `success: true`, or the vendor's own success
  wording is now required; anything else is a failure the host retries. The
  `401`/`403` branch now runs before `success: false`, so an expired sign-in
  still asks you to sign in, and `account_restricted` is told apart from it.

- The success wording has to be the word: the substring rule read
  "unsuccessful" and 签到不成功 as a claim, and settled the day at zero points
  over a message that said the opposite. A message carrying a failure word
  (失败, 没能成功, 无法成功, "failed") is not a claim even if it also carries a
  success word — the retry that follows costs a request, while a false claim
  settles the day. The English negations ("not successful", "not been
  successful", "did not succeed", "unsuccessful") and the words a vendor uses
  for throttling (风控, 频繁, 限流, "rate limit", "busy", "maintenance") veto
  the same way — and so does any negation a few words away from the word
  ("this is not a success", "no confirmation of success yet", "cannot confirm
  success"), which used to read as a claim. The negation is read in either
  order: "success not confirmed", "success was not achieved", "success hasn't
  been confirmed" and 成功未确认 used to carry a success word and no veto, and
  settled the day at zero points. A note after a comma or a period is still a
  note, not a veto.

- A business code is read the way the vendor's own client reads it
  (`Number(e.code)`), not the stricter reading used for balances and waits:
  `{code: [], token: 500}` came out as a balance of **500**, and a check-in
  body whose code was `[]`, `true`, `""` or `null` was read as if it had named
  no code. Those shapes are now the codes the client sees (0, 1, 0, 0), and a
  finite code that is not 200 refuses; an object code is still "no code", so a
  hostile body cannot throw out of a hook.

- The check-in reads the vendor's own statement rather than the envelope
  around it: an already-claimed body under another HTTP status (a gateway
  rewriting the 400 into a 409/422/429/500/503 keeps the body) is the day
  claimed again; a success sentence carrying the window rule is this claim,
  with its credit and its words; a 200 beside failure words is a refusal;
  an explicit `success: false` is not overridden by the 400-beside-a-wait
  pair; a wait only the `Retry-After` header carried reaches `until`; a body
  business code of 401/403 says the sign-in expired; a restricted sentence
  whose code the gateway stripped is still the restriction; and a refusal
  no longer says its wait twice.

- The claim row's state is the first **boolean** among the four spellings, as
  the vendor's client reads it (`um`): a body naming `isSigned: null` beside
  `signed: true` was read as "not claimed", offering a claim the account
  could not take.

- A record keeps only the modality kinds the host knows, strings only, in the
  vendor's order. The list was copied as the vendor sent it, so an object —
  or a credential — inside `input_modalities` rode into the committed
  `catalog.mjs` and into the model list the host persists.

- The folded-key cut covers every invisible character, not the hand-written
  list: any whitespace, Unicode format character (`\p{Cf}`), combining mark
  (`\p{Mn}`), and the fillers and braille blank are skipped inside a key,
  with a stripped-copy check as the last resort. A token folded at U+180E,
  U+206F, U+FE0F, U+3164, U+034F, U+115F or U+2800 used to pass through
  whole — in a message and into the committed catalog.

- The folding walk's scope reaches past the card's cut by the key's
  doubled length, and the generator's catalog fields are cut whether the
  token is an object key, a value, a nested branch, or a key that straddles
  the scrub boundary: `MAX_SCRUB_CHARS` used to leave a 71-character prefix
  of a folded token in a log.

- A 400 refusal that says it failed is not re-read as a claim by the
  `retry_after` beside it; a failure that carries a wait now says it
  ("（约 N 后可重试）") instead of dropping the wait on the floor. The same
  veto now covers the body-code branch: a no-code 200 that says
  "24小时内仅可领取一次" **and** that this attempt failed was read as the day
  claimed, because that branch tested the claim wording without the failure
  words the HTTP-400 branch had always applied.

- `account_restricted` is read from the business code wherever the answer
  carries it, not only beside a 401/403 status: a 200 whose body named the
  code went through the claim gate. The vendor's measured sentence ("API
  access is restricted") is still read when a gateway strips the code, but a
  bare "access is restricted" is no longer taken for it — that sentence can
  be about something else, and the card would have sent the user past the
  sign-in step to support.

- The "already claimed" wording now needs the claim said with the window: the
  qualifier (仅/只能/才) or the 一次. A maintenance note ("24小时后可恢复领取")
  and a pause ("24小时内暂停签到") both mention the window near a claim verb
  without saying the day was claimed, and used to settle it.

- The 400-beside-a-readable-`retry_after` pair needs the 400. A 200 with no
  code and only a wait said nothing about a claim — a gateway envelope can
  carry one — and reading it as `done` settled the day on it.

- A refusal that carries a business code in an HTTP 200 body (a 429 or 503
  after a gateway) names the wait its `retry_after` states, as the
  `Retry-After` header path already did, instead of looking like a broken
  account.

- The catalog is regenerated to what the vendor serves today: 15 models — the
  `auto` router plus the DeepSeek, GLM, GPT and Claude families. The Claude
  line now reads 5.5 (`claude-sonnet-5-5`, `claude-sonnet-5-5-kiro` beside the
  opus pair; the plain `claude-sonnet-5` names are gone). A regenerated
  fallback no longer trips the tests, which now pick their ids from the
  catalog instead of pinning retired names.

- The `Retry-After` a 429 carries reaches the card, so a rate-limited request
  says "come back in a moment" instead of looking like a broken account.

- Credential scrubbing by shape is cut down to what a credential looks like:
  `sk-`/`pk-`/`rk-` keys, `api_key=…` assignments, long Bearer tokens, and
  long mixed tokens, while ordinary words that merely share letters
  ("skateboarding", "secretary-general-of-the-united-nations", a sha256
  digest, `quota_exceeded_for_this_account…`) are no longer redacted into
  noise. A run of hex is cut as a key unless a digest label introduces it —
  "sha256 9f86…", "SHA-256: …", "md5: …" are diagnostics; a bare hex key is
  still a key — and the label is matched with fixed-length lookbehinds,
  because a variable-length one was ~400× slower per position. A known key
  echoed with a control character folded inside it is still cut.

- The "read from this machine" sign-in reads a config that starts with a BOM
  instead of calling the whole file corrupt.

- The catalog generator refuses an argument it does not know (`--chek` used to
  run the default write), shortens the home directory in the paths an
  exception quotes (`cannot write ~/…` no longer follows it with the absolute
  one),
  races the body read against the same budget so a vendor that sends headers
  and then goes quiet cannot hang it, and cuts the account's own token where a
  vendor echoes it in a catalog field — the file is committed. The cut is the
  plugin's own (`cutKey`), so a gateway that wraps the token every 20
  characters, or folds a control into it, cannot get most of the key written
  into `catalog.mjs`; the old exact-substring cut missed exactly that echo.

- The catalog generator refuses an answer whose records name no context
  window. Every model the vendor lists states `context_window`, so a record
  without one means the field moved — and writing it would put a model with no
  window into the committed fallback, where the older file still carries the
  last real figure. The run is exit 2 (ask again) and writes nothing; `--check`
  does not call the file stale over it either.

- An address written with an empty authority (`https:///v1`, `https:/v1`)
  falls back to the vendor's gateway instead of sending the account's key to
  a host named after the first path segment.

- The `models` hook survives a provider it cannot read (an explicit `null`,
  or a models table saved as an array) instead of throwing the whole provider
  list down.

- The usage card's check-in row is drawn only when the vendor's answer names a
  state: a body whose `data` is `{}` used to draw "今天还没领，现在可以领"
  over a state the vendor never gave.

- The catalog read refuses an answer whose business code refuses, whatever
  list it carries (`{code: 500, data: […]}`), and drops a record whose
  protocol this host cannot serve instead of listing it as chat.

- An account key that is not a string is no key: a damaged auth file reads as
  "no key", which the sign-in can explain, instead of sending `"123"` or
  `"[object Object]"` to the vendor.

- The answer-size cap holds on a Response that offers no stream: a stated
  `Content-Length` past the cap is refused before reading, and a body that
  states no length is measured after it is read.

- A check-in the vendor answers with an HTTP 400 status and the words
  "already signed today" is read as the day claimed, with `until`, instead of
  as a failure magpie re-asks every 30 minutes: the refusal's body is read the
  same way a 200 body is, including the 400-beside-a-`retry_after` pair.

- The points readers read `account_restricted` before the numeric code, so a
  200 body carrying the word says the account is restricted instead of "the
  points read returned no balance" — and an agent balance that did read no
  longer hides the restriction from the card.

- A known key folded at an ordinary space, or at any invisible character, is
  cut. The folded cut is a walk over the message rather than a pattern built
  from the key: a pattern long enough for a very long key made V8 throw, and
  the error quoted the whole key back into the log. The invisible characters
  the exact split, the stripped key and the folded walk skip are one range
  table (`FOLDED_RANGES`: C0/C1 controls, NBSP, zero-width and BOM
  characters, line/paragraph separators, full-width space), so a key folded
  at NBSP or at a C1 control is cut like one folded at a space.

- The catalog generator's leak gate now reassembles the records in the order
  the committed file carries them (id-sorted, field by field) and looks for
  8-character windows, not 12: a token split into pieces under one window, one
  per record, or alternating between id and name with a numbered filler, was
  written into `catalog.mjs` (a reversed vendor array walked the byName join
  backwards). What remains — an adversarial answer that shuffles
  sub-8-character pieces with its own index — is past what any order-free
  check can see; the gate is defence in depth.

- The generator's "no context_window for …" diagnostic runs after the leak
  gate and hides an id the credential shapes touch: with the token's three
  segments as ids, the pre-gate message printed the whole credential.

- `--check` scrubs the old record by shape (`scrubShapes`: JWT, Bearer, sk-,
  api_key, long mixed tokens), not only by the current token, and turns
  literal `\n`/`\r`/`\t` escapes into spaces first: a stale JWT from an
  earlier sign-in, or this token wrapped with escapes in the file, was printed
  verbatim.

- A refusal wrapped in `data` is a refusal: `{data:{code:401,…}}`,
  `{data:{success:false,…}}` and `data.error.code: account_restricted` were
  read as a balance of 0 (or as a status query that answered), because the
  gates ran on the envelope while the fields were read from the wrapper. The
  points, agent-points and status readers gate the wrapper too; the activity
  reader already refused every wrapped shape by its list check.

- A business code stated in words (`{"code":"account_restricted"}`) is a
  refusal in `catalogOf`: the live list replaced the fallback with the
  refusal's stale list, and the generator exited 0 and wrote it.

- A model id carrying the token is dropped, not renamed: the check compared
  cleanText's output to the already-cut id, so `model-…` was served.

- The check-in's positive signal is the code **or** the success flag, and the
  already-claimed denial gates both: `success:true` beside "You have not
  already claimed today" settled the day as claimed.

- A success word beside a 400 body code is this attempt's claim
  ("领取成功，24小时内仅可领取一次"), as the order rule says; the numeric
  refusal gate ran first and reported a failure.

- A top-level `retry_after` is read on the 2xx path and in the HTTP-error
  catch: a 23-hour wait stated at the top level fell back to the 30-minute
  shelf.

- Server and retry-later wording beside a 400-and-a-wait is a failure, not the
  day claimed: 请稍后再试, 请求超时, "Internal Server Error", "Bad Gateway",
  "gateway timeout", "try again later".

- English "success rate"/"success ratio" is not a success word, as 成功率 is
  not; "no errors" / "without errors" / "with no errors" / 未发现异常 are
  denials before the failure words read them.

- The Chinese "today already signed" spellings are the day claimed: 今日已签到,
  已经签到过了, 今日已领取, 已签到，请勿重复签到, 每天限领一次.

- A next sentence has to deny the state: "Not yet credited" and 没有其他问题
  after the day's statement are notes, not denials.

- A model name or activity name carrying an 8-character run of the token is
  not served: two fields beside each other reassembled the credential.

- The models hook hands on model records only (a null or string entry in the
  user's table would throw in the host's Promise.all), and a credential-shaped
  segment in a `CODAR_HOME` path is not said in the sign-in error.

- The suite pins these fixes with mutations: each one has a test that goes red
  when the fix is removed, including the HTTP-date wait's magnitude, the shell
  guard on the real run path, `claimStated`'s code gate against a 500, and the
  agent-refusal assertion on the figure the card draws.

### Added

- A WeChat QR sign-in: the vendor's own code flow
  (`POST /v1/wechat/login/qrcode` → `{scene, qr_url}`, then
  `POST /v1/wechat/login/status {scene}` every two seconds, as the web app
  polls it). The plugin serves the page on `127.0.0.1` and makes both calls
  itself, so the image the vendor drew is shown from the plugin and the token
  in the status answer never reaches the page. Expiry (including the vendor's
  business code 404) refreshes the code; a WeChat that is not bound to an
  account, or a scan that lands on the vendor's IP check, ends with the sign-in
  that can finish it rather than spinning.

- `POST /v1/user/verify_ip` is now reached the way the vendor's web app
  reaches it. When a password sign-in answers `code 201` /
  `ip_verify_required`, the plugin keeps the temp token that refusal carried
  and the SMS page finishes that check for it — code type `ip_verify` with the
  account's own name, then the three fields the endpoint takes with the temp
  token as its bearer — so the person is not asked for the password again.
  The temp token is held in the plugin's memory only: never saved, never shown.

- The free-model campaign is claimed, not just reported. Beside a check-in the
  plugin calls `GET /api/codar/activities/free-model` and, when the campaign
  says `available`, posts its `claim` (the vendor's own one-click benefit on
  its activities page), then says so in the check-in line. Best-effort
  throughout: a campaign already claimed, none open, or a refused call leaves
  the check-in's own answer untouched, so the extra can never fail the
  check-in. It rides on the check-in, so it happens only for an account whose
  check-in is switched on.

- Chat now leaves through the same Go proxy as the card's requests, when the
  proxy can carry it. The loader answers a `fetch` — magpie runs
  `typeof o.fetch === "function" ? o.fetch : fetch` — so a conversation to the
  gateway carries the desktop's TLS and HTTP shape instead of Bun's, and the
  answer is streamed back as it arrives.

### Changed

- The reader, the sign-in page, the native transport and the fallback catalog
  live in `lib/` (`lib/internal.mjs`, `lib/signinpage.mjs`, `lib/native.mjs`,
  `lib/catalog.mjs`), so the repository root holds only the entry module and
  the project's files. Nothing the plugin does changes; the two never-published
  compatibility names `smslogin.mjs` and `wechatlogin.mjs` are gone.

- The page method is labelled “科搭OAuth登录” in magpie's method list, so the
  three entries read as what they are: a token, the vendor's own OAuth
  sign-in (QR or phone, in one page), and the account's name and password.

- One “科搭OAuth登录” entry in place of the separate SMS (“科搭手机号短信登录”) and
  WeChat QR (“科搭微信扫码登录”) methods. It opens a single page on
  `127.0.0.1` whose tabs are the two ways in the vendor's own login dialog
  offers (扫码登录 / 手机号登录), so switching between them no longer means
  backing out to magpie's method list. The page is redrawn to match the
  vendor's client and site: indigo active tab, near-black primary button, the
  QR dimmed with a sentence over it once it was scanned or is being replaced,
  and one final screen for “登录成功” or a sign-in the vendor will not finish.
  The SMS captcha is loaded only when its tab is first shown, and the QR code
  starts drawing only when the page opens. The IP-check handover now opens this
  page straight on the security check.

- The sign-in page's last screen shares the page's design language instead of
  standing apart from it: the card's own brand mark box (34px, the same radius
  and soft shadow) in green for “登录成功” or red for “无法完成登录”, the card's
  20px/600 heading, the body's 14px ink for the first sentence and the hint's
  13px muted for the closing one, left aligned like the form. The sign-in's own
  heading and hint give way to the end screen's, and a vendor's reason and the
  closing instruction are two lines rather than one merged paragraph. Two
  deeper shades join the page's palette in `:root` for the mark's gradients.

- The sign-in options are four now, not five: “读取本机科搭令牌” (keyless) and
  “科搭访问令牌” (paste) are one entry with an optional token field — leaving
  it empty reads the desktop app's own login on this machine, filling it uses
  the pasted token, and both are checked the same way (visible ASCII, an
  account name, an unexpired exp) before anything is saved. The password
  sign-in sits after the SMS page, because the vendor's IP check commonly
  hands it on to that page.

- The proxy flushes each piece of a streamed answer as it is written and
  bounds the wait for a response head instead of the total length, so a long
  chat answer is no longer cut at a deadline meant for short catalog requests.
  After the head, silence on the body is bounded by the plugin's own stream
  bound, which reaches the proxy as a cancelled request, not by a second
  timer that would have to guess the same number.

- The proxy forwards `X-Api-Key` and `Anthropic-Version` in addition to
  `Authorization` and `Content-Type`: the vendor's Anthropic models
  authenticate with the first and state the second, and a chat request that
  carried them lost its credential and its protocol on the way out. A card
  request never has either, so nothing changes for it.

- Models carry the vendor's own credit multiple: `rate_badge` ("0.20x") is
  read as magpie's `rate` (a positive number; "0.20x"/"0.2×" and a bare
  number are the same rate), live and in the embedded catalog, so the badge
  the vendor's client shows appears beside the model. The vendor's prices in
  CNY are still not reported (see README), and a model the vendor does not
  badge carries no `rate` key in the catalog file (`0` is "not listed", not a
  rate, and `--check` treats a later badge as a change to regenerate for).

- A base32 or percent-encoded copy of the token is cut like base64 and hex:
  on the card, in the keyless shape pass, in model ids and names, and in the
  generator's encoded gate and cross-string check. A token split into pieces
  that only read as one after percent-decoding is no catalog.

- A split of an *encoded* token is no catalog, no card and no `--check` line
  either: pieces of a base32 or `%XX` copy, an id or name on each record, are
  read together and decoded before anything is served, written or printed
  (`%XX` triples the line or field boundaries cut in half included), each
  field's strings are read on their own as well as with the other field, and
  the walk follows the token, its base32 copy or its `%XX` copy piece by
  piece, and a piece padded with prose inside its own field is read field by
  field (the run that continues the spelling, in order) — with no opening a
  list must carry, so a piece behind a label in its id ("model-000-ey") is
  read too. A split that alternates between a record's id and its name is
  read both ways (the vendor order, the file order). `--check` also reads the
  file's values with no order at all: the pieces' own three-character runs,
  collected across the values, must not cover the spelling. A piece the
  window rules refuse on its own is cut as before, and the pieces left do not
  spell the token again.
  An activity whose model ids in order spell the token — encoded or not — is
  not drawn at all, and `--check` prints no diff line when the old file's own
  values reassemble into the token.

- A model id that reads as a word (`sk-whisper-large-v3`, `sk-live-…` with
  segments under 12 characters) is no longer mistaken for an `sk-` credential
  and dropped from the whole catalog; a credential-shaped `sk-` run still is.

- A catalog of long names serves within the models hook's budget: the token
  checks read the first 512 characters of each id and name, the cross-record
  split scan is capped at 16 KiB, each field is judged once however many
  lists read it, and a decoded form is only walked when it holds one of the
  key's own characters. 1000 records of ~6 KB names answer in ~3.4 s inside
  the 20 s host budget (was ~33 s).

- The entry module no longer has a default export. magpie's host and
  OpenCode 1.x take every function a module exports as a plugin, while
  OpenCode 2.x reads a package's default as its setup object and has no
  fallback for a 1.x plugin's named functions; a default pointing at the same
  plugin function is at best a duplicate entry and cannot stand in for 2.x's
  setup. `index.mjs` now exports `CodarPlugin` by name only, and the suite
  asserts that no default export comes back.

- The catalog generator's terminal messages are English, like the rest of the
  project's prose; what each exit code means is unchanged.

- The fallback catalog is regenerated in place (`node scripts/catalog.mjs`);
  the counts in the README and comments were updated and no longer promise a
  fixed number.

- The generator validates the token's account and expiry before fetching,
  reads a BOM-tolerated config like the plugin does, times out instead of
  hanging on a vendor that never answers, and says local paths through
  `shownPath` (no account name in a log or an issue). A permission failure
  now says to check permissions instead of "sign in once", its own output
  path is shortened the same way, and its 15 s timeout is named as this
  script's own budget (the plugin's hooks keep the 8 s magpie's deadlines
  leave them).

- The packed suite gate tells a Bun that is not installed (a skip locally) from
  one that ran and failed (a failure everywhere, with or without
  `--require-bun`); CI now runs it on Windows too, and every job has a
  15-minute timeout. `node` and `bun` run without a shell (a missing Bun is
  then an ENOENT, not a shell's 127 that looks like a failing program), the
  `npm`/`tar` arguments are quoted for cmd.exe (a Windows temp path can carry
  a space, an ampersand or a caret), and an argument it does not know is exit 2
  instead of silently dropping the Bun half of the check. A Bun the run
  requires but cannot find is exit 2 ("could not run here"), not 1 ("the
  packed suite failed").

- The catalog generator writes a sibling temporary file and renames it into
  place, so a write that fails partway cannot leave `catalog.mjs` truncated;
  a catalog file whose records are not records is exit 2 rather than a crash
  out of `--check` (which exited 1, the code that means "regenerate"); an
  unexpected throw is exit 2 with a shortened message; the request race keeps
  the process alive until its budget answers; and the fetch address and
  User-Agent come from the plugin's own constants instead of a second copy.

- The packed suite now has a gate: `node scripts/tarball.mjs` packs,
  unpacks into a scratch directory and runs the suite with Node and Bun
  inside it. CI has a `tarball` job and the release steps call it before
  publishing. The gate now packs the checkout whatever directory it is run
  from, finds `npm` and `tar` on Windows, cleans up after a failure, and CI
  passes `--require-bun` so a Bun that will not run is an error there
  instead of a skipped half; `prepublishOnly` runs the gate itself.

- Node 20 is the engine floor (`>=20`): it is the oldest Node the suite runs
  on, and the CI matrix runs 20, 22 and 24. Node 18 is no longer supported.

- The README's clipboard command honours `CODAR_HOME` the way the app does,
  has a PowerShell line for Windows, and says what Linux needs (`xclip` and
  a display).

## [0.1.2] - 2026-11-04

### Fixed

- The suite now passes from the npm tarball: the style test pinned
  `CONTRIBUTING.md`, which is not shipped with the package, so running
  `node --test` inside a fresh tarball failed 1 of 188 tests. The required
  documentation files are now the ones the package actually carries
  (`README.md` and `CHANGELOG.md`), verified by unpacking a tarball and
  running the full suite inside it (188/188).

## [0.1.1] - 2026-11-04

### Changed

- The test hooks moved out of the entry module: `index.mjs` now exports only
  the plugin function, and every reader plus the `testables` object lives in
  `internal.mjs`. OpenCode 1.x takes every export of `main` for a plugin and
  refused the package over `testables`.
- The auth hook gained a `loader`, as the provider contract expects for a
  provider served through config: a request for the account carries the
  stored key, and an account with no usable key answers `{}`.

### Added

- `CHANGELOG.md`, shipped with the package.

### Removed

- The Chinese README. Project documentation — the README, CONTRIBUTING,
  this changelog and the GitHub release notes — is English-only.

## [0.1.0] - 2026-11-04

Initial release.

### Added

- A `codar` provider for magpie: 17 models at the time (the `auto` router plus the
  DeepSeek, GLM, GPT and Claude families), OpenAI Chat Completions for most
  and Anthropic Messages for the Claude ones.
- The model list refreshed live from `GET /v1/codar/models`, with an embedded
  fallback catalog (`catalog.mjs`) and `scripts/catalog.mjs` to check and
  regenerate it.
- Two sign-in methods: reading the Codar desktop app's own token file
  (read-only) and pasting an access token.
- Daily check-in through `POST /v1/daily-sign`, once per rolling 24 hours,
  reporting the claim (with the points it added) or that the day was already
  claimed, and carrying `until` so magpie re-asks exactly when the next claim
  opens.
- Usage card: general and agent points, today's check-in state, running
  free-model activities, and the general points also reported as a wallet
  reading for routing.
- Per-model concurrency of 3 (measured), adopted from the catalog's
  `max_concurrency` when the vendor states one.
- Requests shaped like the desktop client's per endpoint: matching
  `User-Agent`, header construction, BOM-tolerant reading, an answer-size cap,
  and credential scrubbing in every message.
- A test suite (187 tests) on Node 18–24 and Bun across Linux, macOS and
  Windows, including a formatting test that pins `.editorconfig`.

[Unreleased]: https://github.com/MisonL/magpie-plugin-codar/compare/v0.3.4...HEAD
[0.3.5]: https://github.com/MisonL/magpie-plugin-codar/compare/v0.3.4...HEAD
[0.3.4]: https://github.com/MisonL/magpie-plugin-codar/releases/tag/v0.3.4
[0.3.3]: https://github.com/MisonL/magpie-plugin-codar/releases/tag/v0.3.3
[0.3.2]: https://github.com/MisonL/magpie-plugin-codar/releases/tag/v0.3.2
[0.3.1]: https://github.com/MisonL/magpie-plugin-codar/releases/tag/v0.3.1
[0.3.0]: https://github.com/MisonL/magpie-plugin-codar/compare/v0.2.4...v0.3.0
[0.2.4]: https://github.com/MisonL/magpie-plugin-codar/releases/tag/v0.2.4
[0.2.3]: https://github.com/MisonL/magpie-plugin-codar/releases/tag/v0.2.3
[0.2.2]: https://github.com/MisonL/magpie-plugin-codar/releases/tag/v0.2.2
[0.2.1]: https://github.com/MisonL/magpie-plugin-codar/releases/tag/v0.2.1
[0.2.0]: https://github.com/MisonL/magpie-plugin-codar/releases/tag/v0.2.0
[0.1.2]: https://github.com/MisonL/magpie-plugin-codar/releases/tag/v0.1.2
[0.1.1]: https://github.com/MisonL/magpie-plugin-codar/releases/tag/v0.1.1
[0.1.0]: https://github.com/MisonL/magpie-plugin-codar/releases/tag/v0.1.0
