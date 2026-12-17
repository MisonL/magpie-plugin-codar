# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- The published npm package no longer carries the test suite. `test/` and `main_test.go` were 52% of the unpacked package (measured 2026-12-17: 1 000 KB of 1 932 KB) and no user imports them; the tarball is now 307 KB instead of 563 KB. The tarball gate copies the checkout's `test/` into the unpacked package before it runs the suite, so what the gate proves is unchanged — the packed runtime files are complete — and the gate now refuses a package that carries test code again. The suites are still in the repository and still run in CI.
- The bundled catalog is regenerated from the vendor: `MiniMax-M4`, `deepseek-v4.1-flash-1214`, `gpt-6.3-astra` and `kimi-k3.1-pro` are new, `deepseek-v4-flash` (renamed `deepseek-v4-pro`), `glm-5.2`, `gpt-5.6-sol` and `gpt-6-sol` are gone. It is only the fallback — a signed-in magpie refreshes the live list — but an offline start now shows the models the account actually has.

### Fixed

- The CI workflow's job budgets now cover the wait for a runner, not only the work. GitHub counts a job's `timeout-minutes` from the moment it is queued, so a `bun (macos-latest)` job whose budget equalled its work was cancelled by the queue: twice, after its full 15 minutes, with zero steps and no log at all, because the hosted macOS arm64 runner was never acquired (runs 48524257911 and 50034871748, 2026-12-10 and 2026-12-17 — the annotations say "The job was not acquired by Runner of type hosted even after multiple attempts"). The attempt that finally got a runner had waited 25 minutes. The macOS jobs now carry 45 minutes and the step keeps its own 8, which is the budget that speaks: a step that times out fails, and a failed job keeps its log. `test/style.test.mjs` holds the relation — a job's budget must be above its steps', and a job that can land on a macOS runner must have room for the queue.
- `lib/internal.mjs` builds the key's derived views once per turn again. The memo added on 2026-12-13 to stop a catalog scan rebuilding them per field was dead code from the day it landed: the `return` that built the views sat above the assignment that stored them, so nothing was ever stored (found 2026-12-17 by profiling a card refresh, where the rebuild and its window sets were 38% of the time). No test measured it, so it survived four days. A scan of 500 records is 250 ms against 148 ms and the 2000-record ceiling 904 ms against 462 ms (min of fifteen runs); the views are still dropped when the turn ends, which is what the same test now pins on both sides.
- `scripts/release-digest.mjs` now reads the directory's own `builds.json`. It printed this tree's source line over whatever digests the directory held, so another tree's five builds — all named right — produced a `SHA256SUMS` that stated this source over those bytes; the header claimed the opposite (measured 2026-12-16 on a copy of `native/bin` whose manifest named a different source, exit 0). A directory whose manifest names another source, a file that changed after the manifest was written, and a directory with no manifest at all are each exit 2 now.
- The sign-in page bounds a request body at 15 s. A client that sent its headers and stopped held the handler open until the runtime's own five-minute request timeout, one socket per connection and nothing saying why (measured 2026-12-16: a POST naming `Content-Length` and sending half the body answered nothing). Such a request now gets 408 with a sentence, and a later request still answers.
- The Go proxy's head bound is twenty seconds longer than the plugin's own two minutes. Both were two minutes and started within milliseconds of each other, so a silent vendor could reach the card as either the plugin's "no answer in time" or the proxy's 504 — the same condition with two sentences, and the card is worded for the first (2026-12-16 review). A test reads both files and holds them to that order, because nothing at runtime compares them.
- `scripts/catalog.mjs` no longer stops on an expired token. The endpoint is public, so a credential with no life left is strictly worse than none, and refusing it made the drift gate fail on a machine whose Codar sign-in had lapsed — with the public read never attempted, for a reason that has nothing to do with drift (measured 2026-12-15: exit 2 and "could not check" on the maintenance machine, so both the weekly job and the release step were dark). The note still says to open Codar; a config whose token cannot go in a header, or names no account, is still a failure to fix.

## [0.3.5] - unreleased

### Added

- `AGENTS.md` is new: the short version of working in this repository — the file map, the commands, the vendor facts, the traps that have already cost an afternoon. It points at `CONTRIBUTING.md` for the long form, and `CONTRIBUTING.md` points back — and now states the rule most of the defects in this file share: a refusal is read the same way everywhere, with the table test that holds three readers to one verdict.
- `SECURITY.md` is new, and the repository had no private channel for a credential report: what this plugin already promises about the token and the password, what is a vendor policy rather than a finding, and where a report goes. GitHub's private advisory form is the path, and reporting is enabled on the repository so the form is there to press.
- An issue form now asks for what the last report had to guess at: both version numbers, the platform, which part of the plugin, and anything unusual about the machine — a proxy, a managed Mac refusing unsigned binaries, the native transport turned off. The form says once, at the top, not to paste a token.

### Changed

