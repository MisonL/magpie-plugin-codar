// signinpage.mjs is the browser page the 「科搭OAuth登录」 sign-in runs on.
//
// One entry point, two ways to sign in, the same two the vendor's own login
// dialog offers as tabs (扫码登录 / 手机号登录, measured on the web app
// 2026-11-13): the person switches between them on the page instead of
// choosing between buttons in magpie's list.
//
//   - SMS. The vendor's SMS code cannot be asked for by a program: POST
//     /v1/verification-code refuses a request without a solved Aliyun captcha
//     (measured 2026-11-11: {"code":400,"message":"请完成人机验证"}), and that
//     captcha is a challenge a person completes in a browser. The vendor's own
//     web app renders it with its own captchaId, loaded from its own ct4.js —
//     and that widget also runs on a page of ours (verified: a 127.0.0.1 page
//     inits it, shows the box, and getValidate() answers lot_number,
//     captcha_output, pass_token and gen_time).
//   - QR. POST /v1/wechat/login/qrcode answers {scene, qr_url} (no credential),
//     and the page polls POST /v1/wechat/login/status {scene} every two to three seconds
//     until the vendor says the sign-in is done, the code expired, the code was
//     scanned, or the account needs something first.
//
// Either way this module serves the page on 127.0.0.1, keeps the token it gets
// in memory, and hands it back to the caller. Every vendor call is made here,
// not by the page, so the sign-in leaves through the plugin's own transport and
// the token never reaches the page at all.
//
// The listener is bound to 127.0.0.1 and every request must carry the random
// path token, so another process on the machine cannot read the state, and a
// page elsewhere cannot post to it. It answers for ttlMs at most and is closed
// by the caller when the sign-in ends either way.

import { randomBytes } from "node:crypto"
import { createServer } from "node:http"

import { cut, sceneOf, scrubShapes } from "./internal.mjs"

// MAX_BODY bounds one request from the page: the four captcha fields and a
// phone or code, or a scene, nothing more. A body past it is refused before it
// is read.
const MAX_BODY = 16 * 1024

// POLL_MS is how often the page asks this listener about a QR code, which is
// the vendor web app's own cadence (2000–3000 ms between status calls).
const POLL_MS = 2500

// DEFAULT_CAPTCHA_ID is the captchaId the vendor's own web app uses for its
// login page (index-iVWJypgu.js: `gS="bb7f810ecc9f6d21dcf72bcae120c8c5"`).
// It is the vendor's, not ours: the page asks the vendor's own widget.
export const DEFAULT_CAPTCHA_ID = "bb7f810ecc9f6d21dcf72bcae120c8c5"

// BODY_MS bounds one request body. The page writes tens of bytes, so a body
// that has not finished in this long is not one: a client that sends its
// headers and stops held the promise open until the runtime's own request
// timeout — five minutes of a socket and a pending handler per connection, with
// nothing saying why (measured 2026-12-16: a POST naming Content-Length and
// sending half the body answered nothing for as long as it was watched).
const BODY_MS = 15000
const readJson = (req, bodyMs = BODY_MS) =>
  new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    let timer = null
    const done = (fn, v) => {
      if (timer) clearTimeout(timer)
      timer = null
      fn(v)
    }
    // No destroy here: the reply has to reach the client, and destroying the
    // request first turns the answer into a reset (measured: the client saw
    // nothing at all). The response closes the connection.
    timer = setTimeout(() => reject(Object.assign(new Error("a body that never finished"), { code: "slow_body" })), bodyMs)
    let over = false
    req.on("data", (c) => {
      size += c.length
      if (over || size > MAX_BODY) {
        // The body is refused, not the connection: destroying the request here
        // turned the 413 into an ECONNRESET the page could only read as "a
        // reset" (measured 2026-12-19: a 20 KB POST answered ECONNRESET and no
        // body). Keep draining so the answer can be written, and reject once.
        if (!over) {
          over = true
          chunks.length = 0
          done(reject, Object.assign(new Error("body too large"), { code: "too_large" }))
          req.resume()
        }
        return
      }
      chunks.push(c)
    })
    req.on("end", () => {
      try {
        done(resolve, JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"))
      } catch {
        done(reject, Object.assign(new Error("not json"), { code: "bad_json" }))
      }
    })
    req.on("error", (e) => done(reject, e))
  })

const send = (res, status, body, type = "application/json; charset=utf-8") => {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    // The four directives that depend on nothing the page loads: it is never
    // framed, its relative URLs cannot be re-based, its form is submitted by
    // script (nothing navigates), and it embeds no object. They close the
    // clickjacking and base-tag holes on an origin whose path is a capability.
    // script-src/connect-src/img-src are deliberately absent — the vendor's
    // captcha loads its own resources, and a policy guessed without them would
    // break the SMS path (README, "Where the sign-in page's link…").
    "Content-Security-Policy": "frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
    // the path token is the page's capability: a Referer carrying it must never
    // leave this origin, and the vendor's script makes requests of its own
    "Referrer-Policy": "no-referrer",
    // frame-ancestors covers every browser that reads CSP; this is for one
    // that does not (2026-11-29 review)
    "X-Frame-Options": "DENY",
  })
  res.end(body)
}

// sameOrigin and isJson are the listener's own origin check. The path token is
// the real secret; these stop a browser that knows it from being pointed here
// from somewhere else. DNS rebinding is the concrete case: evil.com resolves to
// 127.0.0.1 and the request arrives with Host: evil.com. A text/plain POST is
// the other: a simple request no preflight stands before, so the JSON content
// type is required too.
const isJson = (req) => /^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))

const sameOrigin = (req, bound) => {
  // Nothing legitimate can arrive before the listener knows its own address:
  // the URL the host opens is built from `bound`, and it is only handed out
  // once the listen callback has set it. So an unbound request is refused
  // rather than waved through — the old `return true` was a window (small, but
  // a window) in which Host and Origin were not checked at all.
  if (!bound) return false
  if (req.headers.host !== bound) return false
  const origin = req.headers.origin
  const mine = `http://${bound}`
  if (origin) return origin === mine
  // A POST must name this origin. What this guards is the browser: a page on
  // another site, or a name that resolves to 127.0.0.1, cannot drive /send and
  // /verify without naming this origin, and every browser sends the header on
  // a non-GET request (checked 2026-12-05) — including this page's own fetch,
  // so the rule costs the page nothing.
  //
  // What it does not guard, and no header can: a program on this machine that
  // already knows the path token can send whatever Origin it likes. The URL
  // travels to the browser in the opener's command line, so on a machine where
  // other users can read process arguments the token is exposed there; the
  // remaining gates against such a program are the loopback bind, the token's
  // entropy and TTL, and the vendor's own captcha and SMS code, which arrive on
  // the person's phone and not on this machine. SECURITY.md states the threat
  // model this sits in (2026-12-20 review, correcting an older comment that
  // claimed the header was the defence against reading argv).
  return req.method !== "POST"
}

// esc is copy interpolated into the page, as text or into an attribute. Most of
// it is this plugin's own words, but the IP-check step's hint names the
// account, and that name comes from the vendor's refusal body (or from what the
// person typed into the password prompt). Pasted in as HTML, a vendor echo
// would run as markup on an origin that holds this sign-in's path token: the
// CSP this listener sends (see send) names no script-src on purpose — the
// vendor's captcha loads its own resources — so it does not stop an injected
// script, and every POST to the listener names that path.
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])

// SIGN, FINISH and MISFIT are the three marks the page shows in place of an
// image: strokes drawn in the page's own colours, not the vendor's logo, which
// is not this page's to use.
const STROKE = `fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"`

const SIGN = `<svg viewBox="0 0 32 32" width="15" height="15" aria-hidden="true">
  <circle cx="16" cy="16" r="4.6" ${STROKE} stroke-width="2.4"/>
  <path d="M9.2 22.8a9.6 9.6 0 0 1 0-13.6M22.8 9.2a9.6 9.6 0 0 1 0 13.6" ${STROKE}/>
  <circle cx="16" cy="16" r="1.6" fill="currentColor"/>
</svg>`

const FINISH = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
  <path d="M5.5 12.5l4.3 4.3 8.7-9.1" ${STROKE} stroke-width="2.4" stroke-linejoin="round"/>
</svg>`

const MISFIT = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
  <path d="M7 7l10 10M17 7L7 17" ${STROKE} stroke-width="2.4"/>
</svg>`

// js is one literal for the page script. A bare identifier would be spliced in
// as a variable name — `captchaId: ${captchaId}` read the page's own (missing)
// `captchaId` and handed the vendor's widget an undefined one — so the value is
// quoted as a string, and a closing script tag in it could not end the block
// early.
const js = (v) => JSON.stringify(String(v)).replace(/</g, "\\u003c")
const num = (v, byDefault) => JSON.stringify(Number.isFinite(Number(v)) ? Number(v) : byDefault)

