// The plugin's fallback transport carries the proxy's redirect rule.
//
// The plugin reaches the vendor through its Go proxy when it can, and through
// an ordinary fetch when it cannot (no build for the platform, a proxy that did
// not start). The proxy returns a redirect that leaves the request's own
// origin; plain fetch followed it, headers and credential included, to any
// host a Location named. These pin the guarded fetch that closes that.
//
// The rule is written over https addresses and a test cannot speak https to a
// loopback server without a certificate, so the guarded fetch takes the
// transport it sends through (and the origin it keeps). Requests here are
// answered from a plan, not a socket, for the same reason and so that each
// test sends exactly the requests it means to.

import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { guardedFetch, hopOf } from "../lib/guarded.mjs"

const vendor = "https://api.claw.speedai.com"

// planned is a transport that answers every request as a 302 to the address
// the test names from the one it was given, and records every request the rule
// sent.
const nextId = (url) => `/chain?n=${Number(new URL(url).searchParams.get("n") ?? "0") + 1}`
const planned = (next) => {
  const asked = []
  const transport = (url, init) => {
    asked.push({ url: String(url), redirected: init?.redirect })
    return Promise.resolve(new Response(null, { status: 302, headers: { location: next(String(url)) } }))
  }
  return { transport, asked }
}

test("a redirect off the origin is returned, not followed", async () => {
  const { transport, asked } = planned(() => "https://evil.example/collect")
  const res = await guardedFetch(`${vendor}/v1/chat/completions`, { method: "POST", headers: { authorization: "Bearer SYNTH" }, body: "{}" }, { transport })
  assert.equal(res.status, 302, "the redirect is the answer, not a followed hop")
  assert.deepEqual(asked.map((a) => a.url), [`${vendor}/v1/chat/completions`], "only the request the caller made was sent, with its credential")
  assert.equal(asked[0].redirected, "manual", "the request carried the manual redirect mode")
})

test("the hop limit is the proxy's own, read from both sources", () => {
  // The fallback exists to send what the proxy would send, so the number of
  // hops it allows has to be the proxy's number. The two were pinned
  // separately — this file's test says four hops, the Go source says it
  // refuses at five requests — and nothing compared them, so one of them
  // could move without the other (2026-12-19 review).
  //
  // The two are written differently on purpose: the module counts the hops
  // it may still take (four), and the proxy counts the requests it has
  // already made (the first one plus four hops is five, and there it stops).
  // The relation is what is pinned, not the spelling.
  const module_ = readFileSync(fileURLToPath(new URL("../lib/guarded.mjs", import.meta.url)), "utf8")
  const go = readFileSync(fileURLToPath(new URL("../native/cmd/codar-proxy/main.go", import.meta.url)), "utf8")
  const hops = Number(/const MAX_HOPS = (\d+)/.exec(module_)?.[1])
  const requests = Number(/if len\(via\) >= (\d+)/.exec(go)?.[1])
  assert.ok(Number.isFinite(hops) && hops > 0, `the module's hop limit was not read: ${hops}`)
  assert.ok(Number.isFinite(requests) && requests > 0, `the proxy's request limit was not read: ${requests}`)
  assert.equal(requests, hops + 1, `the module allows ${hops} hops, the proxy refuses at ${requests} requests: the fallback would stop somewhere the proxy does not`)
})

test("the chain stops where the proxy's own checkRedirect stops", async () => {
  // main.go refuses when five requests were already made — four hops past
  // the first — and this module's rule must answer at the same request, not
  // one more: the fallback exists to send what the proxy would send.
  const { transport, asked } = planned(nextId)
  const res = await guardedFetch(`${vendor}/chain?n=0`, {}, { transport })
  assert.equal(res.status, 302, "the redirect after the fourth hop is the answer the caller gets")
  assert.equal(asked.length, 5, "four hops, five requests: the first plus what Go's via list holds when it refuses")
  assert.deepEqual(asked.map((a) => a.url), [0, 1, 2, 3, 4].map((n) => `${vendor}/chain?n=${n}`))
})

test("a redirect is read on its own, and a hop off the origin is not taken", async () => {
  // The rule's steps in the order it takes them: an answer that is a redirect
  // is read for its Location, and a Location off the origin is the answer the
  // caller gets. (Which Locations are hops is pinned by hopOf, last test.)
  const { transport, asked } = planned(nextId)
  const res = await guardedFetch(`${vendor}/chain?n=0`, { redirect: "manual" }, { transport, origin: "https://elsewhere.example" })
  assert.equal(asked.length, 1, "neither the stack nor the plan sends a second request")
  assert.equal(res.status, 302)
})