- `CONTRIBUTING.md` and `AGENTS.md` now say what the gates actually check. The Go paragraph names `test -z "$(gofmt -l .)"` beside `go vet ./... && go test ./...`, and says why it is written that way: `gofmt -l` exits 0 whether or not it lists a file, so only an empty list means anything. The paragraph about `test/style.test.mjs` lists its other rules — the child-budget rule, pinned workflow actions, dated CHANGELOG headings with a tag — and the contract a stand-in keeps: it stops when its stdin closes, as the real proxy does.
- The suite's own runtime is dominated by where the tree lives, and `AGENTS.md` now says so. The same 618 tests took 80 s from a packed copy on the internal disk and about eight minutes from this external volume, because several tests in `plugin.test.mjs` pack and install the package. A slow run is not evidence of the hang in the trap list.
- The `bun` job's `bun test` step has its own time budget (8 minutes, inside the job's 15). One run in twelve on macos-latest was cancelled by the job budget with no failing test: that suite reports in 64 s, so the hour passed after every test had already run, with a child holding the process open at exit. GitHub keeps no log for a *cancelled* job, which is why nothing named the child, but a failed job keeps its log — so the next occurrence arrives with evidence instead of a shrug. The browser tests are ruled out by measurement: under Bun they skip by design, so no Chrome is ever started in that job.
- The check-in race is measured rather than pending. Two consecutive `until` values — the claim time plus 24 h — sit 24.00 h apart with three seconds of drift (2026-12-11T01:32:35.223Z, then 2026-12-12T01:32:38.568Z), so the desktop claims at 09:32:3x Beijing every morning and the gap between the window opening and that claim is about three seconds. A run at 09:58 found it already used, as every earlier one did. The plugin's reader is not what loses that race, and nothing here can win it.
- The release step now closes the issues it answers. The client gate's 403 and 429 have been rewritten into the plugin's own sentences since before this version was prepared, and #9 and #10 stayed open waiting for it: a fix that shipped while its issue is open reads as a bug that is still there.
- The release step's verification command is written down with its one warning explained. `sha256sum -c SHA256SUMS` prints "1 line is improperly formatted" because the first line is the source fingerprint, not a checksum — and it does that even if the line is prefixed with `#`, which was tried and measured: GNU `sha256sum` and BSD `shasum` both read a comment as malformed. All five digests verify, the exit code is 0, and the warning is the line the release compares.
- The sign-in path's read half is now measured, not only stubbed: the vendor answered `POST /v1/wechat/login/qrcode` with a 32-character scene and a QR image on WeChat's own host, and the status poll answered `waiting` — the shapes the page's readers expect. The same run settled a documented unknown: drawing a second code does not invalidate the first, which still answers `waiting` seconds later. The page continues to drop a replaced scene's answer, because that guard is about showing the right code, not about the vendor forgetting the old one.
- A weekly workflow runs the catalog check, so vendor drift is found by a schedule rather than during a release. It is not part of the push CI on purpose: the suite is offline, and a job that goes red when a third party is down teaches people to ignore red. `catalog.mjs --check` needed no change to make this possible — it only needed to stop asking for a sign-in it never required.
- The fallback catalog carries the vendor's `gemini-4-neon`, added upstream within an hour of the previous generation. `scripts/catalog.mjs` said so on its own — a 401/403-free, token-free `--check` that read 23 records against the bundled 22 — which is the first time that gate has caught drift instead of a bug in itself.
- `README.md` is a landing page again. The proxy's packaging table, its temp directory on each platform, what the sweep can prove, how the binary is found and why the darwin builds are not signed moved to `CONTRIBUTING.md`, where the manual belongs; the README keeps five lines saying what the proxy is and links to the rest. The three references that pointed at the old section now point there, with absolute URLs so they also work on npm. 222 lines to 166.
- `README.md` said the provider carries 20 models. It carries whatever the vendor serves, and that has moved twice since (23, then 21); the sentence now says so instead of naming a number that goes stale.
- A cancelled CI job left the branch green. GitHub lets a run end `cancelled` with the other jobs successful, and nothing read that outcome: run 46588909791 is a real example (test (20) cancelled, nine green), main carries no required-status checks, and the workflow had no summary. A `conclusion` job with `if: always()` now reads every job's result and fails on anything that is neither success nor an intentional skip. It is also the one check a branch rule can require.
- `CODAR_PROXY_BIN` may now name a JS file: it runs under this runtime, because Windows cannot spawn a `.mjs` at all. That is what the plugin's own tests and the Windows CI check name — the real proxy is a native binary, so nothing changes in production.
- Windows in the ordinary case has a per-user temp; a service whose `TEMP` is unset falls back to the shared `%windir%\temp`, where the ready file names the socket and (in tcp mode) the token. The private directory is made under `%LOCALAPPDATA%\codar-plugin` in that case, per user by construction, falling back to `%USERPROFILE%\AppData\Local`, and refusing to start when the only directory left is the shared `%windir%\temp`.
- The usage and check-in hooks now take a `signal` wherever the caller passes one (today's host passes none to `checkin`) and pass it into every read: a card magpie has given up on stops instead of reading for its own eight seconds.
- The models hook read the vendor's catalog on every call, and the host calls it whenever it draws the provider list: every settings open and every model picker waited on a round trip, up to the 8-second bound when the vendor was slow. The list is now held per account for five minutes (a model is added to that catalog every few weeks), a failed read never fills the hold, and `testables.resetCatalogCache()` clears it — hanging off `testables` rather than being exported, because the host runs every exported function as a hook.
- The plugin declares no concurrency limit. magpie reads a number a plugin states (the auth hook's `maxConcurrency`, else `package.json`'s) as a per-account or per-key queue, and nothing stated is no limit at all (`internal/provider/concurrency.go`: 0 takes no slot and never waits). The vendor's `concurrent_limit_exceeded` was met once (measured 2026-10-27, a fourth request at once answered 429), and that reading cannot tell whether the vendor counts per model or per account; either way an account-wide 3 risked throttling idle models beside the busy one. The declaration is gone from both places, the catalog's `max_concurrency` is no longer read for one, and the vendor's 429 reaches magpie as the vendor's own refusal; a person who knows their account can set a queue in the provider settings, as most of the other community plugins already do.
- The plugin no longer asks magpie to renew sign-ins twelve hours ahead of their exp: the `refreshLead` declaration is gone and the host's own lead (five minutes) applies. Twelve hours was a schedule nothing measured, and had the vendor's renewal not carried the token's exp forward, magpie would have renewed on every request through the sign-in's last twelve hours. Renewal still goes through `POST /v1/token/refresh` before the exp, and the vendor's 401 still marks the account expired instead of retrying it. `rotating` stays undeclared too: the host reads it as a refresh token spent once, and this vendor has no separate refresh token — the same bearer token renews itself — while whether a renewal refuses the old token has not been measured.
- README states the darwin builds' signing limit (a managed Mac can refuse them and the plugin falls back without saying so) and links CONTRIBUTING by absolute URL, where npm's page showed a relative link to a file the package does not ship.
- The sign-in page's last screen is one centred block now: a 46px round mark with a soft halo and a check that draws itself in (a red cross for a sign-in the vendor will not finish), the 20px/600 heading, the sentence in ink, a muted hint and a small “凭证只保存在本机” pill, all centred on the card's scale; with reduced motion the finished frame is shown instead.

### Removed

- An npm cache directory had been committed to the repository. A command whose `~` never expanded left `~/.npm` (three debug logs and a 488 KB cache object) in the working tree on 2026-11-29, and a `git add -A` swept it into `1478be2`. Nothing referenced it; it is gone, and `/~` is ignored so the next typo cannot land there.

### Fixed

- The stand-in proxies the tests write never watched stdin, so every run left one behind: twenty-five were still alive on this machine on 2026-12-11, the oldest four days old, each holding two sockets whose peer was gone. The real proxy stops when its stdin closes, and the transport spawns it with a pipe for exactly that reason, so the stand-ins now keep the same contract — and a test spawns one, closes its stdin and fails if it is still running. Measured both ways: one leftover per run without the drain, none with it.
- That same stand-in is the shape of the macOS `bun` job that was cancelled on 2026-12-10: a process that outlives its runner keeps the runner's event loop alive, which is why a suite whose tests all passed sat still for thirteen minutes. The new test fails in 10 s instead of hanging, and kills what it started.
- `AGENTS.md` said a change to any `.go` file, "even its tests", makes `node scripts/build-native.mjs --check` fail. It does not: `_test.go` is not compiled in, and the freshness check has excluded it on purpose since it was written. Measured both ways on 2026-12-10 — touching `main.go` exits 1, restoring its mtime exits 0, and `main_test.go` sat newer than every binary with `--check` green. A trap note that is wrong is worse than none: the next person reads it, edits a test, sees green, and concludes the gate is broken.
- `cmd/codar-proxy/main_test.go` was not gofmt-formatted — its imports were pasted one out of order — and nothing in the repository looked: `go vet` and `go test` are both happy with it, and `gofmt -l` exits 0 whether or not it lists a file, so the usual shape of the command could not fail. The file is formatted, and the Go job now requires an empty list before it runs the suite.
- The budget rule is a test now, not a habit. Bun's 5-second default means a test with no budget of its own can kill the child it is waiting on; the style suite walks every test that spawns a process and refuses one whose declared time is not larger than the child's. It found two more: a pair at `60_000` waiting on a child allowed `60_000`, where the parent's own overhead was enough to spend the budget first. Both are `120_000` now.
- A release-preflight test no longer fails under load with the opposite of its own meaning. The child it spawns is allowed 15 seconds, but the test itself carried no budget, and Bun's default is 5 seconds per test — so on a loaded machine the child was killed at `SIGTERM`, and the failure read as "the preflight did not finish on its own". The same chain finishes in 480 ms idle. The test now allows 60 seconds, above the child's own clock, and the comment says why the number is what it is.
- An early renewal is no longer a failure. `/v1/token/refresh` answers `400 "Token is not close to expiration"` for a token that has not neared its expiry — measured with the real credential on 2026-12-07. Nothing failed and nothing rotated, so the hook now hands the same token back instead of throwing; before, a host that asked early showed the vendor's English refusal as if the sign-in had broken.
- `node scripts/catalog.mjs --check` now runs on a fresh clone. The endpoint it reads is public — measured again today: 200 without a token — but the script refused to start without a Codar config, so the release gate that could not run in CI also could not run on a checkout. The config is now an optional upgrade: read anonymously when it is absent or carries no token, and ask for a sign-in only when the vendor actually refuses an anonymous read.
- The chat path now says the account restriction in the card's words. A real chat request answered `403 {"detail":{"code":"account_restricted"}}` while the check-in card said "账号 API 访问受限（account_restricted），请联系科搭支持" in five places and the model test handed over the vendor's English. One constant now speaks for both roads, and an answer that names both gates reads as the restriction — its fix is support, not another client.
- Two tests that measure the request timeouts read them from the timers a global spy recorded; a socket another test left draining put its own number in the list first under a randomized order. They now read `testables.givenTimeouts`, the timeout this code handed each request, with a sequence number so a full ring buffer no longer reads as "nothing recorded".
- Starting the proxy kept the process alive. The child was unref'd, but the stderr pipe added for its failure line was not, and a readable stream with a live reader is a handle — so any short-lived consumer printed its result and then hung for as long as the proxy lived. `node scripts/catalog.mjs --check` was the one that mattered: the only gate CI cannot run printed "up to date" and never returned.
- A proxy that would not start said only that it would not start. The Go side's own reason — a listen failure, an unreadable ready, a bad address — went to a stderr nobody read, so the sentence a bug report quotes was the one with the diagnosis missing. stderr is kept now, one line, and the reason travels with it.
- The proxy answered 502 with `err.Error()`, which for a transport failure is Go's `*url.Error` and opens with the whole URL, query string included. Nothing secret is in a query today, but that sentence travels into the card; the inner error says the same thing without the address.
- The proxy bounded what it sent and not what it received: no cap on handlers running at once, and in unix mode the socket carries no request token, so one local process could hold every upstream slot until the deadline and the plugin's own requests queued behind it. Thirty-two in flight is the bound now, and past it the proxy refuses with 503 rather than queueing.
- Two tests measured the machine instead of the code when the suite ran in a random order: both spy on `setTimeout`, and a socket another test left draining had already scheduled one, which landed in the list first. The spies record only timers whose stack is this plugin's own — with the platform's separators, since a Windows runner spells those frames with backslashes.
- `chatFetch.said` is one slot, so with two chats in flight it named whichever finished last — and the request a person asks about is the one that failed. `chatFetch.transportOf(response)` answers per request; `said` still says what the most recent request used.
- The build record check compared the platform, toolchain and TLS defaults but not `CGO_ENABLED`, so an ambient `CGO_ENABLED=1` build — linked against the machine's libc, not the static binary the packages ship — passed every gate.

- Three tests measured the machine rather than the code. The slow-stream test sent a chunk every 120 ms against a 300 ms idle deadline — 2.5x of margin, which a loaded macOS runner spent on timer coalescing and failed as "no answer in time" on a stream that was never idle. It is 60 ms against 400 ms now (same 720 ms total, 6.7x of margin). Two ceilings that exist to reject a quadratic walk or a five-second wait were 200 ms and 2 s; they are 3 s and 30 s, which still tell those apart on any machine.
- A sign-in that succeeded could be undone on screen. The host closes the page once a sign-in finishes, a QR long-poll still in flight rejected, and `fail()` — which had no `finished` guard, unlike the `say()` beside it — flipped 登录成功 to 登录失败 with 「登录页面已失效，请重新发起登录」 while the token had already been saved. Reproduced in headless Chrome; nothing may write over a finished screen now, from any path.
- A QR redraw that failed while the person was on the SMS tab parked as the default "wait" kind, so coming back to the QR tab showed a dimmed code and a stale 「二维码已过期，正在刷新…」 with nothing clickable to recover. A failed draw is that side's last word now, which leaves the refresh button usable.
- The QR box was a fixed 236 px inside a card with 32 px padding, so a 320 px phone — the viewport the browser path exists for — clipped the code. Under 360 px the card's padding shrinks and the box follows the image's aspect ratio.
- The catalog cache promised least-recently-used and was not, twice: a refresh kept its insertion position (fixed), and a held read did not move the key to the end at all, so the account on screen was still the first evicted. Both are true LRU now, with a test that reads the key order through a suite-only getter.
- `guardedFetch` could still throw synchronously, against the contract written above it: guarding `take()` covered an untakeable Request but not the header validation that happens later. The function is `async` now, so every failure on any path is a rejection.
- On Windows the proxy's request target was built by joining a validated host onto an unvalidated path. The asterisk request-target (`GET *`, legal HTTP) parses to `Path "*"` and the join produced `https://api.kuaipaper.com*` — a name outside the allow-list, dialled anyway (reproduced against the shipped binary). A target whose path does not begin with `/` is refused.
- A ready file claiming `"transport": "tcp"` on POSIX reached `connect(NaN, path)` and threw out of the request instead of falling back; the transport is part of the ready's identity now.
- The tarball gate's "no builds in this tree" test failed for a developer who had run `native:pack`: it copies `native/` into a scratch tree and removed `native/bin` but not the staged `native/packages`, so the gate found packages to install. Both are removed now.
- On Windows only `%windir%\temp` counted as a shared temp directory; `%ProgramData%` and `C:\Users\Public` are recognised too, and anything under one of them is refused.

- On Windows, only `%windir%\temp` counted as a shared temp directory. A service whose `TEMP` pointed into `%ProgramData%` or `C:\Users\Public` kept its live tcp token in a directory every user can read, and `0600` is not an ACL there. All three roots are recognised now, and anything under one of them is refused; the ordinary per-user tree is unaffected.
- A chat refusal whose body could not be read was handed back with a locked stream. The gate check reads the body once to decide, and the native transport cancels an answer past its cap instead of buffering it — so the host then could not read the refusal at all. It answers with the vendor's status and a sentence saying the answer was unreadable.
- A program on the same machine could finish a sign-in as itself. The listener accepted a POST with no `Origin` at all, so the 128-bit path token was the only gate — and that token is in the URL the host opens, which puts it in the opener's argv, readable by another user on a shared machine. A program that read it could `POST /send` with its own phone, `POST /verify`, and hand the host its own account: the victim's magpie then bills that account and the attacker can read the prompts. A POST must now name this page's origin; a page load still does not send one, and does not need to (2026-12-05 security review).
- A phone number the page had been given could reach the card. `clean` only knew the body of the request that failed, and `/status` carries `{scene, tab}`, so a QR failure quoting the number typed for the SMS side walked past it — reproduced against a listener wired as the plugin wires it. The page now remembers what it was given and cuts it from every sentence it lets out, whatever route it came by.
- Three check-in catch paths cut with `auth?.key`. A saved sign-in is usually `type:"oauth"`, where the token is `access` and `key` is empty, so the known-key cut silently degraded to shape rules only; they read the token the way `tokenOf` does now. The one sign-in failure built without a scrubber (`无法打开登录页：…`) goes through one too.
- The claim reader and the balance readers answered the same business code differently. `refusalWithin` ignores a stated `0` by design (the catalog and the check-in use it as their success word), so `freeModelOf` served `{code:200, data:{code:0, status:"available"}}` as a campaign while `pointsOf` refused it — and a claim made on that answer spent a write. The claim reader applies its endpoint's own rule now (2026-12-05 code review).
- The fallback's own deadline never released the caller's abort listener: it aborted and ended the body but left `settled` false, so a listener and its closure stayed on the caller's signal for as long as that signal lived, one per timed-out request. `guardedFetch` could also throw synchronously out of `take()` — an already-used `Request` body, a header the runtime rejects — against its own stated contract to reject.
- The catalog cache said it evicted least-recently-used and evicted in insertion order: `Map.set` on a key already present keeps its position, so the catalog just refreshed for the account on screen was still first out.
- `chatFetch.said` never said `"proxy"`. After one fallback every later proxied request still reported the old `fetch (why)`, in the one place a silent transport switch is observable, so a report about a refusal would have named the wrong transport.
- A check-in writes once per account at a time: `POST /v1/daily-sign` is not idempotent and the host asks from more than one surface, so two callers each posted, the vendor granted each, and both cards reported the whole balance delta as their own credit — two claims shown for one day.
- A cancelled or timed-out check-in whose POST was already sent says the result is unknown instead of "failed": the day is spent either way, and the card said it had not landed.
- A points balance is read as a whole number: a float that reached the card was a different field read as a balance.
- The stale-directory sweep no longer runs before the spawn. It is a synchronous `readdir` of the whole temp root — measured 81,375 entries and 383-560 ms on an ordinary machine — and it ran *inside* the five-second ready deadline, so on a machine with a busy temp directory the proxy never came up and every request silently used the plain fetch. Measured start: 6,351 ms (failed) before, 48-52 ms after.
- A start that times out on a ready file naming some other start says so, instead of "did not start in time": after an upgrade the previous version's platform package can still be what resolves, and the only symptom was a five-second pause before the fallback.
- A unix socket path past the 104/108-byte limit is now reported as such. The proxy exited before listening and the plugin waited out the whole deadline, so a long `TMPDIR` cost the transport with nothing to report.
- `scrubShapes` gives `cutKey` the same 8 KiB window the shape rules use, plus room for the key's own encoded forms: an 8 MiB answer was walked in full for a line the card cuts to 400 characters.
- The check-in's success-word regex is compiled once instead of on every answer.
- The proxy forwards only GET, HEAD and POST: every other verb reached a vendor with the user's Authorization attached, and the proxy is not a general client for whoever reaches its socket. Request bodies are capped at 32 MiB, connections at 32 per host.
- The proxy pins `MinVersion: TLS 1.2` instead of following whatever floor the toolchain defaults to, writes its ready file through a temp name and a rename (a polling reader could open a half-written one), drains in-flight answers for five seconds instead of cutting them, and no longer puts a refused redirect's target — with its query — into the error text it hands the plugin.
- A home directory the OS refuses to answer (`ENAMETOOLONG`, `ENOBUFS`) is now a path, not a thrown SystemError out of the sign-in hook.
- `config` hands the config object back as well as editing it: a host that reads the hook's answer instead of its own object was handed `undefined`. The write is skipped on a frozen or sealed config instead of throwing out of startup.
- `chat.headers` survives a sealed (not frozen) output bag: the assignment threw inside another provider's request path, and the host only logs that.
- A check-in whose answer the body could not parse throws into an answer ("签到失败") instead of out of the hook: the host logged it and the person saw nothing.
- The catalog hold is bounded: it is keyed by the credential, and a long-lived process renewing its token kept one list per generation.
- Two documentation facts that had drifted from the code and the registry, found by checking every claim the docs make rather than only the ones a test can reach: the proxy's TLS floor is TLS 1.2 now, not "left to net/http"; and the v0.2.2 note said its tag was withdrawn when the tag is still on `origin` and names a commit (`58e6ce8`) other than the published tarball's `gitHead` (`6b22cc7`).
- The CHANGELOG check found one thing itself when it was first written: it read `.git` with `readFileSync`, which throws on a directory, so "not a repository" was returned for every normal checkout and the whole check was a no-op. Reading tags is now gated on `.git` being a directory or a worktree pointer file, and both directions are mutation-checked — a wrong date, and a tag with no section.
- The desktop this proxy imitates was re-read, because the notes named a version two releases old. `latest-mac.yml` on the vendor's stable channel says the current Codar desktop is **0.3.21** (2026-11-27), while every comment here had been written against **0.3.13** (2026-11-14). The two things the design actually rests on were checked in the 0.3.21 packages: its macOS sidecar is still `go1.24.3` (CGO off, `-trimpath`, no `DefaultGODEBUG`), and its Windows sidecar is still `go1.26.7` with `DefaultGODEBUG` **byte-identical** to the one these builds carry (`tlssecpmlkem=0` among them). So the fingerprint claim still holds — but nothing here would have noticed a 0.4.x that switched to Go 1.27, and that is what makes the re-read worth recording, not the matching toolchains.
- The catalog check is now the first step of the release sequence, and a test keeps every script wired. `scripts/catalog.mjs --check` was the one gate nothing ran automatically — CI has no vendor token, and `prepublishOnly` cannot ask the network — so the file it guards fell behind unnoticed (see the next entry). It is now step one of `CONTRIBUTING.md`'s release block, with a note saying why it is there and that exit 2 means "ask again", and the `scripts/` paragraph names where each of the seven is reached from. The test `every script is wired into something that runs it` fails on a script that package.json, a workflow and CONTRIBUTING all fail to name, so the next tool added cannot start out unreachable — it skips in the packed artifact, where the wiring files are not shipped.
- The committed catalog was four records behind the vendor. `node scripts/catalog.mjs --check` said so and exited 1: `gemini-4-argon`'s context window is 524288 in the vendor's answer and 1048576 in the file, and `gemini-4-carbon`, `gemini-4-hydrogen` and `qwen4-max` are new. Regenerated (23 models). This is the fallback a person gets when the live read fails, so the doubled context was the one that could hurt: it would have let a request claim twice the window the model actually has. The check needs the desktop's own token, and `~/.codar/config.json`'s has expired — the generator was pointed at a scratch `CODAR_HOME` holding the token magpie keeps instead.
- A check-in shared by two callers could be cancelled by whichever one arrived first. The shared run was handed the first caller's args, so its signal aborted the POST every waiter was sharing — both were told the result was unknown — while a joiner's own cancel was ignored. The entry now carries a controller of its own and counts its waiters: the write stops when the last one leaves, so a lone caller's cancel still cancels (the behaviour a test already pinned) and a pair no longer dies with one of them.
- A renewal is shared per token. The host calls the `refresh` hook from whatever request found the token due, and two can arrive together — a chat request and the card's own usage read. Whether this vendor retires a token as it renews it was never measured (the code says so); if it does, the second call presented one already dead, read 401, and the host marked the account signed out while the first call's token sat in its hand. One entry per token in a map, kept until it settles, makes both callers share the answer — and a failure is shared too, so a joiner is never left waiting, while the next renewal is a new request rather than a replay of the old error. Two tests: one POST for a concurrent pair, and a failed pair followed by a successful retry.
- The multi-megabyte cleaner test asserted a stopwatch. Its 500 ms budget went red on a machine at load average 240 while nothing was wrong: the cleaners had become far faster than the stall the test guards, so all that was left was timing with no margin. The budget is three seconds now and the shapes include one at four times the input cap — which the pre-fix code walked in eight — so the test still fails on the defect it was written for (checked by removing the prefix cut) and no longer fails on a busy machine.
- The formatting tests had no deadline of their own. Bun's default is five seconds and Node's is none, and those tests wait on the disk rather than on logic: on a machine under load the JS pass took 5.3 s and Bun failed a test about newlines, on a file whose newlines were correct (2026-12-04, load average 240). They now read each file once instead of once per rule, and carry an explicit thirty-second deadline — long enough that only a broken rule fails them, and the same on both runtimes.
- The bundled catalog had drifted from the vendor's. Its `/v1/codar/models` is public — it answers 200 without a token — and on 2026-12-04 it served 21 models against the 23 this file was written with: `gemini-4-argon` and `gemini-4-argon-official` are gone. Hours later it served 22, `glm-5.4` added. `scripts/catalog.mjs --check` is the first step of a release, so both drifts would have stopped one. Regenerated twice through the script itself; the check reports 22 and is green. The vendor moves this list more often than a release cadence, which is why the plugin reads it live and treats the file as a fallback.
- The chat path rewrote the vendor's client gate only on 403. The vendor also quotes it on 429 — "This login credential is restricted to Codar. Repeated requests from other clients are rate limited." — and a model test then failed every model with the raw sentence (issue #10). Both statuses now answer with the card's sentence and keep the vendor's own status code; an ordinary 429 still passes through untouched.
- The chat path handed the vendor's client gate to the host as it came. A model test read "403 · This login credential is restricted to Codar. Use an API key for other clients." — a sentence that names a broken sign-in or a dead token to anyone who does not know the vendor's wording — while the usage card answered the same refusal with CLIENT_GATED. A 403 whose body states the gate now answers with the card's sentence and keeps the vendor's status code; every other answer keeps its bytes, and a streamed answer is not read (issue #9, reported against 0.3.4 on Windows).
- The fallback's deadline and cancel ended the body only through the runtime. An abort has to travel fetch into the piped stream, and that propagation is not the same on every version: the macOS CI job's run of the new stall test read for three seconds after a 300 ms deadline, while the same code ended it in 400 ms here (2026-12-03). The bound is this wrapper's own promise, so it is now kept here — the timer and the caller's cancel error the body directly, as well as aborting the request.
- The browser tests could leave the suite hanging. `close()` killed Chrome's main process, and a SIGKILL reaches that process alone: its helpers survived re-parented to 1, still holding the stderr pipe they inherited, and node waits on that pipe forever — measured here as a run whose twelve tests had all passed and which never exited (2026-12-03). Chrome is spawned in its own process group now, the group is what gets killed, and the pipe is dropped either way. A clean run leaves no helper and no profile directory behind.
- A token quoted back in character references was not cut. The password path folds these since the review above; the window rules that scrub a token read the text as it is, so `&#115;&#104;…` — a credential stated without being spelled — went to the card intact on every path that scrubs a token (check-in, usage, refresh, the sign-in page's client). The fold now lives in the scrubber, so one change covers all of them, and a percent copy is cut too.
- A refusal that stated no token said only that. Where the vendor's answer carries no code this reader counts (0 is a success word in much of its API), the card read "登录响应里没有令牌" — the symptom, not the reason the vendor gave. The refusal's own sentence is what it says now, and the generic line stays for an answer that says nothing.
- Three security-relevant limits had no test behind them, found by mutation: changing the runtime transport to `redirect: "follow"` (which would send the credential off-origin with every rule test green), lowering the provider transport's TLS floor to 1.0 (the other TLS tests drive the proxy's own listener, not the hop that carries the credential), and deleting the fallback's byte cap. Each now has a test that fails on the mutation: the first pins the manual redirect mode on the Request this module writes, the second asserts the floor and drives a TLS 1.0-only handshake through the provider transport, the third reads past the cap and expects `answer_too_large`.
- The test named "never the password" only drove the success path, so deleting the failure line's scrubbing left it green. It now also refuses a sign-in whose sentence quotes the password.
- A vendor refusal that spells the password in character references reached the card. The sign-in line is scrubbed by value, so a quoted password is cut — but `&#115;&#104;…` contains no substring that matches, and the whole thing was both shown and kept by the host. Found by an independent review (Codex) that reproduced `Password rejected &#115;…`; `foldedText`/`hidesSecret` now fold numeric character references and percent escapes before asking whether the sentence states either secret, and a sentence that does is replaced rather than shown. Four spellings tested.
- A poll for a QR code the page had replaced could still finish the sign-in. The listener refuses to *send* a stale poll, but one already in flight was not re-checked when its answer came back, so a success for the replaced code — another sign-in's token — was handed over by wait(). Also found by the Codex review, reproduced end to end; the scene is re-checked after the await now, and the answer is dropped.
- The fallback transport released both of its bounds with the head. A body that stalled after its headers was read with no deadline at all, and a caller's cancel after the head reached nothing (the proxy path has always re-armed its idle bound per byte). Both now cover the body: the deadline is idle and re-armed on every chunk, so a long stream is not cut for being long while silence still ends it.
- A refusal stated under `error.code` or `detail.code` was read differently from one under `code`. `pointsOf`/`agentPointsOf` took the status from the envelope's own code, so a dead sign-in behind `{code:200, error:{code:401}}` was thrown as 200, the usage hook's signedOut() never saw it, and magpie was never told the account had expired; `catalogOf` and `runningActivities` served that refusal's stale payload as a model list and as running campaigns, while `freeModelOf` answered null for the identical body. All four now share the refusal walk.
- `CONTRIBUTING.md` now carries the re-read procedure, because the 0.3.13→0.3.21 gap was not a code defect: the comments were true when written and no step in this repo asks anyone to check again. The section has the four commands that read a sidecar out of the vendor's packages, the three things that must match (both toolchains, Windows' `DefaultGODEBUG`, the provider client's shape), the one that need not (`GOEXPERIMENT=none`, with the measurement that says so), and what to change when a read disagrees.
- `GOEXPERIMENT=none` was checked against the ClientHello rather than assumed. Experiments are not part of the sidecar's own build, so whether this flag changes the fingerprint was an open question. Captured the ClientHello from a go1.24.3 build with and without it: same version, same 13 cipher suites, same nine extensions in the same order, and every static extension byte-identical — only the client random and `key_share`, random by design, differ. The flag stays, now with a measurement behind it.
- The macOS sidecar is `GOARCH=amd64` even inside the "universal" package, so Apple Silicon runs it under Rosetta while this project ships a native arm64 build. Documented rather than changed: Go's TLS is pure Go, so the architecture reaches no byte of the handshake.
- CI now tests the Bun magpie actually runs. Both `setup-bun` steps pinned 1.4.4 while magpie's own download had moved to 1.4.5 (`~/.cache/magpie/bun/state.json`, 2026-12-01) — the same "tested version is not the shipped version" drift that let the Node 20 job fail unnoticed. The suite passes on 1.4.5 (579 pass), and the plugin's `auth.usage` was run there against the real account. README's "measured on Bun 1.4.4" says when it was measured and that 1.4.5 passes too.
- A pass over what CI actually runs, not just what its job names say: the `tarball` gate's own bun/npm install checks did run (`linux-x64` installed and started with both); its packed suite's install test skips on purpose to avoid a nested install; the Windows tarball step's missing-Bun skip is covered by the separate `bun (windows-latest)` job; `release-digest` is tag-only. The only job that was not testing what it claimed was `test (20)` — see below.
- The Node 20 job never finished. `test (20)` had been cancelled in every CI run: the page tests threw `WebSocket is not defined` — a global only from Node 21, while `engines` says `>=20` — from inside `launch()`, after Chrome had been spawned and before it could be killed. Six orphaned browsers then held the process open until the job's 15-minute limit. The tests now skip with that reason when the runtime has no global `WebSocket`, and `launch()` kills Chrome and its profile if anything throws before it returns. Node 20 passes the suite for the first time (579 pass, 6 skipped); 22 and 24 still pass all 585.
- The sign-in page's escaping is tested with the markup it must not pass. Deleting `esc` altogether — the one function between a caller's copy, the vendor's own sentences and the phone it echoes back — left the suite green (found by mutation, 2026-12-01). The page is now served with a `<script>` in its title and an attribute-breaking phone number, and both must arrive escaped.
- The proxy's directory cleanup is tested for what it must *not* delete. Extracting `removeReadyAndOwnDir` and asking it: a `codar-plugin-*` directory goes with its ready file; a caller's own directory stays; a name that merely contains the prefix stays; and a non-empty plugin directory stays. Deleting "whatever holds the ready file" once removed a caller's directory, and deleting the prefix rule left `go test` green (found by mutation, 2026-12-01).
- The page's QR rule is now tested by calling it, not by looking for it. The check asserted that the script *contains* `safeQr` and `data:image`, and stayed green with the function's body replaced by `return String(u)` — the guard the test named was free to disappear. The function is lifted out of the page's own script and called with nine addresses, and the mutation that removes it now fails by name.
- The suite's own portability: Bun's runner gives a test 5 seconds unless it is told otherwise, and eleven tests that spawn a process blew through it. They carry an explicit timeout now, the way the rest of the file already did.
- The packed artifact runs all six test files: `test/token-rules.test.mjs` and `test/signinpage-ui.test.mjs` were left out of `files`, so 24 tests never ran from the packed artifact the gate calls "the suite". The gate now copies the checkout's `test/` into the unpacked package instead of shipping it (2026-12-17), so the six files run there and the published package carries neither.
- A send-code answer the vendor accepted is no longer read as a refusal when its success wrapper carries no inner code: `codeOf(undefined)` is `NaN` and `NaN ?? x` is still `NaN`, so `{code:200, data:{}}` started neither the countdown nor the "sent" state while the SMS had gone out.
- The password sign-in takes the host's `signal`: it was the one entry that dropped it, so a cancelled sign-in kept the login POST (a socket through the native proxy) until its own timeout and could still answer success.
- The native transport's fallback keeps the same two bounds as the proxy: the no-answer deadline and the stream's byte ceiling. A platform without a binary used to have neither.
- A page that closes (TTL or cancellation) clears the token it had not handed over and drops the connections already reading: a callback arriving after the TTL used to take a token for a sign-in nobody was waiting for.
- The loader refuses a token past its own exp, as every other entry already did, so chat fails as "sign in again" rather than upstream.
- `tokenOf` falls back to `refresh` when `access` is an empty string, instead of handing the host an empty key.
- A username claim is returned cleaned: a NUL, a zero-width space or a bidi override passed the cleaned test and came back raw, so two names could share one cache key.
- `landed()` reads the digest the registry states (the array it was reading carried only names), prints why a mismatch refused, and `native-packages` warns when no local digest could be taken instead of comparing nothing silently.
- The platform-package check requires the LICENSE the manifest states, wherever staging sits: a temporary staging tree resolved `../../LICENSE` to `/tmp` and skipped the check.
- A version published half way can be finished by re-running `--publish`: a package the registry already holds with this build's digest is skipped, one it holds with another digest stops the run before anything is uploaded (npm cannot replace it), and the run ends by confirming all five are there with these bytes. The preflight used to refuse the whole version on the first package it found.
- `native-packages --stage` writes the five packages and stops, so a CI job that checks the staged set builds it first: the tarball job's new `--check` step ran on a checkout with no staging tree and called every package "broken: no package.json".
- The main-package check refuses every `files` spelling npm packs the builds from — `native/packages`, `native/bin-win`, a glob inside them, the whole `native` tree — and reads the object form of `bundleDependencies`.
- A sign-in page open on one side no longer has its state overwritten by the other side's poll: each side writes its own slot and only the current side is shown, so a QR poll answering behind the SMS tab cannot replace the sentence under a code being typed, and a QR failure that arrives while the SMS form is open waits for the QR tab instead of ending the sign-in.
- Closing the captcha box, or a widget that fails after it loaded, leaves 「发送验证码」 usable and the cooldown unspent; a failed load says what happened and that the person can retry (the page used to keep the button disabled until it was closed).
- A check-in callback now takes the signal the host gives `callback(code, { signal })`: cancelling the callback closes the page, and its listener and vendor poll stop with it. The plugin waited on the `authorize` signal, which a callback cancellation never aborts.
- A QR image that fails to load says so and how to recover, and a code that then loads clears the sentence instead of leaving a blank square under 「请使用微信扫码」.
- 「签到成功」 cannot be shown on a failed card: a refusal that carries a success sentence beside its code showed that sentence over an outcome of failed.
- A send-code answer the vendor refused inside a 200 (`success:false`, or a business code under `data`) is a failed send: the page used to start its countdown over a code that never went out, with no way to try again inside the minute. A QR answer refused the same way is not a scene the page draws, and the vendor's own sentence is what the page shows.
- A catalog cached for one credential is not reused for another of the same account: a replacement token the vendor had stopped accepting kept answering the model list for five minutes, skipping the read that would have said so.
- `build-native --check` refuses an unusable build without `--strict` too: the bare spelling printed five missing targets and exited 0, and the documented gate spelling is one dropped flag away (2026-11-27 review).
- The main-package manifest check reads every `files` spelling npm packs the builds from — `./native/bin`, `native/bin/**`, `native/**`, `native` — instead of the exact string alone.
- Each platform package carries the LICENSE its manifest states: `files` names it, staging copies it, and `--check` refuses a package without one.
- The tarball CI job installs the Go toolchain it needs for `--buildinfo` instead of asking the runner image for one.
- `check-packed-install` stages the platform packages from `bin` every time instead of trusting a directory an earlier run left, compares the installed proxy's `-version` against this tree's exact fingerprint rather than the shape of one, and the tarball gate no longer passes its own `CODAR_NATIVE_OUT` into the packed suite (a documented release hook that made a correct tree fail).
- Staged builds left unreclaimed in `%TEMP%`: an empty `codar-plugin-*` directory has no pid to prove dead, so nothing ever collected it (35 in 26 hours on one machine). One older than a day is now removed — longer than any suspended start, shorter than forever.
- The shared free-model claim no longer carries the first caller's cancellation signal, so a check-in the host abandons cannot take the claim away from one that is still live; a card whose catalog has no account name is no longer cached under a shared slot.
- A build now carries a fingerprint of the exact sources it was made from (`-ldflags -X`), and the strict check refuses one that carries another tree's: `cp` refreshes the mtime the clock rule read, so a stale binary copied from this same repository passed shape, size, machine and freshness and could have been published. `--buildinfo` (`go version -m`) additionally refuses a file that is not this repo's `cmd/codar-proxy` at all, and a machine without Go gets exit 2 instead of a silent pass; both run in `prepublishOnly` and in the native CI job.
- A publish that failed asked nothing before stopping: npm can report an error while the registry took the version, and the packument lags the write. The five-package loop now asks the registry again (a few times, with a pause) and only stops when the version really is not there — a partial release no longer has to be re-cut at a new version for a version that is already up.
- The Windows ready check accepted one spelling of loopback (`127.0.0.1:<port>`) and any five digits as a port; it now accepts both loopback spellings the proxy can report and a port in range, so a listener on another interface or at `:0` is still no listener of this start's.
- A proxy start generated its tcp token in argv only when `-token` was empty, and nothing ever passed one — a flag whose only effect was to put a credential where another process of the same user can read it on Linux (`/proc/pid/cmdline`). The flag is gone; the token is always generated.
- The install path was checked nowhere on Windows: the suite's packed-install test is skipped there (npm is a `.cmd` shim, and that check's own local registry cannot be reached through it). `scripts/check-packed-install.mjs` installs the two packed tarballs with npm into a scratch project, opens the installed plugin's own `binaryPath()`, and runs the proxy's `-version`; the Windows CI job runs it against the native job's artifact, kept out of `native/bin` so the gate's registry-based check still skips as before.
- The two codex reviews of this batch (2026-11-27) found five things the first pass had wrong, all fixed:
- The second review pass (2026-11-27, both reviewers) found five more, all fixed:
- Three polish items from the review round: the check-in result and the card's own row both say 「今天已领」 (they said 「今天已领过」 and 「今天已领」 in the same window); a claim whose point reads both failed says so in its message («点数变动未读到») instead of letting magpie draw the missing number as "+0"; and `magpie#7953` asks the host to pass `{ signal }` to `auth.checkin` as it already does to `auth.usage`: the plugin searches every argument for one, so a host that passes it anywhere is obeyed, and the issue is only that today's host passes none.
- The native CI job reads each build's own Go record (`--buildinfo`) where the builds are made, not only in the tarball job that packs the artifact two jobs later.
- The sign-in page's QR routes answer at the listener now: one vendor call per route at a time and a total for the listener's life. The SMS side kept its own cooldown and submit budget; a script that found the page's loopback URL could hold the vendor's long-polls open and churn its code endpoint, the account's sign-in in the middle. The page's own pace (it waits for every answer) never meets either bound.
- A proxy start sweeps the temp directories earlier deaths left behind, and it deletes only what it can PROVE dead: the ready file records the proxy's pid, and a directory under our prefix, older than five minutes, this user's own where the runtime has an owner check, whose recorded process is gone is dropped. The pid is the only thing that can prove it — a proxy whose Unix accept queue is full answers ECONNREFUSED exactly as a dead socket does (measured 2026-11-23 on macOS), and a paused one answers nothing, so no connect can tell a wedged live proxy from a dead one — and only the kernel's own ESRCH counts as gone (a permission or error answer proves nothing). The ready is opened once and both its shape and its bytes come from that one descriptor, the path's own inode must be the descriptor's (the check that holds on Windows, where Node exposes no `O_NOFOLLOW` and the open follows a link silently), `O_NOFOLLOW`/`O_NONBLOCK` are used where the OS has them, so a same-user plant cannot swap a symlink in between the check and the read (nor block the sweep with a FIFO), and a size or write time that changes across the read is kept rather than judged; the pid must be the decimal string the proxy writes, an integer above 1 (a JSON number, a boolean or float that `Number` would coerce, a hex or space-padded spelling: none is a pid this sweep acts on). The directory removed is re-checked by device and inode after the proof, so a directory swapped in under the name is not the one that goes; and because ESRCH only speaks for the PID namespace it was asked in, the proxy marks that namespace in the ready file (on Linux, where /proc shows it) and a mark the sweep cannot match is kept — a temp root shared across containers no longer lets one host sweep another namespace's live proxy, while an unmarked ready (macOS, Windows, an older build) is judged by its pid alone; a ready without a pid (an older build), an unreadable or FIFO or oversized ready, and a directory with no ready at all (a start between mkdtemp and its ready write) are all kept: the sweep never deletes what it could not judge, and one manual clean-up covers the older builds' shells. A start also names its own fresh directory, so not even a clock jump can make it its own victim.
- Every day-wording check reads the card-sized prefix, as the failure scan already did: already-claimed, the first-word order, this attempt's success, and the two deny rules (`claimDenied`, `successDenied`) that were the last whole-string passes. A multi-megabyte vendor message cost about a second per match inside the hook every plugin shares.
- The release's staging step replaces each platform package directory whole. A staging area that outlived an earlier release shipped its stale files beside the new build: npm packs what is in the directory, not what the copy just wrote.
- `build-native --check --strict` refuses a build older than the proxy's own source. The gate read headers, sizes and modes only, so on 2026-11-23 a release line holding binaries built two days before the source they named would have passed it; the source's newest `.go` mtime is now part of the check, and the message says to rebuild. A source tree that cannot be read fails the check too — the gate must not wave a build through when it cannot date anything against it.
- The fallback fetch refuses a redirect that writes a port in its authority, as the Go proxy always has. Its rule compared parsed origins, and `https://host:443` parses into the originless one, so the fallback followed a hop the proxy would have returned as the answer.
- A restricted account reads as restricted whatever the gateway's case: `ACCOUNT_RESTRICTED` used to fall through the strict lowercase compare — on the check-in, both balance readers, and the wrapper walks — to a generic failure, or to the sibling word's expiry, and the card sent the user to a re-login that does not answer a restriction. The word now compares as `client_not_supported`'s already did (case-insensitive, trimmed), and the expiry words keep their own rule at the same latitude.
- The fallback fetch stops at the hop the Go proxy stops at (four), not one past it — the module exists to answer what the proxy would.
- The packaging CLI answers a start it cannot run (a package.json that is not JSON) with its own one line and exit 1, as the build script does, instead of Node's raw stack.
- A balance read whose envelope named the account restriction (or the client gate) with an inner `401` under its `data` was read as the 401: the card said 「登录已过期」 and marked the account signed out, sending the user to a re-login that cannot fix a restriction. The chain's restriction, then the gate, now speak before a deeper node's expiry — the order the check-in path already kept and this file's own note promised.
- A plain-http chat base (a user's own gateway on a loopback port) was handed to fetch with the caller's redirect mode intact, so a redirect off that origin could carry the account's key to another host. The proxy's rule now holds http too: a hop only on the request's own origin and port, a cross-origin redirect returned as the answer it is.
- The packed-install check's two installs each carry caches of their own, so nothing an earlier call downloaded is reachable from the next, and its fixture packages no longer accumulate in the developer's cache: bun's held 505 entries (282 MB) from these runs (measured 2026-11-25). It also counts only a package a manager actually unpacked (the directory carries a manifest), never a bare placeholder under an optional package's name — the offered-nothing case read one as an install twice under load on 2026-11-24/25, and the failing assertion now prints the whole report.
- Wall-clock-sensitive tests in `test/native.test.mjs` name a sixty-second cap rather than bun's five-second default, which a busy machine tripped: the two packed-tarball gate cases and the streamed-refusal read did, and eight more join them — the proxy's starts (replace-after-death, retry-after-pause, both failure messages), the per-process directory and platform-package checks, the vendor-host check, and the packaging CLI's one-line test, which copies the 59 MB native tree.
- A proxy start accepted a ready file that named any socket in its private directory, then only its pid: a same-user process could write one after the spawn carrying the real child's pid and a link to its own listener, and take the account's `Authorization`. The ready must name exactly the socket this start asked the proxy to bind, and carry the pid the spawn gave it.
- A scan status the vendor answered with its 404 ("this code is gone") finished the sign-in when the body beside it still carried a stale `data.status:"SUCCESS"` and a token: the expiry was computed and then read after the success branch, so the page closed on a token for a QR code the vendor had already closed. The 404 is now the answer it is, read before the success word (found by the 2026-11-26 pre-release review; a test pins the body).
- A check-in answer whose envelope said 401 (an expired sign-in) was settled as a claim when a `data`-wrapped `already_claimed` stood beside or under it: the day's own word was read before the chain's expiry, so the card said 「今天已领过」 over an account that cannot claim or chat, and no re-login was asked for. An expiry anywhere in the wrapper chain now outranks the day's word — the order the balance reads already kept — while a plain `{code:200, data:{code:"already_claimed"}}` is still the day claimed.
- The fallback fetch followed every 3xx with a Location, where the Go proxy (net/http's own redirect set) follows only 301, 302, 303, 307 and 308: a 300 or a 304 was turned into another request the proxy would have handed back as the answer. The fallback now follows exactly that set.
- The IP-check handover is gone with the page that used it: nothing names an account in a sentence from a refusal any more, and no temp token is held between sign-ins (see Security).
- The sign-in page now sends `frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'` and `Referrer-Policy: no-referrer`: on an origin whose path is a capability, a hostile frame, a re-based `<base>` or a Referer leaving with the token are closed. `script-src`/`connect-src` are still absent on purpose — the vendor's captcha loads its own resources, and a policy guessed without a live widget would break the SMS path.
- The app's config was read as `stat` then `readFileSync` by path, so a same-user process could swap `~/.codar/config.json` for a FIFO between the two calls and block the one host process every plugin shares, for ever. It is read through one descriptor now (`O_RDONLY|O_NONBLOCK`, `fstat` decides regular-file and size, then the bytes), with `O_NOFOLLOW` deliberately left out so a person who keeps the config behind a link still reads it. The size and write time must be unchanged after the read — a file truncated mid-read hands back a prefix that can still parse as JSON with a token in it — and a socket, whose `open()` answers a platform errno instead of bytes, is the same "not a regular file" answer as a FIFO.
- A gateway that answers `{code:200, error:{code:401}, data:{token}}` — the refusal in a field beside the envelope — was read as no refusal at all: the login handed its token to magpie, a free-model claim was recorded as landed, and a check-in's 400 carrying `error.code:401` settled the day. The refusal walk now reads the numeric status in `code`, `error.code` and `detail.code` per wrapper, and its 404 for the QR expiry likewise.
- A check-in whose sentence named `account_restricted` beside a 401 asked for a re-login that cannot fix a restricted account; the sentence is read before the expiry now. A restriction named in `detail`/`error` beside a business word in `code` is a restriction again, not the day claimed.
- A QR sign-in that returned a token with no account name anywhere finished the page and then failed every card read with 「令牌里没有账号名」; a `done` now requires the name, from the answer or from the token's own claim.
- A refusal carrying a success sentence beside its code can no longer draw 「签到成功」 over a failed outcome (see Fixed, below).
- The config read retries once before reporting a rewrite race: Codar renews its token by rewriting that file, which is exactly when a card is likely to read it.
- A short read of the config (the descriptor stated a size the bytes did not fill) was handed on as a document; it is the same "read it again" answer as a rewrite race. And a permission answer from `open()` (a link to a file this process may not read) is no longer reported as "not a regular file": the two fixes are different ones.
- `native-packages --check` (the command CONTRIBUTING says to run before tagging) reported a complete staged set over builds it never looked at; it gates the five builds like staging does now. `--publish` spawns `npm.cmd` through a shell on Windows, where a bare spawn cannot find it and the first package failed with no name in the message.
- The tarball gate and the publish loop pass one quoted command string through the shell, so Node 24's DEP0190 no longer fires on Windows (a `--throw-deprecation` environment would have aborted the gate).
- A wrapper that names a restriction beside a business word (`{data:{code:"already_claimed", detail:{code:"account_restricted"}}}`) was read as the day already claimed, and the card said 「今天已领过」 over a refused account: a word-code read tried in the 2026-11-26 review walked each wrapper from its own `code` first, losing the `detail`/`error` field the answer put the restriction in. The order is the one the rest of the file keeps again — a refusal outranks the business word — and the walk that made a deep `{code:"ok"}` read as a refusal is gone with it.
- The sweep judged a directory dead and then removed it by name, so a same-user process could swap a dead shell in for the proof and the live proxy's directory back afterwards, and have the live one deleted. It judges the directory again under the name about to be removed; Node has no rmdir-by-fd, so the window narrows rather than closes (a process able to do this can already delete either directory itself).
- The tarball gate probed for `npm` with a bare `execFileSync` and installed with a bare `spawn`: npm is `npm.cmd` on Windows, so a machine with npm and without Bun read as "neither on PATH", and with Bun present npm was silently dropped from the two managers the check exists to try. Both go through the file's own shell-aware `run`/`spawn` now.
- `native-packages --publish` staged whatever sat in the build directory: the strict build check (headers, bits, freshness) was only ever run by `npm publish`'s `prepublishOnly`, after the five platform packages — which npm cannot overwrite — had already gone up. The five builds are gated before anything is staged or published.
- `README.md` now records what the sign-in page's loopback link can drive (treat it as a password), that the SMS tab runs the vendor's own `ct4.js` inside the page without an integrity hash and with only the four CSP directives that depend on nothing the widget loads (script-src/connect-src need a live widget to check against), and that Windows' "0700/0600" are the read-only bit, with `%TEMP%` doing the real isolation.
- A short credential — a six-digit SMS code, a nine-character password — had its encoded spellings left readable: every encoded-run rule looks for sixteen characters or more, so `验证码 MjQ2ODAy 已失效` reached the page and the card intact. The exact base64, base64url and hex forms of a KNOWN key are now cut at any length (a run that spells this key cannot be anything else), while the sentence around them keeps its words.
- A free-model activity reporting `remaining_quota: -1` (the vendor's "no number" sentinel) drew 「还剩 -1」 and 「已用 501 / 500」; a negative remaining is read as unpriced, so the row says the total it can state instead.
- The proxy start — the ready's descriptor rules, its address check, the pid comparison, and the tcp transport Windows uses — had no check on Windows at all: the suite skips every test that starts a proxy there. A standalone `node scripts/check-proxy-start.mjs` drives the real start path with a fixture proxy that binds the way each platform's Go build does, and the Windows CI job runs it.

### Security

- The catalog workflow pins its actions to commits like the rest of the CI. It was added with floating `@v4` tags, and a tag is a promise the upstream can rewrite — a compromised action repository is how a workflow ends up running someone else's code with this repository's token. A test now holds every `uses:` in `.github/workflows` to a 40-character sha, so the next workflow cannot repeat it.
- The source fingerprint covers every file the compiler can read under `native/cmd` (assembly, `.syso`, an embedded asset), not only `.go`: any of those changes the binary without changing a line of Go.
- The toolchain's source is pinned and recorded: `GOPROXY` and `GOSUMDB` are the public defaults unless `CODAR_GOPROXY`/`CODAR_GOSUMDB` name others, `GOPRIVATE`/`GONOSUMDB`/`GOINSECURE` are cleared (each is a way to skip the checksum database), and `builds.json` now records which proxy served the toolchain — a private proxy could otherwise serve another toolchain under the pinned version's name, and nothing said so.
- Builds no longer inherit the releaser's go env file: `GOFLAGS: ""` was treated by `cmd/go` as *unset*, so a `go env -w GOFLAGS=-overlay=…` still applied and a program compiled from other sources kept this tree's marker, its valid build record and a matching `builds.json` (reproduced end to end with Go 1.24.3). `GOENV=off` and `GOWORK=off` are what actually take the environment out of the build.
- The source fingerprint includes `native/go.mod` (and `go.sum` when present): the module line is embedded in the binary's own build record, so two trees that differed only there shared a fingerprint and produced different binaries.
- `node scripts/release-digest.mjs` prints the source fingerprint and the five binary digests. The tag-triggered CI job and the releasing machine run the same script, so a release can compare its local `SHA256SUMS` with the one CI made from the same source and toolchains — the check that stands in for `npm publish --provenance`, which a private repository on a free plan cannot use.
- Pushing a `v*` tag now runs CI at all: before this, the commit a release names was never a commit CI had seen.
- The `macos` job installs and starts the darwin platform package for the runner's own architecture, so a darwin build is executed somewhere other than the releasing laptop.
- The manifest now compares the toolchain and GODEBUG defaults it records, not only each file's digest and platform: a manifest moved from another target's build named this file with the right platform and the wrong toolchain and nothing said so.
- `native-packages --check` reads each staged binary's own header: without the build directory in hand, existence, size and mode accepted a linux ELF under a darwin package.
- A vendor's failure about the QR code replaces a held "请使用微信扫码" instead of being dropped: a poll that landed after the person switched to the SMS form parked that sentence in the QR tab's slot, so the real answer had nowhere to go and the tab came back showing a scan prompt for a code that had failed.
- The native transport's own refusals reach the card as words: its no-answer deadline is «请求超时» (it used to arrive as "codar-proxy: no answer in time"), its byte ceiling keeps its own sentence and code, and a proxy's plain-text answer (a 502 saying `codar-proxy: host not allowed`) is no longer thrown away for a bare «HTTP 502».
- A platform package that installed without its binary says which path is missing; a name `CODAR_PROXY_BIN` points at that is not there keeps the "no platform package for this machine" answer, which is the one a person can act on.
- The packed-install check starts the installed proxy, not only `-version`: it waits for the ready file, sends a request without the token, with a wrong token and to a host the proxy does not carry, and requires each refusal. On Windows this is the only place the real win32 binary is ever started — the suite's own proxy there is a JS fixture, so the tcp branch, the ready file and the token comparison were checked nowhere.
- A Windows start whose private directory would be the shared `%windir%\temp` (a service with neither `TEMP` nor `LOCALAPPDATA`) is refused: the ready file there names the live tcp token, `0600` is not an ACL on Windows, and another user could borrow the proxy for the vendor's TLS shape while it runs. The request falls back to the plain fetch, as it already did when no private directory could be made.
- A ready file must echo the nonce this start handed its child. The pid was the only tie between a ready and its spawn, and on Windows the port is the OS's choice: a same-user process could write a ready carrying the real child's pid and a loopback port of its own, which `sendVia` would then send the account's Authorization to.
- Builds pin their environment: the go env file is disabled (`GOENV=off`), and `GOPROXY`/`GOSUMDB` are the public defaults unless `CODAR_GOPROXY`/`CODAR_GOSUMDB` name others — an empty `GOFLAGS` alone does not clear it (it can carry `-overlay`, compiling a file other than the one the fingerprint names), the amd64 baseline is `GOAMD64=v1` and arm64 is `v8.0`, and `--buildinfo` refuses an amd64 binary built for a newer baseline.
- A refreshed QR code no longer lets the old code's late answer finish the sign-in: the listener remembers the scene it is showing, and a poll for a replaced one answers "waiting" without spending the vendor's budget or settling the page. The page's own generation counter only ever protected its rendering, not the token the host saves — a late "done" for the account the person left behind would have been stored under the new sign-in's slot (2026-11-28 review).
- A renewal must answer with this account's token: the old token's name is read before the call and compared with the renewed one's, so a vendor (or a proxy) answering with another account's token is refused instead of merged back into the slot that asked.
- Plain `http` is refused for any host but this machine's loopback: the guard's comment always said "a local gateway on a loopback port", the code did not check, and a chat base typed as `http://<somewhere else>` sent the account's token or the user's API key in the clear. Loopback keeps the origin rule it had.
- The IP-check temp token is no longer materialised on the thrown refusal: the check is finished in Codar's own app, so keeping the credential on the error body only waited for the next caller to serialise it.
- The one-second cache of a key's derived views keeps a digest of the key, not the key itself: it is module state that outlives the request, and the credential has no reason to.
- `native-packages --publish` now compares the tarball the registry holds with the one it meant to upload: a publish whose client reports an error asks the registry again, and the digest under that version must be this build's (`npm pack --dry-run --json`'s integrity). A registry that took something else under the version cannot be corrected — npm refuses to overwrite it — and the loop stops with what it found instead of "published".
- **The IP-check handover is gone.** One module-level handover served every account, so with two magpie accounts on one machine B's refused password sign-in left its temp token behind, A's 「科搭OAuth登录」 page took it, and the host — which saves under the account whose callback asked — stored B's token under A (verified on both 0.1.4824 and 0.1.4940). No plugin-side guard can close that: both hosts call `authorize(inputs, { signal })` and keep the account slot to themselves, so a page cannot prove which account it belongs to. The vendor's SMS check is now finished in Codar's own app, and the password refusal says so and asks the person to sign in again — the temp token is kept nowhere, and there is no state to spend.
- A sign-in or renewal whose token has no account claim is refused where it is read, not saved: the card reads the name from the token's own claims, so a `username` echoed beside it (or the name the person typed) only moved the failure to the next read, after the working credential was dropped. The same rule covers the password, SMS, QR and renewal entrances.
- **The fingerprint could be appended to any build, and every gate believed it.** `codar-proxy-source:<hash>` is a string the linker writes, so a file from other sources with that string added passed `--check --strict` and `--buildinfo`; the review of 2026-11-27 published a chain doing it (six kilobytes of magic bytes and a marker also passed `native-packages`, which never asked for a build record at all). The build now writes `native/bin/builds.json` — the sha256 of each file it produced, with its platform, toolchain and TLS defaults — and `--buildinfo` and the publish step compare against it: an appended marker changes the digest, and the release door itself reads `go version -m`, so a file that is not a Go program, or was built for another platform or by another Go, is refused before anything is uploaded.
- `--buildinfo` now reads the record it already had: `build GOOS`, `GOARCH`, the toolchain's version and `DefaultGODEBUG`, each against its target. A linux build copied under five names passed before; so did one made by the developer's go1.27 rather than the pinned 1.24.3/1.26.7.
- A chat request that says `{"stream": false}` in its body is answered as an ordinary JSON answer again: `chatFetch` passed `stream: true` for everything but an explicit out-of-band `false`, so the buffered reply was handed over as a stream and its `text()`/`json()` — which the host calls on an ordinary answer — threw "the answer was streamed". The body decides when the caller did not.
- The Go proxy refuses a redirect whose Location names a user (`https://someone@vendor/…`), as the JS fallback's `hopOf` already did: the host comparison ignores userinfo, so such a Location passed every other check.
- A failed renewal hands the host a cut sentence instead of the error that carried the vendor's parsed answer: an `ApiError` keeps that answer on an enumerable `body`, and a refusal echoing the token into a field put the credential where the sentence's cutting could not reach.
- The sign-in page cuts what it already knows out of a sentence before showing it — the number it sent and the code it was given — where the shape rules alone could not see them. The verify side also cuts both secrets before its single 400-code-point truncation instead of truncating between them.
- A short key (a name, a two-character password) is cut on whole tokens only: an account called "cat" turned 「catalog service unavailable」 into 「…alog service unavailable」.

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