// The page is drawn in the design language of the Codar client's own login
// dialog and the official site, read off both with computed styles
// (2026-11-13): the client's white dialog on rgb(34,34,34) text in PingFang
// SC, its tabs with an indigo (rgb(99,102,241)) active tab, its 12px rounded
// fields on rgb(245,246,247) with rgb(223,226,232) borders and its focused
// field ringed in the indigo at 10% alpha; the site's near-black primary
// button (rgb(17,19,24), white label, 8px radius) and soft indigo glow
// (rgba(83,72,223,…)). The identity mark is this plugin's own — not the
// vendor's logo, which is not this page's to use.
const STYLE = `
  :root {
    --ink: #222222; --muted: #6b7280; --line: #dfe2e8; --field: #f5f6f7;
    --accent: #6366f1; --accent-soft: rgba(99, 102, 241, .1);
    --primary: #111318; --ok: #107c65; --err: #d92d20;
    --ok-deep: #0b5a4a; --err-deep: #9b1c15;
    --glow: rgba(83, 72, 223, .28) 0 16px 38px;
  }
  * { box-sizing: border-box }
  [hidden] { display: none !important }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px;
    background: radial-gradient(1200px 600px at 50% -10%, #eef0ff 0%, #f7f8fa 45%, #f2f3f5 100%);
    color: var(--ink);
    font: 14px/1.6 "PingFang SC", "PingFang TC", "PingFang HK", -apple-system, "system-ui", "Segoe UI", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  main {
    width: 100%; max-width: 400px; padding: 32px 32px 28px; background: #fff;
    border: 1px solid rgba(17, 24, 39, .06); border-radius: 16px; box-shadow: var(--glow);
  }
  .brand { display: flex; align-items: center; gap: 10px; margin-bottom: 22px }
  .mark {
    width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center;
    background: linear-gradient(140deg, #1b1e2e 0%, #3b3f8f 70%, #6366f1 100%); color: #fff;
    box-shadow: 0 4px 12px rgba(59, 63, 143, .28);
  }
  .brand strong { font-size: 15px; font-weight: 600; letter-spacing: .2px }
  .brand span { color: var(--muted); font-size: 12px; margin-left: 2px }
  h1 { font-size: 20px; line-height: 1.4; margin: 0 0 6px; font-weight: 600 }
  p.hint { color: var(--muted); margin: 0 0 18px; font-size: 13px }
  .tabs { display: flex; gap: 24px; border-bottom: 1px solid var(--line); margin: 0 0 20px }
  .tabs button {
    position: relative; padding: 8px 0 10px; font: inherit; font-size: 14px; color: var(--ink);
    background: none; border: 0; cursor: pointer;
  }
  .tabs button[aria-selected="true"] { color: var(--accent); font-weight: 500 }
  .tabs button:focus-visible { outline: 0; box-shadow: 0 0 0 3px var(--accent-soft); border-radius: 6px }
  .tabs button[aria-selected="true"]::after {
    content: ""; position: absolute; left: 50%; bottom: -1px; width: 20px; height: 2px;
    margin-left: -10px; border-radius: 2px; background: var(--accent);
  }
  .panel { animation: rise .22s ease-out both }
  @keyframes rise { from { opacity: 0; transform: translateY(4px) } to { opacity: 1; transform: none } }
  @media (prefers-reduced-motion: reduce) { .panel, .qr img { animation: none; transition: none } }
  label { display: block; font-size: 12px; color: var(--muted); margin: 14px 0 6px }
  input {
    width: 100%; padding: 10px 12px; font: inherit; color: var(--ink);
    background: var(--field); border: 1px solid var(--line); border-radius: 8px; transition: border-color .15s, box-shadow .15s;
  }
  input::placeholder { color: #9ca3af }
  input:focus { outline: 0; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); background: #fff }
  input[readonly] { color: var(--muted) }
  button.action {
    font: inherit; font-size: 14px; padding: 0 18px; height: 40px; border-radius: 8px; cursor: pointer;
    border: 1px solid var(--line); background: rgba(255, 255, 255, .72); color: var(--ink); white-space: nowrap;
    transition: background .15s, border-color .15s, opacity .15s;
  }
  button.action:hover:not(:disabled) { border-color: #c9cdd6 }
  button.action.primary { width: 100%; background: var(--primary); border-color: var(--primary); color: #fff }
  button.action.primary:hover:not(:disabled) { background: #24272f }
  button.action:disabled { opacity: .45; cursor: default }
  .row { display: flex; gap: 8px; align-items: stretch; margin-top: 16px }
  .row input { flex: 1 }
  #status { margin-top: 16px; min-height: 20px; font-size: 13px; color: var(--muted) }
  #status.err { color: var(--err) }
  #status.ok { color: var(--ok) }
  #cap { margin-top: 12px }
  .qr { position: relative; width: 236px; margin: 4px auto 0; padding: 8px; border: 1px solid var(--line); border-radius: 12px; background: #fff; text-align: center }
  .qr img { width: 220px; height: 220px; display: block; image-rendering: pixelated; transition: opacity .25s, filter .25s }
  .qr.fresh { color: var(--muted); font-size: 13px; display: flex; align-items: center; justify-content: center; width: 236px; height: 236px }
  .qr.veil img { opacity: .16; filter: blur(2px) }
  .qr .veil-text {
    display: none; position: absolute; inset: 8px; grid-template-rows: 1fr auto 1fr; text-align: center;
    color: var(--ink); font-size: 13px;
  }
  .qr.veil .veil-text { display: grid }
  /* A 320 px phone leaves less than 300 px inside the card's padding. The
    fixed 236 px box overflowed there, and the code's edges were cut off —
    a QR that cannot be scanned (2026-12-05 host review). The image keeps
    its aspect ratio at whatever width fits; the box follows it. */
  @media (max-width: 360px) {
    main { padding: 20px 16px }
    .qr, .qr.fresh { width: 100%; max-width: 236px; height: auto }
    .qr.fresh { aspect-ratio: 1 }
    .qr img { width: 100%; height: auto; aspect-ratio: 1 }
  }
  .qr.veil.again .veil-text { cursor: pointer }
  .qr .veil-text span { grid-row: 2; justify-self: center; padding: 6px 12px; border-radius: 8px; background: rgba(255, 255, 255, .9); box-shadow: 0 1px 4px rgba(17, 24, 39, .06) }
  .wechat { margin: 14px 0 0; text-align: center; color: var(--muted); font-size: 13px }
  form hr { border: 0; border-top: 1px solid var(--line); margin: 18px 0 0 }
  footer { margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--line); color: var(--muted); font-size: 12px; display: flex; justify-content: space-between; gap: 12px }
  /* The end screen is the card's last panel, not a separate screen: the brand
  row and the footer stay and the sign-in's form makes way for it. It is the
  card's one centred layout — a finished sign-in has nothing left to fill in,
  so the mark, the heading and the sentence read as one block — on the form's
  own scale: a 46px round mark with a soft halo, the 20px/600 heading,
  a 14px sentence in ink, a 13px muted hint and a quiet status pill.
  On success the check draws itself in; with reduced motion the finished
  frame is shown instead. */
  main.ended > h1, main.ended > p.hint { display: none }
  .end { display: grid; justify-items: center; text-align: center; isolation: isolate; animation: rise .24s ease-out both }
  .end:focus { outline: 0 }
  .end .mark { position: relative; width: 46px; height: 46px; border-radius: 50%; margin: 6px 0 18px }
  .end .mark::after { content: ""; position: absolute; inset: -11px; z-index: -1; border-radius: 50%; opacity: .7; transform: scale(1.05); pointer-events: none; animation: halo 1.7s ease-out both }
  .end .mark.ok { background: linear-gradient(140deg, var(--ok-deep) 0%, var(--ok) 100%); box-shadow: 0 6px 18px rgba(16,124,101, .3) }
  .end .mark.ok::after { background: radial-gradient(circle, rgba(16,124,101, .2) 0%, rgba(16,124,101,0) 70%) }
  .end .mark.ok svg path { stroke-dasharray: 20; animation: tick .5s .15s ease-out both }
  .end .mark.bad { background: linear-gradient(140deg, var(--err-deep) 0%, var(--err) 100%); box-shadow: 0 6px 18px rgba(217,45,32, .26) }
  .end .mark.bad::after { background: radial-gradient(circle, rgba(217,45,32, .16) 0%, rgba(217,45,32,0) 70%) }
  .end h2 { font-size: 20px; line-height: 1.4; margin: 0 0 8px; font-weight: 600 }
  .end p { margin: 0 0 6px; overflow-wrap: anywhere }
  .end p.hint { color: var(--muted); font-size: 13px; margin: 0 }
  .end .tag { margin-top: 18px; display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px; border-radius: 999px; font-size: 12px; color: var(--ok); background: rgba(16,124,101, .08) }
  .end .tag i { width: 6px; height: 6px; border-radius: 50%; background: currentColor }
  @keyframes tick { from { stroke-dashoffset: 20 } to { stroke-dashoffset: 0 } }
  @keyframes halo { from { transform: scale(.55); opacity: 0 } 45% { opacity: 1 } to { transform: scale(1.05); opacity: .7 } }
  @media (prefers-reduced-motion: reduce) { .end, .end .mark::after, .end .mark.ok svg path { animation: none } }
`