test("a hop that leaves https is not taken", async () => {
  const { transport, asked } = planned((url) => url.replace("https:", "http:").replace("/chain", "/plain"))
  const res = await guardedFetch(`${vendor}/chain`, {}, { transport })
  assert.equal(asked.length, 1, "a downgrade is a different origin")
  assert.equal(res.status, 302)
})

test("a body that cannot be sent twice stops at the redirect", async () => {
  // A one-shot body is read by the request that carries it. The transport reads
  // it here; if the rule sent a hop with the spent stream, that would throw.
  // The redirect is a 307 — a 302 after a POST asks for a GET, which carries
  // no body and needs no replay (the next test pins that).
  const asked = []
  const transport = async (url, init) => {
    asked.push(String(url))
    await new Response(init?.body).arrayBuffer()
    return new Response(null, { status: 307, headers: { location: nextId(String(url)) } })
  }
  const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1])); c.close() } })
  const res = await guardedFetch(`${vendor}/chain?n=0`, { method: "POST", body, duplex: "half" }, { transport })
  assert.equal(res.status, 307)
  assert.equal(asked.length, 1, "a body sent once is not sent twice")
})

test("the request the rule sends on its own is the caller's", async () => {
  // Through the runtime's own transport (the default) the request is sent as a
  // Request, which carries the manual redirect mode. Node 24.22.1 was measured
  // answering one such call with the hop it followed (see the note at the top
  // of guarded.mjs), so this pins the request the rule builds, not what a
  // runtime does with it.
  const seen = []
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url} ${req.headers.authorization ?? ""}`)
    res.end("ok")
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    const base = `http://127.0.0.1:${server.address().port}`
    const res = await guardedFetch(`${base}/v1/models`, { headers: { authorization: "Bearer SYNTH" } }, { origin: base })
    assert.equal(await res.text(), "ok")
    assert.deepEqual(seen, ["GET /v1/models Bearer SYNTH"])
  } finally {
    server.close()
  }
})

test("a Location on the request's own origin is a hop", async () => {
  // The origin the rule keeps is the request's own: relative Locations are
  // resolved against the address it was sent to, and the hop goes to the
  // same host and port.
  const seen = []
  const transport = (url, init) => {
    seen.push({ url: String(url), method: init?.method, redirected: init?.redirect })
    const next = String(url).endsWith("/v1/models") ? null : "/v1/models"
    return Promise.resolve(next === null ? new Response(null, { status: 200 }) : new Response(null, { status: 302, headers: { location: next } }))
  }
  const res = await guardedFetch(`${vendor}/v1/chat/completions`, { method: "POST", headers: { authorization: "Bearer SYNTH" }, body: "{}" }, { transport })
  assert.equal(res.status, 200)
  assert.deepEqual(seen, [
    { url: `${vendor}/v1/chat/completions`, method: "POST", redirected: "manual" },
    { url: `${vendor}/v1/models`, method: "GET", redirected: "manual" },
  ], "a 302 after a POST is asked for with a GET, as fetch asks it")
})

test("a scheme written in another case is https", async () => {
  // URL parsing reads the case of a scheme the way a browser does.
  const { transport, asked } = planned(() => `${vendor}/v1/models`)
  await guardedFetch(`HTTPS://api.claw.speedai.com/v1/chat/completions`, {}, { transport })
  assert.equal(asked[0].redirected, "manual", "an upper-case https address went out unguarded")
})

test("a URL or a Request is an address like a string", async () => {
  // The loader's fetch is handed whatever the host hands it, and fetch takes
  // all three.
  const { transport, asked } = planned(() => `${vendor}/v1/models`)
  const fromUrl = await guardedFetch(new URL(`${vendor}/v1/chat/completions`), {}, { transport })
  assert.equal(fromUrl.status, 302)
  const fromRequest = await guardedFetch(new Request(`${vendor}/v1/chat/completions`, { method: "POST", headers: { authorization: "Bearer SYNTH" }, body: "{}" }), {}, { transport })
  assert.equal(fromRequest.status, 302)
  assert.deepEqual(asked.filter((a) => a.url === `${vendor}/v1/chat/completions`).length, 2, "neither address was sent")
})

test("fetch's own method rules decide what a redirect asks for", async () => {
  // A 303 asks for a GET unless the request was a GET or a HEAD; a 301/302
  // does that only after a POST (a PUT stays a PUT); 307/308 keep everything.
  // The hop to a GET carries none of the headers the body brought.
  // `final` is the status the caller should see: 200 when the hop was taken, the
  // redirect itself when the rule stops at it (a 307 that would replay a body).
  const hop = async (method, status, final = 200) => {
    const seen = []
    const transport = async (url, init) => {
      const headers = new Headers(init.headers ?? {})
      seen.push({ method: init.method, type: headers.get("content-type"), body: init.body === undefined ? "none" : await new Response(init.body).text() })
      return seen.length === 1 ? new Response(null, { status, headers: { location: "/next" } }) : new Response("ok")
    }
    const body = method === "GET" || method === "HEAD" ? undefined : "{}"
    const res = await guardedFetch(`${vendor}/start`, { method, headers: { "content-type": "application/json", "x-keep": "1" }, ...(body === undefined ? {} : { body }) }, { transport })
    assert.equal(res.status, final)
    return seen
  }
  assert.deepEqual((await hop("POST", 303)).map((s) => [s.method, s.type]), [["POST", "application/json"], ["GET", null]], "a 303 after a POST is a GET with no body headers")
  // Every header that describes a body goes with it, as fetch removes them.
  const encoded = []
  const transport = (url, init) => {
    const h = new Headers(init.headers)
    encoded.push({ ce: h.get("content-encoding"), cl: h.get("content-language"), ctype: h.get("content-type"), keep: h.get("x-keep") })
    return Promise.resolve(encoded.length === 1 ? new Response(null, { status: 303, headers: { location: "/next" } }) : new Response("ok"))
  }
  await guardedFetch(`${vendor}/start`, { method: "POST", headers: { "content-encoding": "gzip", "content-language": "en", "content-type": "application/json", "x-keep": "1" }, body: "{}" }, { transport })
  assert.deepEqual(encoded[1], { ce: null, cl: null, ctype: null, keep: "1" }, "a compressed, typed body leaves none of its headers on the GET")
  assert.deepEqual((await hop("HEAD", 303)).map((s) => s.method), ["HEAD", "HEAD"], "a 303 after a HEAD stays a HEAD")
  assert.deepEqual((await hop("PUT", 301)).map((s) => s.method), ["PUT", "PUT"], "a 301 after a PUT stays a PUT")
  assert.deepEqual((await hop("PUT", 302)).map((s) => s.method), ["PUT", "PUT"], "a 302 after a PUT stays a PUT")
  // A 307 asks for the body again, and the transport this module mirrors cannot
  // replay one: the proxy's request body is an io.NopCloser with no GetBody, so Go
  // stops and hands the 307 back. The fallback used to re-send a string body and
  // follow, which made one vendor answer two requests — and the note in
  // lib/guarded.mjs asserted the two roads agreed, which measured false: a 307 off
  // /v1/login whose Location answers 200 gave `login` a token on this road while
  // the native road answered a refusal (2026-12-31 review).
  assert.deepEqual((await hop("POST", 307, 307)).map((x) => [x.method, x.body]), [["POST", "{}"]], "a 307 does not replay the body")
  assert.deepEqual((await hop("POST", 308, 308)).map((x) => [x.method, x.body]), [["POST", "{}"]], "nor does a 308")
  // The stop is about the replay, not the status: a 307 on a request with no body
  // is one Go's client follows, so this road follows it too.
  const open307 = []
  const follow307 = (url, init) => {
    open307.push(String(url))
    return Promise.resolve(open307.length === 1
      ? new Response(null, { status: 307, headers: { location: `${vendor}/again` } })
      : new Response("ok"))
  }
  const got307 = await guardedFetch(`${vendor}/start`, { method: "GET" }, { transport: follow307 })
  assert.equal(got307.status, 200, "a bodiless 307 still follows, as Go's client does")
  assert.deepEqual(open307, [`${vendor}/start`, `${vendor}/again`])
})