// PAGE is the page's markup and script. `mode` is "tabs" (the sign-in, two
// tabs) or "verify" — the vendor's IP-check form, which nothing in production
// opens any more (index.mjs never passes `verify`; the page's own driven tests
// use it to exercise /send and /verify without a password). `phone` is a
// number the vendor already showed; `hint` names the account. The page asks
// this listener for everything and never sees the token: the last thing it
// shows is that the sign-in finished.
const PAGE = ({ path, captchaId, pollMs, mode, title, hint, button, phone }) => `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${esc(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
  <div class="brand"><div class="mark">${SIGN}</div><strong>科搭 Codar</strong><span>· magpie</span></div>
  <h1>${esc(title)}</h1>
  <p class="hint">${esc(hint)}</p>
${
  mode === "verify"
    ? `  <form id="sms">
    <label for="phone">手机号</label>
    <input id="phone" inputmode="numeric" autocomplete="tel" placeholder="11 位手机号"${phone ? ` value="${esc(phone)}" readonly` : ""}>
    <div id="cap"></div>
    <div class="row"><button id="send" class="action" type="button">发送验证码</button></div>
    <label for="code">短信验证码</label>
    <input id="code" inputmode="numeric" autocomplete="one-time-code" placeholder="6 位验证码">
    <div class="row"><button id="go" class="action primary" type="submit">${esc(button)}</button></div>
  </form>`
    : `  <div class="tabs" role="tablist">
    <button type="button" role="tab" id="tab-scan" data-tab="scan" aria-selected="true" aria-controls="panel-scan" tabindex="0">扫码登录</button>
    <button type="button" role="tab" id="tab-sms" data-tab="sms" aria-selected="false" aria-controls="panel-sms" tabindex="-1">手机号登录</button>
  </div>
  <section class="panel" id="panel-scan" role="tabpanel" aria-labelledby="tab-scan">
    <div class="qr fresh" id="qr">正在获取二维码…<div class="veil-text"></div></div>
    <p class="wechat">请使用微信扫描二维码，并在手机上确认</p>
    <div class="row"><button id="refresh" class="action primary" type="button" disabled>刷新二维码</button></div>
  </section>
  <section class="panel" id="panel-sms" role="tabpanel" aria-labelledby="tab-sms" hidden>
    <form id="sms">
      <label for="phone">手机号</label>
      <input id="phone" inputmode="numeric" autocomplete="tel" placeholder="11 位手机号"${phone ? ` value="${esc(phone)}" readonly` : ""}>
      <div id="cap"></div>
      <div class="row"><button id="send" class="action" type="button">发送验证码</button></div>
      <label for="code">短信验证码</label>
      <input id="code" inputmode="numeric" autocomplete="one-time-code" placeholder="6 位验证码">
      <div class="row"><button id="go" class="action primary" type="submit">${esc(button)}</button></div>
    </form>
  </section>`
}
  <div id="status" role="status"></div>
  <div class="end" id="done" tabindex="-1" hidden>
    <div class="mark ok">${FINISH}</div>
    <h2>登录成功</h2>
    <p>科搭的登录状态已交给 magpie。</p>
    <p class="hint">可以关闭此页面，回到 magpie 继续。</p>
    <span class="tag"><i></i>凭证只保存在本机</span>
  </div>
  <div class="end" id="bad" tabindex="-1" hidden>
    <div class="mark bad">${MISFIT}</div>
    <h2>无法完成登录</h2>
    <p id="bad-why">科搭没有接受这次登录。</p>
    <p class="hint">可以关闭此页面，回到 magpie 重新发起登录。</p>
  </div>
  <footer><span>magpie 插件 · 本机临时页面</span><span>所有凭证只在本页所在的插件里</span></footer>
</main>
<script>
const PATH = ${js(path)}
const MODE = ${js(mode)}
const POLL = ${num(pollMs, 2500)}
const el = (id) => document.getElementById(id)
// current is the side of the page the person is on. The two ways in share one
// status line, and each keeps its own words in this map rather than in the DOM:
// a QR poll answering while the SMS form is being filled in wrote 「请使用微信
// 扫码」 over the line the person was reading, and a failure behind the SMS tab
// used to take the form down with it (2026-11-27 review). A side's answers are
// written into its own slot; only the current side's slot is shown.
let current = ${js(mode === "verify" ? "sms" : "scan")}
let finished = false
// say writes the status line. A page that has finished keeps "登录成功" as its
// last word: a poll that loses a race with the success must not replace it.
const say = (m, cls, side = current) => {
  if (finished) return
  statusOf[side] = { text: m, cls: cls || "" }
  if (side !== current) return
  const s = el("status")
  if (!s) return
  s.textContent = m
  s.className = cls || ""
}
// statusOf is one slot per side, and show holds the line the current side last
// said. The page starts on the QR tab, whose box says "正在获取二维码…" before
// the script has said anything.
let statusOf = { scan: { text: "正在获取二维码…", cls: "" }, sms: { text: "", cls: "" } }
const show = () => {
  const s = el("status")
  if (!s || finished) return
  const at = statusOf[current]
  s.textContent = at.text
  s.className = at.cls
}
// end is the page's last screen: the sign-in finished, or the vendor stated a
// state it will not finish. Either way the form goes away and nothing more is
// asked, so the person is left with one sentence and a way out.
const end = (id) => {
  finished = true
  document.querySelector("main").classList.add("ended")
  if (el("status")) el("status").hidden = true
  for (const t of document.querySelectorAll(".tabs, .panel, form")) t.hidden = true
  for (const b of document.querySelectorAll("button")) b.disabled = true
  if (el("done")) el("done").hidden = id !== "done"
  if (el("bad")) el("bad").hidden = id !== "bad"
  // The last screen is all that is left to read, and the form it replaced had
  // the keyboard: every button under it is disabled now, so the focus would
  // have nowhere to go. It is put on the panel, which carries its heading.
  const panel = el(id)
  if (panel) {
    panel.scrollIntoView?.({ block: "nearest" })
    try { panel.focus?.({ preventScroll: true }) } catch {}
  }
}
const done = () => end("done")
const fail = (m) => {
  // say() keeps "登录成功" as the last word once finished, but fail() wrote
  // #bad-why and called end("bad") directly — so a poll still in flight when
  // the host closed the page after a successful sign-in flipped the finished
  // screen to "登录失败", while the host had already saved the token.
  // Reproduced in headless Chrome: done=false just after close, true ~1.2 s
  // later with why=「登录页面已失效，请重新发起登录」 (2026-12-05 host review).
  // Nothing may write over a finished screen, from whichever path.
  if (finished) return
  say(m, "err")
  if (el("bad-why") && m) el("bad-why").textContent = m
  end("bad")
  // The listener owns the sign-in's last word, and a page that has stopped
  // asking owes it that word: the replaced-code road and the body-too-large
  // road ended the screen while wait() stayed open for the whole TTL, so magpie
  // reported 「登录已取消」 for a sign-in this page had already called failed
  // (2027-01-01 review, reproduced in headless Chrome: the page showed
  // 「二维码已被多次替换」 with state.stage still "waiting").
  post("/end", { why: m || "" }).catch(() => {})
}
// A listener that is gone stays gone: asking a closed port again only repeats
// the same failure, so the page says so once and ends.
const lost = (e) => {
  if (e && e.gone) fail(e.message)
}

// REQUEST_MS bounds the page's own wait. The long poll is the one call that
// is meant to sit for a while (35 s at the listener), so the bound is well
// past it; everything else answers in the time the vendor takes, and a call
// that never answers used to leave its screen frozen with the only control on
// it disabled (2026-12-13 review). It is not gone: the listener is alive, and
// the caller's own retry path puts the control back.
const REQUEST_MS = 45000
const post = async (p, body) => {
  let r
  try {
    r = await fetch(PATH + p, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(REQUEST_MS) : undefined,
    })
  } catch (e) {
    // the bound above, not a closed page: said as its own thing so a caller
    // re-enables what it disabled instead of ending the sign-in
    if (e && (e.name === "TimeoutError" || e.name === "AbortError")) throw new Error("页面等待超时，请重试")
    // No answer at all: the listener is closed, and every later call would
    // fail the same way. These two endings are what the page shows.
    throw Object.assign(new Error("登录页面已失效，请重新发起登录"), { gone: true })
  }
  const data = await r.json().catch(() => ({}))
  if (!r.ok) {
    // No 410: this listener answers 499 when the page closed, 409 once the
    // sign-in is done and 400/402/429 for the rest; the branch that read a
    // 410 as "gone" never fired (2026-12-19 review). An unreachable listener
    // is the fetch failure above, which is where gone comes from.
    // A body the listener would not read is this page's own mistake, and
    // nothing the person does makes it smaller: the listener's MAX_BODY, said
    // as its own end rather than another retry (2026-12-22 review).
    if (r.status === 413) throw Object.assign(new Error(data.error || "页面发送的内容过长"), { fatal: true })
    // The listener's refusal of what the page sent (a name past SCENE_MAX, a
    // body it will not read) is marked in its answer: every other 400 it
    // answers is an ordinary failure — the wrong SMS code, a send the vendor
    // refused, a vendor call that did not answer — and is left to the handler
    // that keeps the form and the retry. Reading the status alone ended the
    // whole page over the first typo (2026-12-22 re-review).
    throw Object.assign(new Error(data.error || ("HTTP " + r.status)), { status: r.status, invalid: data.invalid === true })
  }
  return data
}

/* ---------- the SMS tab (or the whole page, for the IP check) ---------- */
// loadCaptcha runs the vendor's own captcha. The script comes from the
// vendor's own https host — the address the vendor's web app loads it from —
// and cannot be pinned: its content changes whenever the vendor deploys, and
// an integrity hash would turn that into a silent sign-in outage. What it can
// see here is bounded by what the page holds: the path token of this
// listener (which only drives the vendor calls the page already makes), the
// phone number typed into the form, and the SMS code once it is typed — the
// script runs in this document and reads this DOM. The account token never
// enters the page (every vendor call is made by the plugin, see the header),
// which is the one credential the page cannot afford to hold; README's
// sign-in section says the same in the user's words (2026-12-22 review).
const CAPTCHA_MS = 20000
const loadCaptcha = () => new Promise((resolve, reject) => {
  if (typeof window.initAlicom4 === "function") return resolve()
  const s = document.createElement("script")
  s.src = "https://codar-web.speedai.com/ct4.js"
  // A request that neither loads nor errors — a dropped connection, a captive
  // portal, a proxy that holds the socket — never fires either event, and the
  // SMS side then had no way in at all and said nothing about it (2026-12-13
  // review, reproduced with the request paused in a real browser). Bounded,
  // and reported through the same sentence a failed load uses.
  const t = setTimeout(() => { cleanup(); reject(new Error("验证码脚本加载超时")) }, CAPTCHA_MS)
  const cleanup = () => { clearTimeout(t); s.onload = null; s.onerror = null }
  s.onload = () => {
    cleanup()
    if (typeof window.initAlicom4 === "function") resolve()
    else reject(new Error("验证码脚本不完整"))
  }
  s.onerror = () => {
    cleanup()
    reject(new Error("验证码脚本加载失败"))
  }
  document.head.appendChild(s)
})

// initCaptcha asks the vendor's widget for its box. The load-time bound
// above did not cover this wait: a widget whose own config request neither
// called back nor fired onError left the promise pending for ever, so
// capLoading stayed true, every click answered 「人机验证正在加载，请稍候…」
// and nothing but a reload got out of it (2026-12-19 review). Bounded by the
// same CAPTCHA_MS, and the rejection goes through ensureCaptcha's catch,
// which frees the button and puts the flag back.
const initCaptcha = () => new Promise((resolve, reject) => {
  let settled = false
  const done = (fn, value) => {
    if (settled) return
    settled = true
    clearTimeout(t)
    fn(value)
  }
  const t = setTimeout(() => done(reject, new Error("人机验证初始化超时")), CAPTCHA_MS)
  try {
    window.initAlicom4({ captchaId: ${js(captchaId)}, language: "zh", product: "bind", protocol: "https://", https: true, onError: (e) => done(reject, e) }, (c) => {
      // A widget that answers after the bound has already rejected is one the
      // page has told the person failed: it is told to go away rather than
      // appended over the retry line, with cap pointing at a box the page
      // believes it does not have (2026-12-19 review).
      if (settled) {
        try { c?.hideBox?.() } catch {}
        return
      }
      cap = c
      c.appendTo("#cap")
      c.onError((e) => done(reject, e instanceof Error ? e : new Error(String(e))))
      done(resolve, c)
    })
  } catch (e) {
    done(reject, e)
  }
})

let cap = null
let capReady = false
// capLoading is "the script or the widget is being fetched right now": the
// click asks again in words rather than returning silently.
let capLoading = false
let sending = false


// rest puts the send button back to the one state that lets a person ask for a
// code again: nothing in flight, the button labelled and enabled, and the box
// the person was in let go. Every way out of a send that is not a sent code —
// the box closed, the check refused by the widget, the init failing, the
// request failing later — comes here, so no one of them can leave the button
// disabled with no timer coming to re-enable it (2026-11-27 review). Nothing
// has been sent when they do, so the listener's cooldown is not spent either.
const rest = (side) => {
  if (!el("send")) return
  sending = false
  el("send").disabled = false
  el("send").textContent = "发送验证码"
  // The box on screen belonged to the person's attempt, and that attempt is
  // over: hiding it is what closes it, and the next click appends a fresh one
  // (#cap is emptied by ensureCaptcha before a retry).
  try { cap?.hideBox?.() } catch {}
}
// retry is the sentence a person can act on after the page let go of a check.
const retry = (said, side) => {
  say(said + "，可重新点击「发送验证码」", "err", side)
}

// ensureCaptcha starts the vendor's widget the first time its tab is shown.
// The widget is loaded only there: switching to the QR tab must not be held up
// by a captcha script the person is not looking at. A failed load is not a
// dead end: capReady goes back so opening the tab again asks for the script
// again — a vendor hiccup, an offline moment, and the page's only SMS path
// would otherwise stay disabled until the page was closed and reopened.
//
// The retry clears the box first: a widget that is asked for again appends
// its own markup to #cap, and the one that failed would sit under it.
const ensureCaptcha = async () => {
  if (capReady || capLoading) return
  // capLoading, not capReady: the flag that meant "loaded" was set before the
  // await, so a click during the fetch hit the re-entry guard and did nothing
  // at all — no sentence, no spinner, no error (2026-12-13 review).
  capLoading = true
  const holder = el("cap")
  if (holder) holder.innerHTML = ""
  try {
    await loadCaptcha()
    await initCaptcha()
    // Set only after the widget answered: the flag means "loaded", which is
    // what the tab switch and the click both read.
    capReady = true
  } catch (e) {
    cap = null
    capReady = false
    if (el("send")) el("send").disabled = false
    rest("sms")
    retry("人机验证加载失败：" + (e && e.message ? e.message : e) + "，请重试", "sms")
  } finally {
    capLoading = false
  }
}

const phoneOf = () => el("phone").value.trim()

el("send").onclick = () => {
  // A captcha that failed to load left cap null; the click is a retry for
  // it, and nothing else on the verify page would ever ask again.
  if (sending) return
  if (!cap) {
    // A load already in flight is said out loud, and one that is not is asked
    // for again: the click used to leave the button with nothing happening.
    if (capLoading) say("人机验证正在加载，请稍候…", "", "sms")
    ensureCaptcha()
    return
  }
  const phone = phoneOf()
  if (!/^1[3-9]\\d{9}$/.test(phone)) { say("请输入正确的手机号", "err"); return }
  sending = true
  el("send").disabled = true
  say("请完成人机验证…")
  let done = false
  // A check the person walks away from has no other way out: the widget may
  // close its box silently (the vendor's own widget does), and until a vendor
  // answer comes back the button was lost for good. A bounded timeout puts it
  // back and says what to do; a solve that comes in before then cancels it.
  const pending = setTimeout(() => {
    if (done) return
    done = true
    rest("sms")
    retry("人机验证超时", "sms")
  }, 120000)
  // The widget's close/cancel callback is a fallback: the vendor's own widget
  // can call it when the person dismisses the box; the timeout above is the
  // one that covers a widget that never says anything.
  try { cap.onClose?.(() => { if (done) return; done = true; rest("sms"); retry("人机验证已取消", "sms") }) } catch {}
  try { cap.onError?.((e) => { if (done) return; done = true; rest("sms"); retry("人机验证出错", "sms") }) } catch {}
  cap.showBox()
  cap.onSuccess(async () => {
    if (done) return
    done = true
    clearTimeout(pending)
    try {
      const v = cap.getValidate()
      await post("/send", { phone, captcha: { lot_number: v.lot_number, captcha_output: v.captcha_output, pass_token: v.pass_token, gen_time: v.gen_time } })
      say("验证码已发送，请查看短信", "ok")
      let left = 60
      const timer = setInterval(() => {
        left -= 1
        el("send").textContent = left > 0 ? left + " 秒后重发" : "发送验证码"
        if (left <= 0) { clearInterval(timer); el("send").disabled = false; sending = false }
      }, 1000)
      cap.reset()
    } catch (e) {
      if (e && e.gone) { lost(e); return }
      // only a body the listener would not read is the page's own end: a send
      // the vendor refused or that did not go out is retried with the button
      // the countdown below releases (2026-12-22 re-review)
      if (e && e.fatal) { fail(e.message); return }
      rest("sms")
      say("验证码发送失败：" + e.message, "err", "sms")
      cap.reset()
    }
  })
}

el("sms").onsubmit = async (ev) => {
  ev.preventDefault()
  const phone = phoneOf()
  const code = el("code").value.trim()
  if (!/^1[3-9]\\d{9}$/.test(phone)) { say("请输入正确的手机号", "err"); return }
  if (!/^\\d{4,8}$/.test(code)) { say("请输入短信验证码", "err"); return }
  el("go").disabled = true
  say("正在登录…")
  try {
    await post("/verify", { phone, code })
    done()
  } catch (e) {
    if (e && e.gone) { lost(e); return }
    // a wrong code or a vendor refusal keeps the form: the person retypes it
    // (2026-12-22 re-review)
    if (e && e.fatal) { fail(e.message); return }
    if (!(e && e.gone)) el("go").disabled = false
    say((MODE === "verify" ? "验证失败：" : "登录失败：") + e.message, "err")
  }
}

if (MODE === "verify") ensureCaptcha()

/* ---------- the QR tab ---------- */
let scene = null
let qrTimer = null
let started = false
// gen numbers the polling chain. Redrawing (a refresh click, an expired code)
// starts a new chain and orphans the old one, so an in-flight poll that returns
// later cannot schedule a second chain beside it.
let gen = 0
// pendingScan is the QR side's last answer, held while the SMS tab is open.
// veil is the code box's words; message is the status line; kind is "fail"
// for a vendor state the page would end on, "wait" for one it only shows.
let pendingScan = null
// qrBroken is the code on screen having no pixels: an image whose load failed.
// The status line says so and stays that way while the polls answer "waiting"
// — the vendor has a code to offer, but this page cannot show it (2026-11-27
// review).
let qrBroken = false
// pollBusy is the page's own count of the status call it has open.
let pollBusy = false
// guarded writes one side's answer where it belongs: the current side's status
// line, or the other side's slot and, for the QR side, the code's own veil.
const guarded = (side, message, cls, veilText, kind = "wait") => {
  if (finished) return false
  if (current === side) {
    say(message, cls, side)
    return true
  }
  // A terminal state about a side the person has left is kept for that side,
  // not dropped and not shown on the one the person is using. It is the
  // vendor's last word about this code, and it is shown when the person comes
  // back to the tab it belongs to.
  // The failure is the last word about this code, so it replaces a held
  // "waiting" or "scanned": otherwise a poll that landed after the switch
  // parked "请使用微信扫码" there, and the vendor's real answer was dropped
  // (2026-11-29 review).
  if (side === "scan" && (!pendingScan || kind === "fail")) {
    pendingScan = { veil: veilText ?? message ?? "", message, kind }
    veil(pendingScan.veil, false)
  }
  return false
}

// safeQr is what the page is willing to put in an <img src>: a code the vendor
// sends as an image, or an https url. Anything else (a javascript: url, a
// file:, a blob: the listener cannot vouch for) is not a code, and letting it
// through would hand the page's own origin to whatever the vendor's answer
// named (2026-11-29 review).
const safeQr = (u) => {
  const s = String(u ?? "")
  // Written with doubled backslashes: this lives inside a template literal,
  // where a single backslash before a slash is evaluated away, and the page
  // then receives a regex it cannot parse (2026-11-29 review).
  // Only an image data url or an https url: the listener's qrImageURL already
  // holds the vendor allow-list, and this is the page's own second rule.
  return /^(?:data:image\\/[a-z0-9.+-]+[;,]|https:\\/\\/)/i.test(s) ? s : ""
}

const showQr = (url) => {
  const box = el("qr")
  box.className = "qr"
  // A veil that offered "click to redraw" left its handler on the box: a fresh
  // code would then redraw itself on a click (2026-12-19 review).
  box.onclick = null
  qrBroken = false
  box.textContent = ""
  const img = document.createElement("img")
  img.alt = "微信登录二维码"
  // A blocked or broken image has no pixels to scan: the image's own error is
  // the page's only word about it (naturalWidth is 0, and nothing else fires).
  // The status keeps its actionable sentence until a code really loads —
  // otherwise the person is told to scan a blank box (2026-11-27 review).
  img.onerror = () => {
    qrBroken = true
    guarded("scan", "二维码加载失败，点刷新重试", "err")
  }
  img.onload = () => {
    if (!(img.naturalWidth > 0)) return
    qrBroken = false
    // the status line, not the veil: a code that loaded is one to scan, and a
    // parked answer that said otherwise would dim it when the person comes back
    // to this tab (2026-12-22 re-review)
    guarded("scan", "请使用微信扫码", "", "")
  }
  img.src = url
  box.appendChild(img)
  const veil = document.createElement("div")
  veil.className = "veil-text"
  box.appendChild(veil)
}

// veil dims a code the vendor says is past use and puts a sentence over it:
// "click to get a new one" when the person has to ask for a redraw, blank while
// one is on its way. A dimmed code stays clickable so the redraw is never a
// hidden button.
const veil = (text, again) => {
  const box = el("qr")
  if (!box) return
  if (!text) { box.className = "qr"; box.onclick = null; return }
  const v = box.querySelector(".veil-text")
  if (v) { v.textContent = ""; const s = document.createElement("span"); s.textContent = text; v.appendChild(s) }
  box.className = "qr veil" + (again ? " again" : "")
  box.onclick = again ? () => drawQr() : null
}

const drawQr = async (why) => {
  if (!el("qr")) return
  const mine = ++gen
  clearTimeout(qrTimer)
  if (finished) return
  pendingScan = null
  el("refresh").disabled = true
  say(why || "正在获取二维码…", "", "scan")
  try {
    const got = await post("/qr")
    if (mine !== gen || finished) return
    scene = got.scene
    const picture = safeQr(got.qr_url)
    if (!picture) {
      // a scene with no drawable code is not a sign-in the person can start
      guarded("scan", "二维码地址不可用，点刷新重试", "err", "二维码地址不可用，点刷新重试", "fail")
      // The box's own word, too: guarded() writes the veil only on the branch
      // that parks the answer for another tab, so on the tab the person is
      // looking at the box kept saying 「正在获取二维码…」 over a code that will
      // never load — the blank-box lie img.onerror was written to prevent
      // (2027-01-01 review, measured in headless Chrome: #qr still held class
      // "qr fresh" and its fetching text with no veil).
      veil("二维码地址不可用，点刷新重试", true)
      el("refresh").disabled = false
      return
    }
    showQr(picture)
    el("refresh").disabled = false
    // The image says this itself on load: a code that failed to load must not
    // be announced as one the person can scan.
    qrTimer = setTimeout(() => pollQr(mine), POLL)
  } catch (e) {
    if (mine !== gen || finished) return
    // A failure with a code on screen is the vendor's answer about this sign-in
    // (「当前二维码需要绑定手机号」): the code under the sentence is no longer
    // one to scan, so it is dimmed and the redraw comes from the person.
    if (e && e.gone) { lost(e); return }
    // No fatal road here: /qr posts an empty body (no 413), and the route
    // answers a refusal of this code as a retryable veil below, not as an
    // invalid request — the fatal roads are the two SMS posts and the poll
    // (2026-12-22 re-review)
    if (el("qr") && el("qr").querySelector("img")) veil("二维码获取失败，点击重试", true)
    // The automatic redraw after an expired code is a draw too, and it can
    // fail. Parked as the default "wait" kind it left a dimmed code and the
    // stale 「二维码已过期，正在刷新…」 line when the person came back to the
    // QR tab, with nothing clickable to recover (2026-12-05 host review,
    // reproduced in headless Chrome). A failed draw is that side's last word.
    el("refresh").disabled = false
    if (!guarded("scan", "二维码获取失败：" + e.message, "err", "二维码获取失败，点击重试", "fail")) pendingScan = { veil: "二维码获取失败，点击重试", message: "二维码获取失败，点击重试", kind: "fail" }
  }
}

let superseded = 0

// again is the chain's own tail: the next poll of this generation, if this
// generation is still the one on screen.
const again = (mine) => {
  if (mine !== gen || finished) return
  qrTimer = setTimeout(() => pollQr(mine), POLL)
}

const pollQr = async (mine) => {
  if (finished || !scene || mine !== gen) return
  // The listener answers one status at a time: a second that arrives while
  // one is open is a 429 「上一次请求尚未完成」, and a refresh leaves the poll it
  // orphaned still open. The page waits its own turn rather than asking over
  // it, so the code the person just asked for is not reported as failing
  // because of the one they left (2026-12-22 review).
  if (pollBusy) { again(mine); return }
  pollBusy = true
  try {
    const got = await post("/status", { scene, tab: current })
    // A success is the answer whatever chain asked: the person should not be
    // told to keep scanning because they pressed refresh a moment before it
    // landed. It is a terminal state the QR side reached, so it ends the
    // sign-in whichever tab is showing — the person's own side won.
    if (got.state === "done") { gen++; done(); return }
    if (mine !== gen) return
    if (got.state === "superseded") {
      // A code another draw replaced: the listener refuses to answer for it, so
      // the page draws its own. Bounded — a script on this URL can keep drawing,
      // and the sign-in must end with a sentence rather than a loop.
      superseded += 1
      if (superseded > 3) {
        fail("二维码已被多次替换，请重新发起登录")
        return
      }
      veil("二维码已被替换，正在刷新…", false)
      drawQr("二维码已被替换，正在刷新…")
      return
    }
    if (got.state === "expired") {
      // The fresh code is asked for on its own: drawQr dims this one at once,
      // so the code that no longer works is never shown as if it did.
      veil("二维码已过期，正在刷新…", false)
      drawQr("二维码已过期，正在刷新…")
      return
    }
    if (got.state === "error") {
      // A FAILED scan on the tab the person left is not a reason to hide the
      // form they are filling in: the vendor's answer is kept for that tab,
      // and the host is only told when the person is on the side that failed
      // (the listener's final answer is decided by the person's own side).
      const said = got.message || "登录失败"
      // Held back on the tab the person left, the chain stops with it: this is
      // the vendor's last word about this code, and asking the same dead scene
      // again spends the vendor's polls for nothing. The recovery is the redraw
      // the veil offers, which starts a chain of its own. The wait is what the
      // design test "a QR failure waits for the QR tab, and shows there when
      // the person goes back" pins (2026-11-28 review), re-read against the
      // claim that the host is left pending
      // forever: the host's wait is bounded by the page's own life, and the
      // other side stays open to the person while it is (2026-12-22 review).
      if (!guarded("scan", said, "err", said, "fail")) return
      fail(said)
      return
    }
    if (got.state === "scanned") {
      if (guarded("scan", "已扫码，请在手机上确认", "", "已扫码，请在手机上确认")) veil("已扫码，请在手机上确认", false)
    } else if (!qrBroken) {
      // A code whose image failed is not one to scan: the image's own sentence
      // is what stays on the line until a code loads.
      const said = got.message || "请使用微信扫码"
      if (guarded("scan", said, "", "")) veil("", false)
    } else if (current !== "scan") {
      guarded("scan", "二维码加载失败，点刷新重试", "err", "")
    }
  } catch (e) {
    if (mine !== gen) return
    if (e && e.gone) { lost(e); return }
    // The listener's own answer about what the page sent is not a wait: a body
    // too big for it (413, marked fatal) answers the same way however many
    // times the page asks, and the listener's answer that this code's name is
    // not one it can ask the vendor with (「缺少 scene」, marked invalid) —
    // retrying that polls a question with no answer for as long as the page is
    // open. A bare 400 is a vendor or transport failure and stays the retry
    // below (2026-12-22 re-review). The person gets the sentence and the page
    // closes on it, as it does on any other end.
    if (e && (e.fatal || e.invalid)) { fail(e.message); return }
    guarded("scan", "状态查询失败：" + e.message, "err", "")
  } finally {
    pollBusy = false
  }
  again(mine)
}

// startQr begins the QR sign-in the first time its tab is shown. A tab that
// was left before the code arrived keeps drawing: the code is good whether or
// not the person is looking at it, and a switched-back tab must not have to
// wait for a second one.
const startQr = () => {
  if (started) return
  started = true
  drawQr()
}

if (el("refresh")) el("refresh").onclick = () => drawQr()

/* ---------- the tabs ---------- */
const switchTab = (which, focus) => {
  if (finished) return
  current = which
  // The listener decides what a vendor answer means by the side the person is
  // on, and a QR poll can be in flight while the tab changes: a request of its
  // own says which tab it is, and a long poll that started on the other tab is
  // read against this one when it finally answers.
  post("/tab", { tab: which }).catch(() => {})
  for (const t of document.querySelectorAll("[role=tab]")) {
    const on = t.dataset.tab === which
    t.setAttribute("aria-selected", String(on))
    // Roving tabindex: one stop for the pair, and the arrow keys move with
    // the focus. Both buttons were in the tab order, so a keyboard walked
    // through two stops that were supposed to be one tab list.
    t.tabIndex = on ? 0 : -1
  }
  el("panel-scan").hidden = which !== "scan"
  el("panel-sms").hidden = which !== "sms"
  show() // restore this side's own status line
  if (focus) el("tab-" + which)?.focus?.()
  if (which === "sms") ensureCaptcha()
  else {
    startQr()
    // The vendor's last word about this code was kept while the person was
    // on the other tab: show it on the tab it belongs to now. It stays a
    // page-level failure only when the person is on the side that failed.
    if (pendingScan) {
      const at = pendingScan
      pendingScan = null
      // A vendor state the QR side would have ended on is shown here as what
      // it is: this code is done, and a fresh one is one click away. Ending
      // the page would take the SMS tab's own way in down with it, and the
      // person did not choose the QR side for this sign-in.
      const dead = at.kind === "fail"
      // The veil's own words, not the status line: a parked answer that said
      // "no veil over this code" (the waiting answer and a code that has just
      // loaded write an empty one) took the status sentence here and put it
      // over a code that works, dimming a scan the person could still finish
      // (2026-12-22 review, the loaded answer re-read 2026-12-22).
      veil(at.veil ?? "", dead)
      say(at.message, dead ? "err" : "", "scan")
    }
  }
}
const tabs = Array.from(document.querySelectorAll("[role=tab]"))
for (const t of tabs) {
  t.onclick = () => switchTab(t.dataset.tab)
  t.onkeydown = (ev) => {
    const at = tabs.indexOf(t)
    const to = ev.key === "ArrowRight" ? (at + 1) % tabs.length : ev.key === "ArrowLeft" ? (at - 1 + tabs.length) % tabs.length : -1
    if (to < 0) return
    ev.preventDefault()
    switchTab(tabs[to].dataset.tab, true)
  }
}
if (MODE === "tabs") startQr()
</script>
</body>
</html>`