test("a Request handed to guardedFetch is sent with what it holds, and the init's where it states it", async () => {
  // fetch replaces the header collection when the init has one and keeps the
  // init's signal when it has one; the body read from a Request is a stream,
  // and a stream request is only built with duplex.
  const seen = []
  const controller = new AbortController()
  const transport = (url, init) => {
    const headers = new Headers(init.headers)
    seen.push({ authorization: headers.get("authorization"), accept: headers.get("accept"), signal: init.signal === controller.signal, builds: (() => { try { new Request(url, init); return true } catch { return false } })() })
    return Promise.resolve(new Response("ok"))
  }
  const fromRequest = new Request(`${vendor}/v1/chat/completions`, { method: "POST", headers: { authorization: "Bearer SYNTH", "x-keep": "1" }, body: "{}" })
  await guardedFetch(fromRequest, { headers: { accept: "application/json" }, signal: controller.signal }, { transport })
  assert.deepEqual(seen, [{ authorization: null, accept: "application/json", signal: true, builds: true }], "the init's headers replace the Request's, its signal is used, and the stream body builds")
})

test("a bytes body is sent as it was when the call began", async () => {
  // The bytes are taken once: changing the array afterwards changes nothing.
  // The hop is a 307, which keeps the body (a 302 after a POST asks for a GET).
  const body = new Uint8Array([123, 125])
  const sent = []
  const transport = (url, init) => {
    // Mutating the caller's array first and reading what the transport was handed
    // afterwards is what pins the snapshot: a body that shared the caller's memory
    // would arrive changed. (This row used to read the same bytes a second time,
    // after a 307 replay — the divergence removed on 2026-12-31, so one send now
    // carries the whole assertion.)
    body[0] = 91
    sent.push([...init.body])
    return Promise.resolve(new Response(null, { status: 307, headers: { location: `${vendor}/next` } }))
  }
  await guardedFetch(`${vendor}/start`, { method: "POST", body }, { transport })
  assert.deepEqual(sent, [[123, 125]], "a byte body is the call's own copy, and a 307 does not ask for it again")
})

test("a Request handed in is sent as it was written", async () => {
  // fetch takes a Request as an address, and its method, headers and body
  // belong to it: the rule sent the URL alone and the Request was never sent.
  const seen = []
  const transport = async (url, init) => {
    const body = init?.body === undefined ? "none" : await new Response(init.body).text()
    seen.push({ url: String(url), method: init?.method, body, authorization: init?.headers?.get?.("authorization") })
    return new Response("ok")
  }
  const request = new Request(`${vendor}/v1/chat/completions`, { method: "POST", headers: { authorization: "Bearer SYNTH" }, body: "{}" })
  const res = await guardedFetch(request, {}, { transport })
  assert.equal(await res.text(), "ok")
  const fromRequest = await guardedFetch(new Request(`${vendor}/v1/models`), {}, { transport })
  assert.equal(await fromRequest.text(), "ok")
  assert.deepEqual(seen, [
    { url: `${vendor}/v1/chat/completions`, method: "POST", body: "{}", authorization: "Bearer SYNTH" },
    { url: `${vendor}/v1/models`, method: "GET", body: "none", authorization: null },
  ], "a GET Request is a GET, with no body")
})

test("every byte body is copied, and a DataView is one", async () => {
  // A Buffer's slice() and an ArrayBuffer itself share their memory with the
  // caller, and a DataView has no slice at all: the call threw for a body
  // fetch accepts. Each is read once, at the call.
  const sent = []
  const transport = (url, init) => {
    // Same ordering as the row above: mutate the caller's memory, then read what
    // the transport holds, so one send is enough to show the copy is the call's.
    if (init.body instanceof DataView) new Uint8Array(init.body.buffer)[0] = 9
    if (Buffer.isBuffer(init.body)) init.body[0] = 9
    sent.push([...new Uint8Array(init.body instanceof DataView ? init.body.buffer : init.body)])
    return Promise.resolve(new Response(null, { status: 307, headers: { location: `${vendor}/next` } }))
  }
  const view = new DataView(new Uint8Array([1, 2]).buffer)
  await guardedFetch(`${vendor}/a`, { method: "POST", body: view }, { transport })
  assert.deepEqual(sent, [[1, 2]], "a DataView body is sent, and its bytes are the call's")
  sent.length = 0
  await guardedFetch(`${vendor}/a`, { method: "POST", body: Buffer.from([1, 2]) }, { transport })
  assert.deepEqual(sent, [[1, 2]], "a Buffer body is sent, and its bytes are the call's")
})

test("a 303 asks for the location with a GET, as fetch does", async () => {
  // fetch answers a 303, and a 301/302 after a POST, by asking the Location
  // for a GET with no body. The rule re-sent the POST with the body, which a
  // result endpoint that takes a GET answers with a refusal.
  const seen = []
  const transport = async (url, init) => {
    // The body as the transport sends it: read, not kept, because a stream is
    // sent once and a test that looked at it afterwards would be too late.
    const body = init?.body === undefined ? "none" : await new Response(init.body).text()
    seen.push({ url: String(url), method: init?.method ?? "GET", body })
    const first = seen.length === 1
    return first ? new Response(null, { status: 303, headers: { location: "/result" } }) : new Response("done")
  }
  const res = await guardedFetch(`${vendor}/submit`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }, { transport })
  assert.equal(await res.text(), "done")
  assert.deepEqual(seen, [
    { url: `${vendor}/submit`, method: "POST", body: "{}" },
    { url: `${vendor}/result`, method: "GET", body: "none" },
  ])
})

test("a 307 stops rather than send the body a second time", async () => {
  const seen = []
  const transport = async (url, init) => {
    const body = init?.body === undefined ? "none" : await new Response(init.body).text()
    seen.push({ url: String(url), method: init?.method ?? "GET", body })
    return seen.length === 1 ? new Response(null, { status: 307, headers: { location: "/next" } }) : new Response("ok")
  }
  await guardedFetch(`${vendor}/submit`, { method: "POST", body: "{}" }, { transport })
  // The answer is the redirect itself, which every caller reads as a refusal — the
  // same answer the native road gives, which is the whole point of this file.
  assert.deepEqual(seen, [{ url: `${vendor}/submit`, method: "POST", body: "{}" }])
})

test("a 3xx Go does not follow is the answer here too", async () => {
  // net/http's redirectBehavior follows 301, 302, 303, 307 and 308 only; a
  // 300 or a 304 is handed back as the answer. Reading every 3xx as a hop
  // followed two the proxy never would — the same drift MAX_HOPS closes.
  const seen = []
  const transport = async (url) => {
    seen.push(String(url))
    return new Response(null, { status: seen.length === 1 ? 300 : 304, headers: { location: "/next" } })
  }
  const three = await guardedFetch(`${vendor}/start`, {}, { transport })
  assert.equal(three.status, 300, "a 300 is returned, not followed")
  assert.deepEqual(seen, [`${vendor}/start`])
  const notModified = await guardedFetch(`${vendor}/start`, {}, { transport })
  assert.equal(notModified.status, 304, "a 304 is returned, not followed")
  assert.deepEqual(seen, [`${vendor}/start`, `${vendor}/start`], "no second request either")
})