// SIGNIN is the copy the page shows by default: the phone-and-SMS and QR
// sign-ins the 「科搭OAuth登录」 method opens.
const SIGNIN = { title: "登录科搭 Codar", hint: "登录后回到 magpie 即可使用科搭的模型。", button: "登录", phone: "" }

// startSignIn serves the page and answers it.
//
// The SMS side: sendCode(phone, captcha) and verifyCode(phone, code) make the
// vendor calls and answer the token (verifyCode) or nothing (sendCode). The QR
// side: qrcode() asks the vendor for a scene and its image ({scene, qrUrl});
// status(scene) asks what became of it ({state, token?, username?, phone?,
// message?}), where state is one of "waiting" | "scanned" | "expired" | "done"
// | "error", already read from the vendor's own words by the caller, so this
// module never guesses at them. Both throw an Error whose message the page
// shows.
//
// `verify` turns the page into the vendor's IP-check step: { sendCode,
// verifyCode, hint, phone } with the same two calls (each already bound to the
// temp token and the account it belongs to). `copy` renames the page's title
// and button. The result: {url, wait(signal), close()}.
export function startSignIn({
  sendCode,
  verifyCode,
  qrcode,
  status,
  verify,
  captchaId = DEFAULT_CAPTCHA_ID,
  ttlMs = 10 * 60 * 1000,
  pollMs = POLL_MS,
  // how long one request body may take to arrive (see BODY_MS); the test that
  // proves the bound shortens it rather than waiting a quarter of a minute
  bodyMs = BODY_MS,
  copy = {},
  // The page's 60-second resend countdown is the first line against a leaked
  // link; these are the listener's own, so a script on the path cannot spend
  // the account's SMS quota or guess a code faster than a person could. The
  // submit limit counts refusals too, so a wrong code costs an attempt.
  sendCooldownMs = 60 * 1000,
  maxSubmits = 5,
  // The cooldown is the countdown between two sends; this is the lifetime bound
  // on how many the listener forwards at all. A refused send gives the countdown
  // back — the person never waits for a code that did not go — but it still spends
  // an attempt, exactly as a wrong code spends a submit: the captcha the page
  // solved stays solved, so without a bound one solved captcha replayed the
  // endpoint as often as a script liked and the vendor answered each time
  // (2026-12-31 review: 100 POSTs, 100 vendor sends, no 429 ever).
  maxSends = 5,
  // The QR side's own budgets. The page always waits for one answer before
  // asking the next, so a person never reaches these; they are for a script
  // that found the listener's URL: /status holds one of the vendor's
  // long-polls per call, and /qr asks for a fresh code every time. One live
  // call per route at a time, and a total for the listener's whole life (the
  // polls a patient person makes in ten minutes are a few hundred at most —
  // the default leaves that alone).
  maxQrCalls = 400,
  maxStatusCalls = 600,
  // clean cuts what this page already knows out of a sentence before the page
  // shows it: the phone number that was sent, the code that was typed, the
  // temp token a handover carries. The shape rules alone cannot see a refusal
  // that quotes the number back, and the page is not a reader any of them may
  // reach. A caller that has nothing to add leaves the shape rules be.
  clean = (said) => scrubShapes(said, ""),
  now = () => Date.now(),
} = {}) {
  const said = { ...SIGNIN, ...copy }
  const mode = verify ? "verify" : "tabs"
  const secret = randomBytes(16).toString("hex")
  // told is everything this page has already been given: the phone number and
  // the code the person typed. A vendor sentence can quote either back — "that
  // number is not bound to an account" carries it — and the shape rules cannot
  // see a phone number, so a poll or a QR failure walked past the one scrubber
  // that could have cut it and put the number in a card line (2026-12-05
  // security review, reproduced with a listener wired as index.mjs wires it).
  // Every outflow goes through know() now, whatever route it came from.
  const told = new Set()
  const remember = (v) => {
    if (typeof v === "string" && v.length >= 4) told.add(v)
  }
  const know = (said) => {
    // The shape pass runs even when nothing was remembered. `told` only knows
    // what the person typed, so on the QR path it is empty and this function
    // used to be the identity: the same vendor sentence the host's copy
    // scrubbed reached the page whole — into a DOM that runs the vendor's own
    // captcha script (2026-12-13 review, reproduced with the listener wired as
    // index.mjs wires it: a `/qr` failure quoting the token put the JWT in the
    // page's status line).
    let out = scrubShapes(String(said ?? ""), "")
    for (const v of told) out = scrubShapes(out, v)
    return out
  }
  const base = `/s/${secret}`
  const state = { stage: "waiting", error: "", token: "", username: "" }
  let settle = () => {}
  const done = new Promise((resolve) => {
    settle = resolve
  })
  // bound is "127.0.0.1:<port>", filled in once the listener is up: the page is
  // handed that same origin, so anything else is not this page talking.
  let bound = ""

  // Per-page send cooldown and submit budget, held here rather than in the
  // page: a resend and a wrong code both reach the vendor, and the page's own
  // timer is not what a script has to honour. Resetting on the cooldown's
  // expiry is wall-clock, so a page left open overnight can send once more.
  let lastSentAt = -Infinity
  let submits = 0
  let sends = 0

  // tab is the side of the page the person is on, as the page reports it. A QR
  // answer is read against it: the vendor's FAILED on the QR side is not the
  // end of a sign-in the person is doing on the SMS side, and a long poll that
  // started before the switch is read against the tab they are on when it
  // answers (2026-11-27 review). It starts on the QR tab, which is the page's
  // own opening state.
  let tab = "scan"
  // smsSeq counts the announcements that put the person on the SMS side, and
  // the count alone carries the hold: a poll that says the person is on the SMS
  // side is held, and so is a poll that named the QR side while an
  // announcement arrived after it started. The shared `tab` decides nothing
  // here, because any POST /tab moves it: a script on the leaked URL used to
  // answer {tab:"scan"} between the page's announcement and the vendor's, and
  // the QR failure ended a sign-in the page's own guarded() was holding for the
  // QR tab (2026-12-19 review).
  //
  // Every announcement counts, not only a change of side: after a reload the
  // listener still holds the tab from before and the fresh page starts on the
  // QR side, so the page's first word about being on SMS is no change at all —
  // and it is that word, not the change, that may hold a failure.
  //
  // An announcement can only ever hold a failure back, never settle one. The
  // residue is the safe half of that: a script that announces SMS during an
  // in-flight QR poll can hold a failure the page would have ended, and the
  // person gets past it by switching back to the QR side, while nothing a
  // script says can end a sign-in the page has not ended itself.
  let smsSeq = 0
  const tabOf = (body) => {
    const said = String(body?.tab ?? "")
    if (said === "scan" || said === "sms") {
      if (said !== tab) tab = said
      if (said === "sms") smsSeq += 1
    }
    return tab
  }

  // ended is aborted when the page closes. A vendor call started for this
  // page is the page's own work: once nobody is looking at it, it is
  // abandoned rather than waited on to its timeout (a QR poll holds 35
  // seconds, and a closed page has no reader for its answer).
  const ended = new AbortController()
  const cooldownLeft = () => lastSentAt === -Infinity ? 0 : Math.max(0, lastSentAt + sendCooldownMs - now())

  // finish is the one success path, whichever tab got there first: the token
  // stays here, the caller is woken, and nothing more is answered as success.
  // Returns whether a token actually arrived: a "done" with nothing to hand
  // over is not a sign-in, and the page used to paint 登录成功 for it while
  // wait() answered null — the host told the person the sign-in was cancelled
  // (2026-12-13 review). The page only reports success it can deliver.
  const finish = (got) => {
    const token = String(got?.token ?? "")
    // No token, no finish: the page is still waiting and wait() stays open for
    // the next try. Setting "done" and waking the caller before checking the
    // token resolved wait() as "cancelled" — the host closed a page whose own
    // answer said 请重试 (2026-12-20 review).
    if (!token) return false
    state.token = token
    state.username = String(got?.username ?? "")
    state.stage = "done"
    settle()
    return true
  }

  const pageHtml = () =>
    PAGE({
      path: base,
      captchaId,
      pollMs,
      mode,
      title: said.title,
      hint: verify ? verify.hint : said.hint,
      button: said.button,
      phone: verify ? verify.phone : said.phone,
    })

  // route answers one request from the page: "/send", "/verify", "/qr" and
  // "/status" are this module's; everything else is a 404. The origin check and
  // the JSON content type are the listener's, and are not repeated here — the
  // server below applies them before it comes this far.
  const route = async (rest, req, body) => {
    const reply = (status, text, type) => ({ status, text: String(text), type })
    if (!(rest === "/send" || rest === "/verify" || rest === "/end" || (!verify && (rest === "/qr" || rest === "/status" || rest === "/tab")))) return reply(404, "not found", "text/plain; charset=utf-8")
    if (!isJson(req)) return reply(415, JSON.stringify({ error: "请求格式不被允许" }))
    if (state.stage === "done") return reply(409, JSON.stringify({ error: "已经登录" }))
    try {
      return reply(200, JSON.stringify(await answer(rest, body)))
    } catch (e) {
      // a call abandoned because the page closed says nothing to anyone: no
      // page is left to read it, and the closed state is not an error the
      // sign-in ended with
      if (ended.signal.aborted) return reply(499, JSON.stringify({ error: "登录页已关闭" }))
      // A vendor sentence can quote what was sent or what it holds; the shape
      // rules cut a credential out of it whatever it is, as the status word's
      // sentence already is. The page is not a reader the token may reach.
      state.error = know(clean(e instanceof Error ? e.message : String(e), body))
      // A spent budget is the end of this sign-in, not a pause: the counters
      // live in this listener's closure, so reloading the page the sentence
      // used to name bought nothing — the person retyped a correct code and was
      // refused again, and wait() stayed pending for the whole TTL (2026-12-13
      // review). Settled only when no way in is left, which is the verify page
      // alone: in the two-tab page a spent SMS budget still has the QR side to
      // try, and settling ended the sign-in under a code that still worked
      // (2026-12-15 review, measured with maxSubmits: 1 — /qr answered 200
      // after wait() had already failed).
      if (e?.reply === 429 && state.stage !== "done" && verify && rest === "/verify") {
        state.stage = "error"
        settle()
      }
      return reply(
        typeof e?.reply === "number" ? e.reply : 400,
        JSON.stringify({ error: state.error, ...(e?.invalid === true ? { invalid: true } : {}) }),
      )
    }
  }

  // answer is the work behind a recognised route, answered as the object the
  // page reads back. The QR routes are guarded here, not only in the page's
  // own script: one live vendor call per route at a time, and a total for
  // this listener's life. A person's page never meets either — it waits for
  // each answer before asking again — and a script on the leaked URL meets
  // both: it cannot hold two long-polls open, and it cannot churn the
  // vendor's code endpoint past the budget. A refused call never reaches the
  // vendor, so it spends nothing.
  const live = { qr: 0, status: 0 }
  const spent = { qr: 0, status: 0 }
  const budget = (rest) => {
    const k = rest.slice(1)
    if (live[k] > 0) throw Object.assign(new Error("上一次请求尚未完成，请稍候"), { reply: 429 })
    const cap = k === "qr" ? maxQrCalls : maxStatusCalls
    if (spent[k] >= cap) throw Object.assign(new Error("请求次数过多，可以关闭此页面，回到 magpie 重新发起登录"), { reply: 429 })
    live[k] += 1
    return () => { live[k] -= 1; spent[k] += 1 }
  }
  // currentScene is the code this page is showing. A status answer is only
  // about the current one: a long poll started before the person pressed
  // refresh can come back "done" for the account they left behind, and
  // finishing it would hand the host a token for the wrong account
  // (2026-11-28 review).
  let currentScene = ""
  const answer = async (rest, body) => {
    // The page's own word about which side it is showing. It costs nothing and
    // asks the vendor nothing; it is what lets the QR side's failure wait for
    // the QR tab instead of ending a sign-in being done by SMS.
    if (rest === "/tab") return { tab: tabOf(body) }
    // end is the page's own word that it has stopped asking: it is showing its
    // last screen, so the host must not sit on the listener's whole TTL waiting
    // for an answer nobody will send. The rule is the one a vendor refusal
    // already keeps (see the "wait() must answer too" note below) and it is the
    // same object — this listener's stage — with the same single writer.
    // It cannot disturb a finished sign-in: route() refuses every route with 409
    // once stage is "done", so the worst a script on a leaked URL can do with
    // this route is cancel a sign-in the person could already cancel by closing
    // the tab. The sentence is the page's, bounded and scrubbed like any other.
    if (rest === "/end") {
      const why = cut(know(clean(String(body?.why ?? ""), body)), 300) || "登录失败"
      if (state.stage !== "done" && state.stage !== "error") {
        state.stage = "error"
        state.error = why
        settle()
      }
      return { ok: true }
    }
    if (rest === "/qr") {
      const spentQr = budget(rest)
      let got
      try {
        got = await qrcode(ended.signal)
      } finally {
        spentQr()
      }
      // 502 is the caller's: this module only names the failure. The name is
      // read with the same bound the poll reads it with: a scene too long to
      // post is no scene, and drawing it handed the page a code whose every
      // poll the listener would refuse (2026-12-22 re-review).
      const scene = sceneOf(got?.scene)
      if (!scene || !got?.qrUrl) throw Object.assign(new Error("二维码数据不完整"), { reply: 502 })
      currentScene = scene
      return { scene, qr_url: got.qrUrl }
    }
    if (rest === "/status") {
      // The tab this poll names, read locally and never written back: /tab is
      // fire-and-forget, and a status arriving after the person switched would
      // otherwise put the old side back into the shared variable and judge
      // every later request against the tab they had left (2026-12-19 review:
      // the assignment to `tab` was the bug).
      //
      // The poll is read against its own name, and against the page's
      // announcement when that arrived while the poll was in flight: the person
      // moved to the SMS side while the long poll waited, and the failure that
      // lands now is about the QR side they left (2026-11-27 and 2026-11-28).
      // An announcement that says "scan" holds nothing back — the page names
      // its own side in every poll, so a poll that says "sms" is the page's
      // word and no announcement may overrule it.
      const smsAtStart = smsSeq
      const askedTab = body?.tab === "scan" || body?.tab === "sms" ? body.tab : ""
      // The same bound the answer was read with, asked of the page too: a
      // script holding this origin can post any name, and the listener must not
      // carry an unbounded one to the vendor or back to itself
      // (2026-12-22 review).
      const scene = sceneOf(body?.scene)
      // marked for the page: this is the listener refusing the request itself,
      // the one 400 that ends the page rather than being retried
      // (2026-12-22 re-review)
      if (!scene) throw Object.assign(new Error("缺少 scene"), { invalid: true })
      // A poll for a code the page has already replaced answers nothing: it
      // must not end this sign-in, and it must not spend the vendor's budget
      // either. The budget is taken only after this check, so a stale poll
      // costs nothing (2026-11-28 review: the old order spent it, and the
      // "expired/404" path of a replaced code could then be read as this
      // page's own answer).
      // The page is told its code was replaced rather than left waiting for
      // an answer that will never come: the code it shows can no longer work,
      // and a "waiting" here was a dead end — the person scanned and confirmed,
      // and the listener was still asking the vendor about a retired scene
      // (2026-12-15 review, measured with a script spending one /qr).
      if (currentScene && scene !== currentScene) return { state: "superseded" }
      // a poll that arrives before this page ever drew a code names the one
      // it will draw: nothing has been replaced yet
      currentScene = currentScene || scene
      const spentStatus = budget(rest)
      let got
      try {
        got = await status(scene, ended.signal)
      } finally {
        spentStatus()
      }
      // The code this poll asked about may have been replaced while the answer
      // was on its way. The check above keeps a stale poll from being sent;
      // this one keeps its answer from being used, and it is the one that
      // matters: a success for the code the person replaced is another
      // sign-in's token, and finishing on it handed the host the previous
      // account (2026-12-02 review).
      if (currentScene && scene !== currentScene) return { state: "superseded" }
      if (got?.state === "done" && state.stage !== "done") {
        // A "done" the vendor answers without a token is not one this page can
        // hand over: reported as an error so the person sees a road, and the
        // page's success screen is never painted over nothing.
        if (!finish(got)) {
          // A "done" that hands over nothing is the QR side's news, and only the
          // side it is about ends the sign-in: a long-poll answering this while
          // the person types an SMS code answered the host "failed" over the
          // sign-in they are completing, which is the rule the refusal branch
          // below has kept since 2026-11-27 (2026-12-23 review).
          const why = "登录没有返回令牌，请重新发起登录"
          if ((askedTab || tab) === "scan" && smsSeq === smsAtStart) {
            state.stage = "error"
            state.error = why
            settle()
          }
          return { state: "error", message: why }
        }
      }
      // A state the vendor will not finish (phone binding required, an IP
      // check, a failed scan) is the end of this sign-in: the page stops
      // asking, and wait() must answer too. Left unsettled, the host sat on
      // the page for the listener's whole TTL. (A "done" with no token still
      // ends it in the caller's read of the vendor's words: an answer cannot be
      // both.)
      // The vendor's refusal ends this sign-in only when the person is on the
      // side it is about. A FAILED scan behind the SMS tab is not a reason to
      // answer the host "failed" over a code they are about to type: the page
      // keeps it for the QR tab, and what the person is doing there decides
      // (2026-11-27 review). A request that says nothing about its side is read
      // against the side the page last announced.
      else if (got?.state === "error" && state.stage !== "done" && (askedTab || tab) === "scan" && smsSeq === smsAtStart) {
        state.stage = "error"
        // A vendor sentence can quote what was sent; the shape rules cut a
        // credential out of it whatever it is, and the page and the host both
        // show what is kept here.
        // One value, one bound: the host's card line and the page's status line
        // are the same sentence, and the host's copy used to be unbounded while
        // the page's was sliced mid-character (2026-12-13 review).
        state.error = typeof got.message === "string" ? cut(know(got.message), 300) : ""
        settle()
      }
      // nothing but the state and a sentence ever leaves this listener
      // A vendor sentence is bounded before it reaches the page: the field is
      // drawn into the status line and a megabyte of it is not a status line
      // (2026-11-29 review).
      return { state: got?.state ?? "waiting", message: got?.message ? cut(know(String(got.message)), 300) : "" }
    }
    const phone = String(body?.phone ?? "").trim()
    if (!/^1[3-9]\d{9}$/.test(phone)) throw new Error("请输入正确的手机号")
    // remembered before anything is sent: a refusal of this very number is the
    // sentence most likely to quote it back
    remember(phone)
    if (rest === "/send") {
      const left = cooldownLeft()
      if (left > 0) throw Object.assign(new Error(`请 ${Math.ceil(left / 1000)} 秒后再发送验证码`), { reply: 429 })
      const c = body?.captcha ?? {}
      const captcha = {
        lot_number: String(c.lot_number ?? ""),
        captcha_output: String(c.captcha_output ?? ""),
        pass_token: String(c.pass_token ?? ""),
        gen_time: String(c.gen_time ?? ""),
      }
      if (!captcha.lot_number || !captcha.captcha_output || !captcha.pass_token || !captcha.gen_time) throw new Error("人机验证没有完成")
      // The cooldown is taken before the vendor is asked, not after: a check
      // that runs before an await lets every concurrent /send through, and a
      // script holds the page's solved captcha, so it can fire as many as it
      // likes. A send the vendor refuses gives the cooldown back unless a
      // later one has already taken it.
      if (sends >= maxSends) throw Object.assign(new Error("获取验证码的次数过多，可以关闭此页面，回到 magpie 重新发起登录"), { reply: 429 })
      sends += 1
      const sentAt = now()
      lastSentAt = sentAt
      try {
        await sendCode(phone, captcha, ended.signal)
      } catch (e) {
        if (lastSentAt === sentAt) lastSentAt = -Infinity
        throw e
      }
      if (state.stage !== "done") state.stage = "sent"
      return { ok: true }
    }
    // The submit budget is spent before the vendor is asked, refusals
    // included: a page with five wrong codes in it ends here rather than
    // letting a script walk the vendor's code space.
    // The budget counts every attempt, malformed ones included: it bounds the
    // requests this listener answers for one sign-in, not only the ones that
    // reach the vendor (a documented decision, pinned by the test that says a
    // wrong shape still spends an attempt — 2026-12-15 review proposed the
    // opposite and the existing intent wins).
    if (submits >= maxSubmits) throw Object.assign(new Error("验证码尝试次数过多，可以关闭页面，回到 magpie 重新发起登录"), { reply: 429 })
    submits += 1
    const code = String(body?.code ?? "").trim()
    if (!/^\d{4,8}$/.test(code)) throw new Error("请输入短信验证码")
    remember(code)
    const got = await verifyCode(phone, code, ended.signal)
    // The token on record is the sign-in that finished first, and the page
    // stops asking once one has: a second call over a finished sign-in is a
    // lost race, not a new sign-in to replace it with.
    if (state.stage !== "done" && !finish(got)) {
      state.stage = "waiting"
      throw new Error("登录没有返回令牌，请重试")
    }
    return { ok: true }
  }

  const server = createServer(async (req, res) => {
    // Everything this listener does can throw on input it did not choose: the
    // URL parser refuses a request target like `http://[`, and an async
    // listener that rejects is an unhandled rejection — Node and Bun both end
    // the whole process on it, which any local process could trigger while
    // the page was open. A throw with no answer yet becomes this request's
    // answer, and one after the head went out ends the connection.
    try {
      if (!sameOrigin(req, bound)) return send(res, 403, JSON.stringify({ error: "来源不被允许" }))
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (!url.pathname.startsWith(base)) return send(res, 404, "not found", "text/plain; charset=utf-8")
      const rest = url.pathname.slice(base.length) || "/"
      if (req.method === "GET" && (rest === "/" || rest === "/index.html")) return send(res, 200, pageHtml(), "text/html; charset=utf-8")
      if (req.method !== "POST") return send(res, 404, "not found", "text/plain; charset=utf-8")
      let body = {}
      if (isJson(req)) {
        try {
          body = await readJson(req, bodyMs)
        } catch (e) {
          // a body that never arrived is a different answer from one that makes
          // no sense: 408, and the same family of sentence the page shows when a
          // vendor call runs out of time
          if (e?.code === "slow_body") return send(res, 408, JSON.stringify({ error: "请求内容没有读完，请重试" }))
          if (e?.code === "too_large") return send(res, 413, JSON.stringify({ error: "请求内容过大" }))
          return send(res, 400, JSON.stringify({ error: "请求内容无法识别" }))
        }
      }
      const got = await route(rest, req, body)
      return send(res, got.status, got.text, got.type)
    } catch (e) {
      if (res.headersSent || res.writableEnded) {
        try { res.destroy() } catch {}
        return
      }
      const status = typeof e?.reply === "number" ? e.reply : 400
      try { send(res, status, JSON.stringify({ error: "请求内容无法识别" })) } catch { try { res.destroy() } catch {} }
    }
  })

  return new Promise((resolve, reject) => {
    // timer is declared before anything that can reach close(): a listen that
    // fails (the port taken, no loopback) answers with an error, and a close
    // reading a timer declared later would throw instead of ending cleanly.
    let timer = null
    let closing = false
    // closed is what wait() reads after close(): a page that ended without a
    // sign-in must not answer a token it happened to hold when the TTL ran
    // out or the caller cancelled — the host would save a sign-in the person
    // never finished (2026-11-28 review).
    let closed = false
    const close = () => {
      if (closing) return
      closing = true
      closed = true
      if (timer) clearTimeout(timer)
      ended.abort()
      state.token = null
      state.username = null
      server.close()
      // close() stops new connections; one already reading a body would keep
      // the runtime's socket until its own timeout, and the host would wait
      // for a page nobody can answer. Node has closeAllConnections; Bun has
      // no such call, and its close() ends the listener either way.
      server.closeAllConnections?.()
      settle()
    }
    server.once("error", (e) => {
      close()
      reject(e)
    })
    // The listener is unref'd for the same reason the timer is: a page nobody
    // closed (a test, a CLI sign-in whose caller went away) must not hold the
    // process open for the page's whole life. The server still accepts while
    // anything else keeps the loop alive — magpie always does — and close()
    // ends it either way (2026-11-27 review).
    server.unref?.()
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      bound = `127.0.0.1:${port}`
      const url = `http://${bound}${base}/`
      // timer is unref'd so a page nobody closed never holds the process open.
      timer = setTimeout(close, ttlMs)
      timer.unref?.()
      // wait answers the token once the page finished a sign-in, null when the
      // sign-in was closed/aborted before that, and {error} when the vendor
      // stated a state it will not finish.
      const wait = async (signal) => {
        if (signal?.aborted) {
          close()
          return null
        }
        await new Promise((res2) => {
          const onAbort = () => {
            close()
            res2()
          }
          signal?.addEventListener?.("abort", onAbort, { once: true })
          done.then(() => {
            signal?.removeEventListener?.("abort", onAbort)
            res2()
          })
        })
        if (closed) return null
        if (state.stage === "error") return { error: state.error || "登录失败" }
        return state.stage === "done" && state.token ? { token: state.token, username: state.username } : null
      }
      resolve({ url, wait, close, state })
    })
  })
}