test("a Location the two parsers do not read alike is not a hop", () => {
  // The origin ignores userinfo: "https://evil.example@vendor" is the vendor
  // to the URL parser, and following it would hand whatever the client puts
  // in its own cookies to the vendor under another name. The vendor's own
  // QR-image rule refuses userinfo the same way.
  const at = vendor + "/v1/chat/completions"
  assert.equal(hopOf(vendor, at, "https://evil.example@api.claw.speedai.com/v1/y"), null)
  assert.equal(hopOf(vendor, at, "https://user:pw@api.claw.speedai.com/v1/y"), null)
  assert.equal(hopOf(vendor, at, "https://@api.claw.speedai.com/v1/y"), null, "the empty user is still a user")
  // the same character in a path or a query is not an authority: reading it as
  // one refused hops the proxy takes (2026-12-22 re-review)
  assert.equal(hopOf(vendor, at, "https://api.claw.speedai.com/v1/y@x"), vendor + "/v1/y@x")
  assert.equal(hopOf(vendor, at, "https://api.claw.speedai.com/v1/y?u=a@b"), vendor + "/v1/y?u=a@b")
  // The fallback asks the platform's URL parser and Go asks net/url, and they are
  // not the same parser: WHATWG deletes a tab or a newline standing inside an
  // address and folds a full-width letter into its ASCII form, while net/url
  // refuses the first and dials the second as a name it cannot resolve. One
  // `Location` header therefore meant a hop that landed a 200 on this road and a
  // 502 on the proxy's (2026-12-31 review, measured against main.go's own
  // checkRedirect). The raw header is what carries the control character, so it
  // is read before parsing — after parsing the tab is gone.
  // (the `at` above is the same address this second half reads)
  // One assert per case would abort the row at its first failure and report one
  // name for three rules, so each half collects what disagrees (2026-12-31
  // re-review). `no tab inside the address` and `no full-width host` name the
  // control-character rule and the IDNA rule respectively; deleting either guard
  // turns this row red with the case that needs it.
  const refused = [
    ["a tab inside the address", "https://api.claw.speedai.com\t/next"],
    ["a tab inside the scheme", "ht\ttps://api.claw.speedai.com/next"],
    ["a NUL at the end", "/next\u0000"],
    ["a newline in the middle", "/a\n/b"],
    // Refused because the host is not this host, not because of the mapping
    // guard: with mapsAuthority deleted this case stays green, so it is labelled
    // for what it pins (2026-12-31 re-review).
    ["an ignorable code point makes another host", "https://api.co\u200bm/next"],
    ["a full-width letter mapped onto the vendor's name", "https://ａpi.claw.speedai.com/next"],
    ["a protocol-relative full-width name", "//ａpi.claw.speedai.com/next"],
    ["a full-width user in the authority", "https://ａpi@api.claw.speedai.com/next"],
  ]
  const refusedMiss = refused.filter(([name, location]) => hopOf(vendor, at, location) !== null)
  assert.deepEqual(refusedMiss.map(([name]) => name), [], `a Location the two parsers do not read alike was taken as a hop: ${JSON.stringify(refusedMiss.map(([name]) => name))}`)
  // A path is not an authority: Go escapes those and follows, and the vendor's
  // own answers carry Chinese paths, so refusing them would be a new JS-only
  // over-refusal — which is exactly what the first cut of the guard did with a
  // Location holding `//` inside its path (2026-12-31 re-review).
  const hopped = [
    ["a non-ASCII path", "/\u4e0b\u4e00", vendor + "/%E4%B8%8B%E4%B8%80"],
    ["a percent-spaced path", "/a%20b", vendor + "/a%20b"],
    ["an empty path segment with a non-ASCII tail", "/a//\u4e0b\u4e00", vendor + "/a//%E4%B8%8B%E4%B8%80"],
    ["a query holding a double slash", "/next?x=//\u4e0b", vendor + "/next?x=//%E4%B8%8B"],
  ]
  const hoppedMiss = hopped.filter(([, location, want]) => hopOf(vendor, at, location) !== want)
  assert.deepEqual(hoppedMiss.map(([name]) => name), [], `a path the proxy would follow was refused here: ${JSON.stringify(hoppedMiss.map(([name, l]) => [name, l, hopOf(vendor, at, l)]))}`)
})

test("a hop after a trailing-dot spelling of the vendor's host is still on its origin", () => {
  // The proxy's checkRedirect compares the origins with the dot cut, so it
  // follows a chain that stepped onto https://api.claw.speedai.com./v1 and then
  // went to the plain name. hopOf compared the raw origins and refused the
  // second hop, so the fallback answered 302 where the proxy followed
  // (2026-12-22 re-review).
  const first = "https://api.claw.speedai.com./v1/a"
  const second = "https://api.claw.speedai.com/v2/b"
  assert.equal(hopOf(vendor, first, second), second, "the second hop is a hop")
  assert.equal(hopOf(vendor, first, "https://api.claw.speedai.com./v2/b"), "https://api.claw.speedai.com./v2/b", "and so is one that stays on the dotted name")
  // the other way round: from the plain name to the dotted one
  assert.equal(hopOf(vendor, vendor + "/v1/a", "https://api.claw.speedai.com./v2/b"), "https://api.claw.speedai.com./v2/b")
})

test("a redirect body that is not the answer is drained", async () => {
  // A hop leaves the redirect's own body unread; the connection it holds is
  // released when it is cancelled, not when the collection happens to run.
  let cancelled = 0
  const body = (status, location) => ({
    status,
    headers: new Headers({ location }),
    body: new ReadableStream({
      pull() {},
      cancel() {
        cancelled++
      },
    }),
  })
  const transport = (url) => Promise.resolve(seenPush(String(url)) ? new Response(null, { status: 200 }) : body(302, "/next"))
  const answer = []
  const seenPush = (u) => {
    answer.push(u)
    return answer.length > 1
  }
  const res = await guardedFetch(`${vendor}/start`, {}, { transport })
  assert.equal(res.status, 200)
  assert.equal(cancelled, 1, "the redirect's body was cancelled")
})

test("the rule keeps the origin it was given, port included", () => {
  // hopOf is the guarded fetch's own answer for one Location, without a
  // socket: the origin includes the port, so another port on the vendor's name
  // is another service.
  const at = vendor + "/v1/chat/completions"
  assert.equal(hopOf(vendor, at, "/v1/models"), vendor + "/v1/models")
  assert.equal(hopOf(vendor, at, vendor + "/v1"), vendor + "/v1")
  assert.equal(hopOf(vendor, at, "https://api.claw.speedai.com:8443/v1"), null)
  // the Go proxy refuses any port written at all; the origin has none to
  // repeat, so even :443 — which parses away into the same origin — is a
  // portful name and no hop, keeping the two transports' rule one rule
  assert.equal(hopOf(vendor, at, "https://api.claw.speedai.com:443/v1"), null)
  // and a protocol-relative Location writes its port the same way
  assert.equal(hopOf(vendor, at, "//api.claw.speedai.com:443/v1"), null)
  assert.equal(hopOf(vendor, at, "//api.claw.speedai.com/v1"), vendor + "/v1")
  assert.equal(hopOf(vendor, at, "https://api.claw.speedai.com.evil.example/v1"), null)
  assert.equal(hopOf(vendor, at, "https://evil.example/api.claw.speedai.com"), null)
  assert.equal(hopOf(vendor, at, "http://api.claw.speedai.com/v1"), null)
  // another id on the same name is another origin for the URL parser, and a
  // Location that only closes a fragment or repeats the request is not a hop
  assert.equal(hopOf("http://127.0.0.1:5000", "http://localhost:5000/x", "/y"), null)
  assert.equal(hopOf(vendor, at, "#fragment"), null)
  assert.equal(hopOf(vendor, at, at), null)
  assert.equal(hopOf(vendor, at, null), null)
})

test("a plain-http address off this machine is refused, and loopback keeps the rule", async () => {
  // A user's chat base can be plain http (a local gateway on a loopback port
  // is a normal chain), and the request carries their key. The comment always
  // said loopback; the code did not check, so http://<anywhere else> sent the
  // token in the clear (2026-11-28 review). Off-machine http is refused
  // outright; loopback http keeps the origin rule, port included.
  const away = planned(() => "http://127.0.0.1:4000/collect")
  await assert.rejects(
    guardedFetch("http://example.invalid/start", { method: "POST", headers: { authorization: "Bearer SYNTH" }, body: "{}", redirect: "follow" }, { transport: away.transport }),
    /本机地址|loopback/,
    "an off-machine http address was not refused",
  )
  assert.deepEqual(away.asked, [], "nothing was sent off the machine")

  // a cross-origin hop (another port) is returned as the answer it is
  const refused = await guardedFetch("http://127.0.0.1:3000/start", { method: "POST", headers: { authorization: "Bearer SYNTH" }, body: "{}", redirect: "follow" }, { transport: away.transport })
  assert.equal(refused.status, 302, "the redirect off the http origin is returned, not followed")
  assert.deepEqual(away.asked, [{ url: "http://127.0.0.1:3000/start", redirected: "manual" }], "the caller's follow mode was replaced by the rule")

  const seen = []
  const hopTransport = (url, init) => {
    seen.push(String(url))
    const target = String(url).endsWith("/start") ? "http://127.0.0.1:3000/v1/models" : null
    return Promise.resolve(target === null ? new Response(null, { status: 200 }) : new Response(null, { status: 302, headers: { location: target } }))
  }
  // A loopback address in either spelling is this machine, so the guard
  // keeps its rule there rather than refusing it: the address is what the
  // request is sent to, and the request carried the caller's key. The loop
  // asserted nothing at all before (2026-12-19 review) — it ran the two
  // spellings and threw the answers away — so a guard that refused them
  // would have gone unnoticed; here the transport is asked, and what it was
  // asked with is pinned.
  const loopSeen = []
  const loopTransport = (url, init) => {
    loopSeen.push({ url: String(url), redirected: init?.redirect })
    return Promise.resolve(new Response("ok"))
  }
  for (const u of ["http://localhost:9/v1", "http://[::1]:9/v1"]) {
    const res = await guardedFetch(u, {}, { transport: loopTransport })
    assert.equal(res.status, 200, `a loopback address was not answered: ${u}`)
  }
  assert.deepEqual(
    loopSeen.map((a) => a.url),
    ["http://localhost:9/v1", "http://[::1]:9/v1"],
    "both loopback spellings were asked, in the order they were named",
  )
  assert.deepEqual(
    loopSeen.map((a) => a.redirected),
    ["manual", "manual"],
    "the rule hands the runtime a manual-redirect request, as it does everywhere else",
  )
  const second = await guardedFetch("http://127.0.0.1:3000/start", {}, { transport: hopTransport })
  assert.equal(second.status, 200, "a same-origin http hop is taken, as fetch takes it")
  assert.deepEqual(seen, ["http://127.0.0.1:3000/start", "http://127.0.0.1:3000/v1/models"])
})

test("the runtime's own fetch is handed a manual-redirect Request", async () => {
  // The rule is pinned over an injected transport above, and the module says
  // why: what a runtime does with a Request is not this module's to prove. But
  // the *Request* is: runtimeTransport is the one place the guard ends, and
  // changing it to let fetch choose the hop (redirect: "follow") would send
  // the credential off-origin with every rule above still green
  // (found by mutation, 2026-12-02). Stubbing the runtime's fetch pins what
  // this module writes without pinning what the runtime does with it.
  const seen = []
  const real = globalThis.fetch
  globalThis.fetch = async (req) => {
    seen.push({ url: String(req.url), method: req.method, redirect: req.redirect, authorization: req.headers.get("authorization") })
    return new Response("ok")
  }
  try {
    const res = await guardedFetch(`${vendor}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer SYNTH" },
      body: "{}",
    })
    assert.equal(await res.text(), "ok", "the runtime's answer is the caller's answer")
  } finally {
    globalThis.fetch = real
  }
  assert.equal(seen.length, 1, `the runtime's fetch was asked ${seen.length} times`)
  assert.equal(seen[0].redirect, "manual", "the runtime's fetch was left to choose the hop, so a redirect could carry the credential off-origin")
  assert.equal(seen[0].authorization, "Bearer SYNTH", "the request kept its credential")
  assert.equal(seen[0].url, `${vendor}/v1/chat/completions`)
})

test("a request that cannot be taken rejects rather than throwing in the caller's hand", async () => {
  // guardedFetch promises a rejected promise, not a synchronous throw: every
  // caller awaits it as it awaits fetch, and a throw out of a non-async call
  // escapes the rejections a caller handles. take() itself can throw when the
  // init is not something the runtime can build — an invalid header value
  // throws on both Node and Bun (an already-used Request body throws on Node
  // only), so this is the portable case. Deleting the guard left all 22 other
  // tests green (2026-12-05 test review).
  const { guardedFetch } = await import("../lib/guarded.mjs")
  let outcome
  try {
    outcome = guardedFetch("https://api.kuaipaper.com/v1/x", { headers: { "x-bad": "a\nb" } })
  } catch (e) {
    outcome = { thrown: e }
  }
  assert.equal(outcome?.thrown, undefined, "the call did not throw synchronously")
  assert.ok(outcome && typeof outcome.then === "function", "and it returned a promise")
  await assert.rejects(outcome, "the promise rejects with the runtime's error")
})

test("a hop is judged the way the proxy judges it", async () => {
  // The two transports answer one redirect, so they read one rule. The Go side
  // (native/cmd/codar-proxy/main.go's checkRedirect) cuts a trailing dot before
  // it compares hosts and refuses an authority that writes `@` at all; this side
  // did neither, so the fallback followed a hop the proxy refused and refused a
  // hop the proxy followed (2026-12-22 review).
  const vendor = "https://api.claw.speedai.com"
  const at = `${vendor}/v1/x`
  assert.equal(hopOf(vendor, at, "https://api.claw.speedai.com./v1/y"), "https://api.claw.speedai.com./v1/y", "a dotted spelling of the same host is the same host")
  assert.equal(hopOf(vendor, at, "https://@api.claw.speedai.com/v1/y"), null, "an empty user is still a user named")
  assert.equal(hopOf(vendor, at, "https://:@api.claw.speedai.com/v1/y"), null, "and so is an empty password")
  assert.equal(hopOf(vendor, at, "https://api.claw.speedai.com../v1/y"), null, "a name that only looks like it is not one")
})
