// The plugin's side of the native proxy protocol, against a socket of its
// own: what it sends (Host, the two vendor headers, the token, the body) and
// how it reads each way a response body can be framed. The binary itself is
// tested next to it, in native/cmd/codar-proxy/main_test.go; nothing here
// spawns it, so the suite runs on a checkout with no build.

import assert from "node:assert/strict"
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process"
import { test } from "node:test"
import { createServer } from "node:net"
import { createServer as createServer2 } from "node:http"
import {appendFileSync, chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { binaryPath, chatFetch, closeProxy, hosts, officialURL, proxyFetch, sendVia } from "../lib/native.mjs"
import { binaryFile } from "../native/binary-name.mjs"
import { sha256Of } from "../scripts/build-native.mjs"
import { binaryName as builtName, BUILD_MANIFEST, BUILD_SEAL, buildDir, buildTargets, inspectTarget, manifestProblems, missingTargets, newestSourceMtime, recordBuild, sealPath, sealProblems, sourceHash, SOURCE_MARKER, toolchainFor, writeSeal } from "../scripts/build-native.mjs"

const here = dirname(fileURLToPath(import.meta.url))

// headerFor is a stand-in executable header: the platform's magic plus the
// machine field the gate reads, so a fixture can claim "an arm64 build"
// without a toolchain. The magic alone would not say which architecture.
const headerFor = (os, arch) => {
  const header = Buffer.alloc(128)
  if (os === "linux") {
    Buffer.from([0x7f, 0x45, 0x4c, 0x46]).copy(header)
    header[4] = 2
    header.writeUInt16LE(arch === "arm64" ? 0xb7 : 0x3e, 18)
  } else if (os === "darwin") {
    Buffer.from([0xcf, 0xfa, 0xed, 0xfe]).copy(header)
    header.writeUInt32LE(arch === "arm64" ? 0x0100000c : 0x01000007, 4)
  } else {
    Buffer.from([0x4d, 0x5a]).copy(header)
    header.writeUInt32LE(0x40, 0x3c)
    Buffer.from("PE\0\0", "latin1").copy(header, 0x40)
    header.writeUInt16LE(0x8664, 0x44)
  }
  return header
}

// Windows has no unix sockets to bind here (listen answers EACCES), and
// these tests speak the proxy's unix transport. The loopback TCP transport
// the proxy uses on Windows has its own test, which runs everywhere.
const stubbornAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const NO_UNIX = { skip: process.platform === "win32" }

// listen answers every connection with handler(bytes, socket) and gives back
// a Unix socket path to send to.
async function listen(handler) {
  const dir = mkdtempSync(join(tmpdir(), "codar-native-test-"))
  const path = join(dir, "proxy.sock")
  const all = new Set()
  const server = createServer((socket) => {
    all.add(socket)
    let buf = Buffer.alloc(0)
    socket.on("data", (d) => {
      buf = Buffer.concat([buf, d])
      const end = buf.indexOf("\r\n\r\n")
      if (end < 0) return
      const head = buf.subarray(0, end).toString("latin1")
      const rest = buf.subarray(end + 4)
      const length = Number(/content-length: *(\d+)/i.exec(head)?.[1] ?? 0)
      if (rest.length < length) return
      handler({ head, body: rest.subarray(0, length) }, socket)
    })
  })
  await new Promise((r) => server.listen(path, r))
  return {
    path,
    // Every connection this listener accepted is destroyed on close: a test
    // that failed to let go of its socket would otherwise keep the process —
    // and so the whole run — waiting on it.
    close: () =>
      new Promise((r) => {
        server.close(() => (rmSync(dir, { recursive: true, force: true }), r()))
        for (const socket of all) socket.destroy()
      }),
    // open counts the connections nothing has closed yet.
    get open() {
      return [...all].filter((s) => !s.destroyed).length
    },
  }
}

const request = (path, init = {}) => sendVia({ transport: "unix", address: path }, new URL("https://api.claw.speedai.com/v1/codar/models"), init)

test("the request carries the vendor's Host, the two vendor headers and the body", NO_UNIX, async () => {
  let seen
  const s = await listen((r, socket) => {
    seen = r
    socket.end("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 12\r\n\r\n{\"code\":200}")
  })
  try {
    const ans = await request(s.path, {
      method: "POST",
      headers: { authorization: "Bearer tok", "content-type": "application/json", "user-agent": "ignored" },
      body: JSON.stringify({ username: "u" }),
    })
    assert.equal(ans.status, 200)
    assert.deepEqual(JSON.parse(await ans.text()), { code: 200 })
    const lines = seen.head.split("\r\n")
    assert.equal(lines[0], "POST /v1/codar/models HTTP/1.1")
    const names = lines.slice(1).map((l) => l.slice(0, l.indexOf(":")))
    assert.deepEqual(names.sort(), ["Authorization", "Connection", "Content-Length", "Content-Type", "Host"])
    assert.equal(lines.find((l) => l.startsWith("Host:")), "Host: api.claw.speedai.com")
    assert.deepEqual(JSON.parse(seen.body.toString()), { username: "u" })
  } finally {
    await s.close()
  }
})

test("a byte view leaves as its own bytes, whatever kind of view it is", NO_UNIX, async () => {
  // fetch sends the bytes a view spans; Buffer.from(view) reads a DataView's
  // byte-length field instead, so a DataView went out empty and a typed
  // array went out as its joined numbers. A declared-writable body never
  // falls back, so the wrong bytes were the request.
  const sent = []
  const s = await listen((r, socket) => {
    sent.push(r.body)
    socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}")
  })
  try {
    const backing = new Uint8Array([0xaa, 0x11, 0x22, 0xbb])
    const cases = [
      { body: new DataView(backing.buffer, 1, 2), want: "1122" },
      { body: new Uint16Array([0x1234]), want: "3412" },
      { body: new Uint8Array(backing.buffer, 1, 2), want: "1122" },
      { body: backing.buffer, want: "aa1122bb" },
    ]
    for (const c of cases) {
      const ans = await request(s.path, { method: "POST", body: c.body })
      assert.equal(ans.status, 200)
      assert.equal(Buffer.from(sent.at(-1)).toString("hex"), c.want, `${c.body.constructor.name} left as the wrong bytes`)
    }
  } finally {
    await s.close()
  }
})

// fakeProxyEcho writes the body it received to FAKE_PROXY_LOG, one hex line
// per request, so a test can see the bytes that reached the wire.
const fakeProxyEcho = `#!/usr/bin/env node
// The real proxy stops when its stdin closes (main.go drains os.Stdin, and the
// transport spawns it with a pipe for exactly that reason). A stand-in that
// does not watch stdin outlives every run that starts one: twenty-five of them
// were still alive on this machine on 2026-12-11, the oldest four days old,
// each holding two sockets whose peer was gone. So the stand-in keeps the same
// contract as the thing it stands in for.
process.stdin.on("end", () => process.exit(0))
process.stdin.on("error", () => process.exit(0))
process.stdin.resume()
// The real proxy stops when its stdin closes (main.go drains os.Stdin, and the
// transport spawns it with a pipe for exactly that reason). A stand-in that
// does not watch stdin outlives every run that starts one: twenty-five of them
// were still alive on this machine on 2026-12-11, the oldest four days old,
// each holding two sockets whose peer was gone. So the stand-in keeps the same
// contract as the thing it stands in for.
import { createServer } from "node:net"
import { appendFileSync, rmSync, writeFileSync } from "node:fs"
const argv = process.argv.slice(2)
const arg = (n) => argv[argv.indexOf(n) + 1]
const transport = arg("-listen")
const address = arg("-address")
const ready = arg("-ready")
if (transport === "unix") rmSync(address, { force: true })
const server = createServer((socket) => {
  let buf = Buffer.alloc(0)
  socket.on("error", () => {})
  socket.on("data", (d) => {
    buf = Buffer.concat([buf, d])
    const end = buf.indexOf("\\r\\n\\r\\n")
    if (end < 0) return
    const head = buf.subarray(0, end).toString("latin1")
    const length = Number(/content-length: *(\\d+)/i.exec(head)?.[1] ?? 0)
    const rest = buf.subarray(end + 4)
    if (rest.length < length) return
    appendFileSync(process.env.FAKE_PROXY_LOG, rest.subarray(0, length).toString("hex") + "\\n")
    socket.end("HTTP/1.1 200 OK\\r\\nContent-Length: 2\\r\\n\\r\\n{}")
  })
})
server.listen(address, () => writeFileSync(ready, JSON.stringify({ transport, address, pid: String(process.pid), ...(process.env.CODAR_PROXY_NONCE ? { nonce: process.env.CODAR_PROXY_NONCE } : {}) })))
`

test("a byte body is snapshotted at the call, though the proxy starts first", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1" }, async () => {
  // fetch takes a body's bytes when it is called. The proxy transport copies
  // them — but only once the proxy is up, and starting it is an await. A
  // caller that reuses its buffer right after the call changed the request
  // while the proxy was starting; the copy has to happen at the call itself.
  const dir = mkdtempSync(join(tmpdir(), "codar-native-snap-"))
  const bin = join(dir, "fake-proxy.mjs")
  const log = join(dir, "body.log")
  writeFileSync(bin, fakeProxyEcho)
  chmodSync(bin, 0o755)
  const saved = { bin: process.env.CODAR_PROXY_BIN, log: process.env.FAKE_PROXY_LOG }
  process.env.CODAR_PROXY_BIN = bin
  process.env.FAKE_PROXY_LOG = log
  try {
    // a fresh start, so this run's proxy is the one that logs
    await closeProxy()
    const bytes = new Uint8Array([0x01, 0x02, 0x03])
    const pending = proxyFetch("https://api.claw.speedai.com/v1/codar/models", { method: "POST", body: bytes })
    bytes.fill(0xff)
    const ans = await pending
    assert.equal(ans.status, 200)
    assert.equal(readFileSync(log, "utf8").trim(), "010203", "the bytes at the call are the bytes sent")
  } finally {
    if (saved.bin === undefined) delete process.env.CODAR_PROXY_BIN
    else process.env.CODAR_PROXY_BIN = saved.bin
    if (saved.log === undefined) delete process.env.FAKE_PROXY_LOG
    else process.env.FAKE_PROXY_LOG = saved.log
    await closeProxy()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a byte body is snapshotted when the request is made, as fetch takes one", NO_UNIX, async () => {
  // The socket writes the body when it connects, one turn later. A body that
  // is a view of the caller's buffer was read at that write, so a caller
  // reusing its buffer right after the call changed the bytes on the wire.
  // fetch takes the byte-sequence snapshot at call time; so does this.
  let body
  const s = await listen((r, socket) => {
    body = Buffer.from(r.body)
    socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}")
  })
  try {
    const bytes = new Uint8Array([0x01, 0x02, 0x03])
    const pending = request(s.path, { method: "POST", body: bytes })
    bytes.fill(0xff)
    const ans = await pending
    assert.equal(ans.status, 200)
    assert.equal(body.toString("hex"), "010203", "the bytes at the call are the bytes sent")
  } finally {
    await s.close()
  }
})

test("a TCP-mode request carries the token and nothing the vendor would see", async () => {
  let head = ""
  const server = createServer((socket) => {
    socket.once("data", (d) => {
      head = d.toString("latin1")
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}")
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  try {
    const info = { transport: "tcp", address: `127.0.0.1:${server.address().port}`, token: "s3cret" }
    const ans = await sendVia(info, new URL("https://api.claw.speedai.com/v1/codar/models"), {})
    assert.equal(ans.status, 200)
    assert.match(head, /X-Codar-Proxy-Token: s3cret/)
    assert.match(head, /Host: api\.claw\.speedai\.com/)
  } finally {
    await new Promise((r) => server.close(r))
  }
})

test("a chunked answer is read to its last chunk", NO_UNIX, async () => {
  const s = await listen((r, socket) => {
    // no close from this side: the client must let go of the socket once the
    // terminal chunk has arrived, not wait for the far side to hang up
    socket.on("error", () => {})
    socket.write(
      "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n" +
        "5\r\nhello\r\n" +
        "6\r\n world\r\n" +
        "0\r\n\r\n",
    )
  })
  try {
    const ans = await request(s.path)
    assert.equal(await ans.text(), "hello world")
    // the stream readAnswer uses sees the same bytes
    const reader = ans.body.getReader()
    const chunks = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(Buffer.from(value))
    }
    assert.equal(Buffer.concat(chunks).toString(), "hello world")
    for (let i = 0; i < 200 && s.open > 0; i++) await new Promise((r) => setTimeout(r, 10))
    assert.equal(s.open, 0, "the plugin closed the connection once the answer was complete")
  } finally {
    await s.close()
  }
})

test("a chat request writes the credential and version its own SDK uses, and nothing else", NO_UNIX, async () => {
  // The vendor's Anthropic models authenticate with X-Api-Key and state
  // Anthropic-Version; a proxy that forwarded only Authorization and
  // Content-Type would strip both and the request would arrive with no
  // credential at all. Everything else the caller set is still dropped, so the
  // desktop's own shape is what leaves.
  let seen
  const s = await listen((r, socket) => {
    seen = r
    socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}")
  })
  try {
    await request(s.path, {
      method: "POST",
      headers: {
        "x-api-key": "sk-ant",
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
        accept: "text/event-stream",
        "user-agent": "Bun/1",
        "x-magpie-session": "no",
      },
      body: "{}",
    })
    const names = seen.head
      .split("\r\n")
      .slice(1)
      .map((l) => l.slice(0, l.indexOf(":")))
      .sort()
    assert.deepEqual(names, ["Anthropic-Version", "Connection", "Content-Length", "Content-Type", "Host", "X-Api-Key"])
    assert.match(seen.head, /X-Api-Key: sk-ant/)
  } finally {
    await s.close()
  }
})

test("a streamed answer reaches the reader before the vendor has finished", NO_UNIX, async () => {
  // A chat answer is read as it arrives: if the client waited for the last
  // chunk, the host would show a whole answer at once instead of token by
  // token — which is exactly what a buffered read of an event stream does.
  const piece = (text) => `${Buffer.byteLength(text).toString(16)}\r\n${text}\r\n`
  let finished = false
  const s = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n")
    socket.write(piece("data: first\n\n"))
    // the rest comes later: the reader must not be waiting for it
    setTimeout(() => {
      finished = true
      socket.write(piece("data: second\n\n") + "0\r\n\r\n")
    }, 200)
  })
  try {
    const ans = await request(s.path, { stream: true })
    const reader = ans.body.getReader()
    const first = await reader.read()
    assert.equal(Buffer.from(first.value).toString(), "data: first\n\n")
    assert.equal(finished, false, "the first piece arrived while the vendor was still holding the rest")
    const rest = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      rest.push(Buffer.from(value))
    }
    assert.equal(Buffer.concat(rest).toString(), "data: second\n\n")
    // nothing was kept behind the reader: a streamed answer has no text form
    await assert.rejects(ans.text(), /was streamed/)
  } finally {
    await s.close()
  }
})

test("an answer the proxy does not carry is left to the ordinary fetch", async () => {
  // chatFetch must not fail a conversation because the native transport is
  // missing: a URL outside the official hosts goes out on fetch, unchanged.
  const server = createServer2((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" })
    res.end("from fetch")
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  try {
    const url = `http://127.0.0.1:${server.address().port}/v1/chat/completions`
    const ans = await chatFetch(url, { method: "POST", body: "{}" })
    assert.equal(await ans.text(), "from fetch")
  } finally {
    await new Promise((r) => server.close(r))
  }
})

test("a refused streamed answer is still readable as the vendor's own JSON", NO_UNIX, async () => {
  // A chat request streams; its refusal is a short JSON document, and the host
  // reads it with text()/json() to quote the vendor's sentence. While every
  // streamed answer refused text(), the reason was lost behind "was streamed".
  const body = '{"detail":{"code":"account_restricted","message":"restricted"}}'
  const s = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write(`HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n`)
    socket.write(`${Buffer.byteLength(body).toString(16)}\r\n${body}\r\n0\r\n\r\n`)
  })
  try {
    const ans = await request(s.path, { stream: true })
    assert.equal(ans.status, 403)
    assert.equal(await ans.json?.().then((j) => j.detail.code), "account_restricted")
  } finally {
    await s.close()
  }

  const sized = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write(`HTTP/1.1 502 Bad Gateway\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
  })
  try {
    const ans = await request(sized.path, { stream: true })
    assert.equal(await ans.text(), body)
  } finally {
    await sized.close()
  }
})

test("a body only fetch knows how to encode leaves through fetch, not a TypeError", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1" }, async () => {
  // sendVia writes a body as bytes. FormData and URLSearchParams are not bytes
  // yet: before the fallback, chatFetch handed them to the native transport,
  // which failed with "The first argument must be of type string or an
  // instance of Buffer". A proxy is started here on purpose, so the native
  // path is the one being declined rather than never reached — and a string
  // body goes over it in the same test, so the fake proxy is proven reachable.
  const dir = mkdtempSync(join(tmpdir(), "codar-native-body-"))
  const bin = join(dir, "fake-proxy.mjs")
  writeFileSync(bin, fakeProxy)
  chmodSync(bin, 0o755)
  const saved = { bin: process.env.CODAR_PROXY_BIN, log: process.env.FAKE_PROXY_LOG }
  const savedFetch = globalThis.fetch
  let stub = 0
  process.env.CODAR_PROXY_BIN = bin
  process.env.FAKE_PROXY_LOG = join(dir, "starts.log")
  globalThis.fetch = async () => {
    stub++
    return new Response("from fetch", { status: 200 })
  }
  try {
    const url = "https://api.claw.speedai.com/v1/chat/completions"
    const form = new FormData()
    form.set("prompt", "hello")
    const f = await chatFetch(url, { method: "POST", body: form })
    assert.equal(await f.text(), "from fetch", "a FormData body was not handed to fetch")
    const u = await chatFetch(url, { method: "POST", body: new URLSearchParams({ a: "1" }) })
    assert.equal(await u.text(), "from fetch", "a URLSearchParams body was not handed to fetch")
    assert.equal(stub, 2, "each body only fetch can encode went to fetch once")
    const plain = await chatFetch(url, { method: "POST", body: "{}" })
    const reader = plain.body.getReader()
    let seen = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      seen += Buffer.from(value).toString()
    }
    assert.match(seen, /fake/, "a byte body still goes over the native transport")
  } finally {
    globalThis.fetch = savedFetch
    if (saved.bin === undefined) delete process.env.CODAR_PROXY_BIN
    else process.env.CODAR_PROXY_BIN = saved.bin
    if (saved.log === undefined) delete process.env.FAKE_PROXY_LOG
    else process.env.FAKE_PROXY_LOG = saved.log
    // the fake proxy is a child of this process and module state points at it:
    // left running, every later proxy test would talk to it instead
    await closeProxy()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("answer headers read through forEach give the callback the collection", NO_UNIX, async () => {
  // fetch hands a Headers as forEach's third argument; a caller that looks up
  // another header inside the callback gets the same answers here. It must be
  // the shim, not the Map behind it: a Headers looks names up without regard
  // to case, and a Map does not.
  const s = await listen((r, socket) => {
    socket.end("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nX-Req-Id: abc\r\nContent-Length: 2\r\n\r\n{}")
  })
  try {
    const ans = await request(s.path)
    const seen = {}
    ans.headers.forEach((value, name, all) => {
      seen[name] = [all.get(name), all.get("Content-Type"), typeof all.forEach]
    })
    assert.deepEqual(seen, {
      "content-type": ["application/json", "application/json", "function"],
      "x-req-id": ["abc", "application/json", "function"],
      "content-length": ["2", "application/json", "function"],
    })
  } finally {
    await s.close()
  }
})

test("an interim 1xx answer is read past, not taken for the answer", NO_UNIX, async () => {
  // 100 Continue and 103 Early Hints are interim: the final head follows on
  // the same connection. Read as the answer, the caller got status 100 with an
  // empty body and the real answer was thrown away — a request that then
  // looked like the vendor had said nothing.
  for (const interim of ["HTTP/1.1 100 Continue\r\n\r\n", "HTTP/1.1 103 Early Hints\r\nLink: </a>\r\n\r\n"]) {
    const s = await listen((r, socket) => {
      socket.on("error", () => {})
      socket.write(`${interim}HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}`)
    })
    try {
      const ans = await request(s.path, { timeoutMs: 2000 })
      assert.equal(ans.status, 200, `${JSON.stringify(interim)} was taken for the answer`)
      assert.equal(await ans.text(), "{}")
    } finally {
      await s.close()
    }
  }

  // 101 switches protocols: this client never asked for an upgrade, so no
  // final head is coming and the bytes after it are not HTTP framing.
  const switched = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\n\r\n")
  })
  try {
    const e = await request(switched.path, { timeoutMs: 2000 }).catch((x) => x)
    assert.match(e?.message ?? "", /unexpected 101/)
  } finally {
    await switched.close()
  }
})

test("a chunk whose data is not followed by CRLF is refused, not read past", NO_UNIX, async () => {
  // Between chunks the wire carries exactly CRLF (RFC 9112 §7.1). Skipping two
  // bytes without reading them took anything for the delimiter, and a peer
  // that wrote something else had its bytes read as the next size line.
  const s = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhelloXX0\r\n\r\n")
  })
  try {
    const e = await request(s.path, { timeoutMs: 2000 }).catch((x) => x)
    assert.equal(e?.message, "codar-proxy: bad chunk delimiter", `a bad delimiter was accepted: ${e}`)
  } finally {
    await s.close()
  }
})

test("a chunked answer cut anywhere—in the size line, a chunk, or the terminal block—reads the same", NO_UNIX, async () => {
  // the body "hello world" in two chunks, with no trailers; written byte by
  // byte so every boundary (size line, data, the trailing CRLF, the "0" line,
  // the final blank line) falls between socket reads
  const wire = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n"
  const s = await listen((r, socket) => {
    socket.on("error", () => {})
    let i = 0
    const step = () => {
      if (socket.destroyed || i >= wire.length) return
      socket.write(wire[i++])
      setTimeout(step, 1)
    }
    step()
  })
  try {
    const ans = await request(s.path)
    const text = await ans.text()
    assert.equal(text, "hello world")
  } finally {
    await s.close()
  }

  // and with trailers after the terminal chunk
  const withTrailers = await listen((r, socket) => {
    socket.end("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\nX-Sum: 1\r\n\r\n")
  })
  try {
    const ans = await request(withTrailers.path)
    assert.equal(await ans.text(), "abc")
  } finally {
    await withTrailers.close()
  }
})

test("an answer with no stated length is read until the socket closes", NO_UNIX, async () => {
  const s = await listen((r, socket) => {
    socket.write("HTTP/1.1 503 Service Unavailable\r\nRetry-After: 3\r\n\r\n{\"detail\":\"busy\"}")
    socket.end()
  })
  try {
    const ans = await request(s.path)
    assert.equal(ans.ok, false)
    assert.equal(ans.status, 503)
    assert.equal(ans.headers.get("retry-after"), "3")
    assert.equal(await ans.text(), '{"detail":"busy"}')
  } finally {
    await s.close()
  }

  // the same, with a length: nothing is owed to the far side once it arrived,
  // so the client lets go even though the far side does not
  const sized = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write("HTTP/1.1 200 OK\r\nContent-Length: 12\r\n\r\n{\"code\":200}")
  })
  try {
    const ans = await request(sized.path)
    assert.equal(await ans.text(), '{"code":200}')
    for (let i = 0; i < 200 && sized.open > 0; i++) await new Promise((r) => setTimeout(r, 10))
    assert.equal(sized.open, 0, "the plugin closed the connection once the answer was complete")
  } finally {
    await sized.close()
  }
})

test("an aborted request rejects as an abort and leaves the socket", NO_UNIX, async () => {
  const s = await listen(() => {}) // answers nothing
  try {
    const ctl = new AbortController()
    const p = request(s.path, { signal: ctl.signal })
    setTimeout(() => ctl.abort(), 20)
    await assert.rejects(p, (e) => e?.name === "AbortError")
  } finally {
    await s.close()
  }
})

test("a signal already aborted rejects as an abort before anything is sent", NO_UNIX, async () => {
  // abort() runs before the connect handlers are attached, and cleanup() reads
  // the deadline. With the deadline declared after that check, this path threw
  // a ReferenceError ("Cannot access 'deadline' before initialization") and
  // left the request as an uncaught ENOENT instead of a clean AbortError.
  const s = await listen(() => {})
  try {
    const ctl = new AbortController()
    ctl.abort()
    const e = await request(s.path, { signal: ctl.signal }).catch((x) => x)
    assert.equal(e?.name, "AbortError", `a pre-aborted request failed with: ${e}`)
  } finally {
    await s.close()
  }
})

// The timeout is the test's own: it moves 9 MiB through a socket, which takes
// about 3.5 s under Bun (Node does it in 0.5 s), and Bun's default per-test
// bound is 5 s — under load the transfer alone ran past it and the failure
// looked like a bug in the transport. The size is the point (it is over the
// 8 MiB buffered cap), so the bound is what gives.
test("a streamed answer is bounded by the smaller of its own cap and the caller's", { ...NO_UNIX, timeout: 60_000 }, async () => {
  // A chat request streams, and its own ceiling is STREAM_ANSWER_BYTES (64 MiB).
  // The stated-length precheck compared against the buffered cap (8 MiB), so a
  // 9 MiB event stream failed with a message about a bound it never reached.
  // The other half of the same rule: a caller's maxBytes is a ceiling for a
  // stream too, and the sentence used to name the minimum while the checks
  // used the streaming ceiling — a 1 KB caller read up to 64 MiB and was told
  // about a 1000-byte bound that had not been applied (2026-12-15 review).
  // This case passes the streaming ceiling explicitly, which is how a caller
  // asks for a long stream.
  const size = 9 * 1024 * 1024
  const s = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write(`HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: ${size}\r\n\r\n`)
    socket.write(Buffer.alloc(size, 97))
  })
  try {
    const ans = await request(s.path, { stream: true, maxBytes: 64 * 1024 * 1024 })
    assert.equal(ans.status, 200)
    const reader = ans.body.getReader()
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
    }
    assert.equal(total, size, "a 9 MiB stream is within the 64 MiB ceiling it was given and must arrive whole")
  } finally {
    await s.close()
  }
  // And a caller that states no ceiling gets the stream's own, not the 8 MiB
  // buffered default: the same 9 MiB answer used to fail with a message about
  // a bound a streamed answer never had (2026-12-20 review).
  const plain = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write(`HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: ${size}\r\n\r\n`)
    socket.write(Buffer.alloc(size, 97))
  })
  try {
    const ans = await request(plain.path, { stream: true })
    const reader = ans.body.getReader()
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
    }
    assert.equal(total, size, "a stream without a caller ceiling is bounded by the stream's own cap")
  } finally {
    await plain.close()
  }
})

test("a caller's ceiling cuts a stream, and the sentence names that ceiling", { ...NO_UNIX, timeout: 30_000 }, async () => {
  // The other direction of the rule above: `request()` passes an 8 MiB default,
  // and a card-shaped caller passes its own. A stream was read to 64 MiB
  // regardless, so the ceiling a caller set was advice (2026-12-15 review).
  const size = 5000
  const s = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write(`HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: ${size}\r\n\r\n`)
    socket.write(Buffer.alloc(size, 97))
  })
  try {
    const e = await request(s.path, { stream: true, maxBytes: 1000 }).then(
      (ans) => ans.body.getReader().read().then(() => null, (x) => x).then((x) => x ?? ans),
      (x) => x,
    )
    const why = await Promise.resolve(e).catch((x) => x)
    // the refusal arrives through the stream the head already handed out
    const err = why && why.code ? why : why?.body?.getReader ? await why.body.getReader().read().catch((x) => x) : why
    assert.equal(err?.code, "answer_too_large", `a 5000-byte stream under a 1000-byte ceiling answered ${JSON.stringify(err?.code ?? err)}`)
    assert.match(String(err.message), /1000 字节/, "the sentence names the bound that was applied")
  } finally {
    await s.close()
  }
})

test("a request whose caller passed no signal still ends", NO_UNIX, async () => {
  const s = await listen(() => {}) // never answers, never hangs up
  try {
    // request() always passes a signal; this is the direct-call boundary. The
    // race turns a missing deadline into a failure in seconds, not a hang.
    const out = await Promise.race([
      request(s.path, { timeoutMs: 40 }).catch((e) => e),
      new Promise((r) => setTimeout(() => r("still pending"), 3000)),
    ])
    assert.equal(out?.code, "no_answer", `the request outlived its deadline: ${out}`)
    for (let i = 0; i < 200 && s.open > 0; i++) await new Promise((r) => setTimeout(r, 10))
    assert.equal(s.open, 0, "the request kept its socket after giving up")
  } finally {
    await s.close()
  }
})

test("an answer past the cap is refused while it arrives, not after it is held", NO_UNIX, async () => {
  // chunked, so no stated length can be checked up front: the refusal has to
  // come from the bytes counted as they arrive (11 bytes against a cap of 10)
  const s = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nb\r\nhello world\r\n0\r\n\r\n")
  })
  try {
    const e = await request(s.path, { maxBytes: 10 }).catch((x) => x)
    assert.equal(e?.code, "answer_too_large")
    for (let i = 0; i < 200 && s.open > 0; i++) await new Promise((r) => setTimeout(r, 10))
    assert.equal(s.open, 0, "an oversized answer kept the socket")
  } finally {
    await s.close()
  }

  // and a stated length past the cap is refused before the body is read
  const big = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write("HTTP/1.1 200 OK\r\nContent-Length: 1000000\r\n\r\n")
  })
  try {
    const e = await request(big.path, { maxBytes: 10 }).catch((x) => x)
    assert.equal(e?.code, "answer_too_large")
  } finally {
    await big.close()
  }
})

test("a chunk line or trailer that never ends is refused, not buffered", NO_UNIX, async () => {
  // 128 KiB with no CRLF: past the 64 KiB cap for the framing lines
  const flood = "a".repeat(131072)
  for (const wire of [
    `HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n${flood}`,
    `HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n1\r\nx\r\n0\r\n${flood}`,
  ]) {
    const s = await listen((r, socket) => {
      socket.on("error", () => {})
      socket.write(wire)
    })
    try {
      const out = await Promise.race([
        request(s.path).catch((e) => e),
        new Promise((r) => setTimeout(() => r("still pending"), 3000)),
      ])
      assert.equal(out?.message, "codar-proxy: bad chunk", `the framing flood was not refused: ${out}`)
    } finally {
      await s.close()
    }
  }
})

test("a malformed chunk size is refused, not looped on", NO_UNIX, async () => {
  // "-1" parsed to a negative size, and the state machine then neither
  // consumed nor returned: a synchronous hang no timer could break. "1x" and
  // "+5" were read as sizes too.
  for (const sizeLine of ["-1", "1x", "+5", "0x10"]) {
    const s = await listen((r, socket) => {
      socket.on("error", () => {})
      socket.write(`HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n${sizeLine}\r\nx\r\n`)
    })
    try {
      const out = await Promise.race([
        request(s.path, { timeoutMs: 300 }).catch((e) => e),
        new Promise((r) => setTimeout(() => r("still pending"), 2000)),
      ])
      assert.equal(out?.message, "codar-proxy: bad chunk size", `${JSON.stringify(sizeLine)} was not refused: ${out}`)
    } finally {
      await s.close()
    }
  }
})

test("a bodiless status is complete at the head, and a bad length fails fast", NO_UNIX, async () => {
  const s = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write("HTTP/1.1 204 No Content\r\n\r\n") // and keeps the connection open
  })
  try {
    const ans = await request(s.path, { timeoutMs: 500 })
    assert.equal(ans.status, 204)
    assert.equal(await ans.text(), "")
  } finally {
    await s.close()
  }

  const bad = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write("HTTP/1.1 200 OK\r\nContent-Length: nope\r\n\r\n")
  })
  try {
    const e = await request(bad.path, { timeoutMs: 500 }).catch((x) => x)
    assert.equal(e?.message, "codar-proxy: bad content-length", `a non-numeric length read as close-delimited: ${e}`)
  } finally {
    await bad.close()
  }

  // Only 100–199 are interim. A status below 100 used to be skipped like a 1xx,
  // which ate the real head that followed and reported the socket as closed
  // (2026-12-31 review).
  const low = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write("HTTP/1.1 099 weird\r\nContent-Length: 7\r\n\r\n{\"a\":1}")
  })
  try {
    const e = await request(low.path, { timeoutMs: 500 }).catch((x) => x)
    assert.equal(e?.message, "codar-proxy: bad response status", `a status below 100 is not an interim head: ${e}`)
  } finally {
    await low.close()
  }

  // Transfer-Encoding has exactly one coding this client, and Go, understands: a
  // header saying `chunked` and nothing else. The first cut read the *last* token
  // of the list, so "gzip, chunked" was framed as a chunk stream and "xchunked"
  // took the Content-Length away — and net/http's readTransfer, which this file
  // exists to mirror, answers "unsupported transfer encoding" for every other
  // shape, listed alone or in a list (measured against Go's own ReadResponse:
  // gzip+chunked, chunked+gzip, chunked+identity, chunked+chunked and xchunked
  // all error, 2026-12-31 re-review). Each case names itself, so one failure
  // cannot stand in for three rules.
  const framed = [
    ["xchunked beside a length", "Transfer-Encoding: xchunked\r\nContent-Length: 7", "codar-proxy: unsupported transfer encoding"],
    ["gzip then chunked", "Transfer-Encoding: gzip, chunked", "codar-proxy: unsupported transfer encoding"],
    ["chunked then gzip", "Transfer-Encoding: chunked, gzip", "codar-proxy: unsupported transfer encoding"],
    ["chunked twice", "Transfer-Encoding: chunked, chunked", "codar-proxy: unsupported transfer encoding"],
    ["identity", "Transfer-Encoding: identity\r\nContent-Length: 7", "codar-proxy: unsupported transfer encoding"],
    ["a lone chunked", "Transfer-Encoding: chunked", null],
    ["spaces around the one coding", "Transfer-Encoding:  chunked ", null],
    ["a coding list with a space before the comma", "Transfer-Encoding: chunked ,", "codar-proxy: unsupported transfer encoding"],
    // Present but empty: Go's ReadResponse says `unsupported transfer encoding: ""`,
    // and a rule that tested the string for emptiness read this as no header and
    // waited for a close that never came (2026-12-31).
    ["an empty Transfer-Encoding field", "Transfer-Encoding:", "codar-proxy: unsupported transfer encoding"],
    // The last two shapes the 2026-12-31 re-review measured against go1.27.5's
    // `http.ReadResponse` and found this parser agreeing on the *decision* only:
    // an empty field beside a length, and the field sent twice. Go answers
    // `unsupported transfer encoding: ""` for the first and
    // `too many transfer encodings: ["chunked" "identity"]` for the second, so the
    // words differ while both refuse. Recorded rather than matched, because these
    // frames arrive from our own child and neither message reaches the person.
    ["an empty field beside a length", "Transfer-Encoding:\r\nContent-Length: 7", "codar-proxy: unsupported transfer encoding"],
    ["the field sent twice", "Transfer-Encoding: chunked\r\nTransfer-Encoding: identity", "codar-proxy: unsupported transfer encoding"],
    ["Chunked spelled with a capital", "Transfer-Encoding: Chunked", null],
    // The comma shapes Go refuses and the token split used to accept.
    ["chunked with a trailing comma", "Transfer-Encoding: chunked,", "codar-proxy: unsupported transfer encoding"],
    ["chunked with a leading comma", "Transfer-Encoding: ,chunked", "codar-proxy: unsupported transfer encoding"],
  ]
  const frameMiss = []
  for (const [name, headers, want] of framed) {
    const body = want === null ? "5\r\nhello\r\n0\r\n\r\n" : "7\r\n{\"a\":1}\r\n0\r\n\r\n"
    const srv = await listen((r, socket) => {
      socket.on("error", () => {})
      socket.write(`HTTP/1.1 200 OK\r\n${headers}\r\n\r\n${body}`)
    })
    try {
      const e = await request(srv.path, { timeoutMs: 500 }).then((x) => x.text()).catch((x) => x?.message ?? String(x))
      const got = want === null ? (e === "hello" ? null : `framed as ${JSON.stringify(e)}`) : e === want ? null : `answered ${JSON.stringify(e)}`
      if (got) frameMiss.push(`${name}: ${got}`)
    } finally {
      await srv.close()
    }
  }
  assert.deepEqual(frameMiss, [], `Transfer-Encoding read the wrong way: ${JSON.stringify(frameMiss)}`)

  // The same length written twice is one length, which is what Go's readTransfer
  // accepts; two different values are no length at all. The head parser joins
  // duplicates into one comma string, so both shapes arrive here the same way
  // (2026-12-31 review — the two roads had answered "7, 7" as a refusal).
  const twice = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write("HTTP/1.1 200 OK\r\nContent-Length: 7\r\nContent-Length: 7\r\n\r\n{\"a\":1}")
  })
  try {
    const ans = await request(twice.path, { timeoutMs: 500 })
    assert.equal(await ans.text(), "{\"a\":1}", "a length stated twice, alike, is still a length")
  } finally {
    await twice.close()
  }
  const twiceBad = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write("HTTP/1.1 200 OK\r\nContent-Length: 7\r\nContent-Length: 8\r\n\r\n{\"a\":1}")
  })
  try {
    const e = await request(twiceBad.path, { timeoutMs: 500 }).catch((x) => x)
    assert.equal(e?.message, "codar-proxy: bad content-length", `two different lengths frame nothing: ${e}`)
  } finally {
    await twiceBad.close()
  }
})

test("a bodiless answer is complete at its head, whatever its headers say", NO_UNIX, async () => {
  // 1xx/204/304 never carry content (RFC 9110), and a HEAD answer repeats the
  // GET's headers — a Transfer-Encoding among them. Read as chunked before the
  // bodiless rule, a 204/304/HEAD returned the "body" of a response that has
  // none, waited out its deadline on a terminal chunk nobody was sending (the
  // connection stayed open), or rejected the garbage a peer put after the head.
  const sends = [
    ["204", "HTTP/1.1 204 No Content\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n", "GET", 204],
    ["304", "HTTP/1.1 304 Not Modified\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n", "GET", 304],
    ["HEAD", "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n", "HEAD", 200],
  ]
  for (const [label, bytes, method, status] of sends) {
    const s = await listen((r, socket) => {
      socket.on("error", () => {})
      socket.write(bytes)
      socket.end()
    })
    try {
      const ans = await request(s.path, { method, timeoutMs: 800 })
      assert.equal(ans.status, status, `${label}: the head's status`)
      assert.equal(await ans.text(), "", `${label}: a bodiless answer has no body to read`)
    } finally {
      await s.close()
    }
  }

  // No body at all: the answer must settle at the head, not at the deadline
  // when the connection is held open, and not with "closed before the answer"
  // when the peer hangs up.
  for (const [label, bytes, hold] of [
    ["204 open", "HTTP/1.1 204 No Content\r\nTransfer-Encoding: chunked\r\n\r\n", true],
    ["204 closed", "HTTP/1.1 204 No Content\r\nTransfer-Encoding: chunked\r\n\r\n", false],
    ["304 closed", "HTTP/1.1 304 Not Modified\r\nTransfer-Encoding: chunked\r\n\r\n", false],
  ]) {
    const s = await listen((r, socket) => {
      socket.on("error", () => {})
      socket.write(bytes)
      if (!hold) socket.end()
    })
    try {
      // A deadline hit rejects (the silence bound), so reaching the assertion
      // is itself the proof the answer settled at the head rather than
      // waiting for a body the peer never sends. A wall-clock bound here only
      // measured the machine's load.
      const ans = await request(s.path, { timeoutMs: 800 })
      assert.equal(await ans.text(), "")
    } finally {
      await s.close()
    }
  }

  // A peer that writes something after a bodiless head must not turn it into
  // a chunk-size or framing error: those bytes are not this answer's body.
  const garbage = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write("HTTP/1.1 204 No Content\r\nTransfer-Encoding: chunked\r\n\r\nZ\r\n")
  })
  try {
    const ans = await request(garbage.path, { timeoutMs: 800 })
    assert.equal(ans.status, 204)
    assert.equal(await ans.text(), "")
  } finally {
    await garbage.close()
  }
})

test("a response head past the cap is refused even when it arrived complete", NO_UNIX, async () => {
  // The cap used to run only while the head had not ended yet: a peer that sent
  // one 70 KB header block in a single write was parsed whole. The same head
  // split across writes was already refused.
  const pad = "a".repeat(70000)
  const whole = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write(`HTTP/1.1 200 OK\r\nX-Pad: ${pad}\r\nContent-Length: 2\r\n\r\nok`)
  })
  try {
    const e = await request(whole.path, { timeoutMs: 800 }).catch((x) => x)
    assert.equal(e?.message, "codar-proxy: response head too large", `a complete 70 KB head was parsed: ${e?.status ?? e}`)
  } finally {
    await whole.close()
  }

  const split = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write("HTTP/1.1 200 OK\r\nX-Pad: ")
    for (let at = 0; at < pad.length; at += 8192) socket.write(pad.slice(at, at + 8192))
    socket.write("\r\nContent-Length: 2\r\n\r\nok")
  })
  try {
    const e = await request(split.path, { timeoutMs: 800 }).catch((x) => x)
    assert.equal(e?.message, "codar-proxy: response head too large", `a split 70 KB head was parsed: ${e?.status ?? e}`)
  } finally {
    await split.close()
  }
})

test("a method that is not a token is refused before anything is written", async () => {
  await assert.rejects(
    sendVia({ transport: "unix", address: join(tmpdir(), "never") }, new URL("https://api.claw.speedai.com/x"), { method: "GET\r\nX-Evil: yes" }),
    /bad method/,
  )
})

test("the toolchain override variables are named for the release line", { timeout: 60_000 }, () => {
  const saved = process.env.GO_1_24
  process.env.GO_1_24 = "/opt/go1.24.3/bin/go"
  try {
    assert.equal(toolchainFor("1.24.3"), "/opt/go1.24.3/bin/go", "GO_1_24 did not name the 1.24 toolchain")
    assert.equal(toolchainFor("1.26.7"), "go1.26.7")
  } finally {
    if (saved === undefined) delete process.env.GO_1_24
    else process.env.GO_1_24 = saved
  }
})

test("the gate's own records cannot be reached through a link, and its writes state a mode", { skip: process.platform === "win32", timeout: 120_000 }, async () => {
  // The binary path has refused a pointer since 2026-12-31; the two files that
  // decide what the gate *believes* were read and written by name, so a symlink at
  // `native/builds.lock.json` made `--check --strict` answer `present` about swapped
  // bytes and `--seal` wrote through the link to a victim file (2027-01-01 review).
  // Neither file had a mode either: every write inherited the umask, so a build run
  // under umask 000 left a 0777 tree of group-writable records beside a 0666 catalog
  // module the plugin imports — while `--check` said `present` about all of it.
  const root = mkdtempSync(join(tmpdir(), "codar-gate-paths-"))
  const dir = join(root, "native", "bin")
  mkdirSync(dir, { recursive: true })
  const name = binaryFile("darwin", "arm64")
  const bin = join(dir, name)
  const t = { os: "darwin", arch: "arm64", goos: "darwin" }
  const fill = (path) => {
    writeFileSync(path, Buffer.concat([headerFor("darwin", "arm64"), Buffer.from(`${SOURCE_MARKER}${sourceHash()}`), Buffer.alloc(8192)]))
    chmodSync(path, 0o755)
  }
  const before = process.umask(0o000)
  try {
    fill(bin)
    // (1) a build somebody else on the machine can rewrite is not a release build:
    // this binary is the process every card request hands its `Authorization` to.
    chmodSync(bin, 0o777)
    const world = inspectTarget(dir, t, sourceHash())
    assert.equal(world.state, "broken", "a build writable by group or other counted as this target's build")
    assert.match(world.reason, /writable by group or other/, "and says which bit offends")
    chmodSync(bin, 0o755)
    assert.equal(inspectTarget(dir, t, sourceHash()).state, "present", "the same bytes at 0755 are a build again")

    // (2) the manifest: written at a stated mode, then refused behind a link.
    recordBuild(dir, name, { sha256: sha256Of(bin), goos: "darwin", goarch: "arm64" })
    const manifest = join(dir, BUILD_MANIFEST)
    assert.equal(statSync(manifest).mode & 0o777, 0o644, "the manifest is not group-writable because of a umask")
    assert.deepEqual(manifestProblems(dir, t), [], "and a recorded build is accepted")
    const realManifest = `${manifest}.real`
    renameSync(manifest, realManifest)
    symlinkSync(realManifest, manifest)
    assert.match(manifestProblems(dir, t)[0] ?? "", /is a link, not a file of this directory/, "a manifest that is a pointer was read as the directory's own record")
    unlinkSync(manifest)
    renameSync(realManifest, manifest)

    // (3) the seal: written, compared, and refused when it is a pointer. `--seal`
    // asks for every platform, so the fixture fills the other four first.
    for (const other of buildTargets) {
      if (builtName(other) === name) continue
      const file = join(dir, builtName(other))
      writeFileSync(file, Buffer.concat([headerFor(other.os, other.arch), Buffer.from(`${SOURCE_MARKER}${sourceHash()}`), Buffer.alloc(8192)]))
      chmodSync(file, 0o755)
      recordBuild(dir, builtName(other), { sha256: sha256Of(file), goos: other.goos, goarch: other.arch })
    }
    // The arm must not be asked of Windows, where libuv reports every writable file
    // as 0o666 whatever `chmod` was asked for. Measured on the first CI run that
    // carried the rule (2027-01-01): both Windows jobs went red, the refusal naming
    // a mode that platform cannot express, and the assertion after it — the source
    // freshness one — reported the wrong reason.
    const win = join(dir, binaryFile("win32", "amd64"))
    chmodSync(win, 0o666)
    const windows = inspectTarget(dir, { os: "win32", arch: "amd64", goos: "windows" }, sourceHash())
    assert.doesNotMatch(windows.reason ?? "", /writable by group or other/, "a Windows build was refused for a mode the platform cannot state")
    chmodSync(win, 0o755)
    assert.deepEqual(writeSeal(dir), [], "sealing a directory whose manifest vouches for it")
    assert.equal(statSync(sealPath(dir)).mode & 0o777, 0o644, "the seal states its mode too")
    assert.deepEqual(sealProblems(dir), [], "and the committed seal reads clean")
    const seal = sealPath(dir)
    const forged = join(root, "forged.json")
    writeFileSync(forged, JSON.stringify({ builds: { [name]: { sha256: "0".repeat(64) } } }))
    renameSync(seal, `${seal}.real`)
    symlinkSync(forged, seal)
    assert.match(sealProblems(dir, sourceHash(), [name])[0] ?? "", /is a link/, "a seal behind a link was believed")
    assert.match(writeSeal(dir)[0] ?? "", /is a link/, "and the seal step wrote through it")
    assert.equal(readFileSync(forged, "utf8").includes("0000000000000000"), true, "the victim file still holds its own bytes, not this build's")
  } finally {
    process.umask(before)
    rmSync(root, { recursive: true, force: true })
  }
})

test("two writers of the build manifest cannot lose an entry", { skip: process.platform === "win32", timeout: 180_000 }, async () => {
  // `recordBuild` is a read-modify-write of one shared file. Three concurrent builds
  // each read the same empty manifest and the last write won — measured 2027-01-01, one
  // entry of three survived. A torn file was already refused, so the failure is loud but
  // wrong: a release whose manifest names one of five builds.
  //
  // The shape of this row was rewritten once already. The first version spawned three
  // children and hoped their windows overlapped; a re-review found the revert went red
  // only 2 times in 3 (and 9 of 12 in a tight loop), because whether three `node`
  // processes start together is the machine's business, not the code's. So the race is
  // now forced twice over: the children wait on a shared barrier, and a second half
  // holds the lock deliberately and asks whether the writer waits for it — which is red
  // every time the lock is missing, with no dependence on process-start luck.
  const dir = mkdtempSync(join(tmpdir(), "codar-race-builds-"))
  const barrier = join(dir, "barrier")
  mkdirSync(barrier)
  const script = join(here, "..", "scripts", "build-native.mjs")
  const names = ["one.bin", "two.bin", "three.bin"]
  const child = (name) =>
    new Promise((res, rej) =>
      execFile(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
          import { writeFileSync, readdirSync } from "node:fs"
          import { join } from "node:path"
          const m = await import(${JSON.stringify(pathToFileURL(script).href)})
          const dir = ${JSON.stringify(dir)}, barrier = ${JSON.stringify(barrier)}, name = ${JSON.stringify(name)}
          writeFileSync(join(barrier, name), String(Date.now()))
          const until = Date.now() + 5000
          while (readdirSync(barrier).length < ${names.length} && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
          // The barrier makes every child arrive before any of them writes, which is what the
          // row needs. It does NOT prove they have all finished their own readManifest first:
          // with the lock removed the row went red 9 times in 9 runs, but 6 named "a concurrent
          // build lost an entry" and 3 "a writer ran through a lock another process was
          // holding" (measured 2027-01-01) — the row is red because one of the two assertions
          // bites, not because both are guaranteed. No backticks in here: this is source text
          // inside a template literal that a child process evaluates.
          m.recordBuild(dir, name, { sha256: name.padEnd(64, "0").slice(0, 64), goos: "darwin", goarch: "arm64" })
          `,
        ],
        { timeout: 60_000 },
        (e) => (e ? rej(e) : res()),
      ),
    )
  const held = (name) =>
    new Promise((res) => {
      const p = execFile(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `const m = await import(${JSON.stringify(pathToFileURL(script).href)}); m.recordBuild(${JSON.stringify(dir)}, ${JSON.stringify(name)}, { sha256: ${JSON.stringify(name.padEnd(64, "0").slice(0, 64))}, goos: "darwin", goarch: "arm64" })`,
        ],
        { timeout: 60_000 },
        () => res({ done: true }),
      )
      setTimeout(() => res({ done: false, p }), 400)
    })
  try {
    await Promise.all(names.map(child))
    const held_ = JSON.parse(readFileSync(join(dir, BUILD_MANIFEST), "utf8"))
    assert.deepEqual(Object.keys(held_.builds).sort(), [...names].sort(), "a concurrent build lost an entry")
    assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".tmp") || f.endsWith(".lock")), [], "and left its lock or temp file behind")

    // Now the deterministic half: with the lock held by somebody alive, a writer waits.
    rmSync(join(dir, BUILD_MANIFEST))
    writeFileSync(join(dir, `${BUILD_MANIFEST}.lock`), String(process.ppid))
    const waiting = await held("waited.bin")
    assert.equal(waiting.done, false, "a writer ran through a lock another process was holding")
    unlinkSync(join(dir, `${BUILD_MANIFEST}.lock`))
    if (!waiting.done) await new Promise((r) => waiting.p.on("exit", r))
    assert.ok(JSON.parse(readFileSync(join(dir, BUILD_MANIFEST), "utf8")).builds["waited.bin"], "waiting for the lock did not end in the write")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a release refuses a package without every platform's build", { timeout: 120_000 }, async () => {
  const empty = mkdtempSync(join(tmpdir(), "codar-native-empty-"))
  const full = mkdtempSync(join(tmpdir(), "codar-native-full-"))
  const stub = mkdtempSync(join(tmpdir(), "codar-native-stub-"))
  // the header each platform's build starts with, followed by enough filler
  // to be a plausible file; the gate reads the header and the size, and
  // deliberately does not need a Go toolchain or a real build here
  const fill = (path, header) => {
    // A build's evidence that it came from this source is the fingerprint
    // -ldflags embeds; a fixture without it is what a copied or hand-made file
    // looks like, and the gate refuses exactly that.
    writeFileSync(path, Buffer.concat([header, Buffer.from(`${SOURCE_MARKER}${sourceHash()}`), Buffer.alloc(8192)]))
    chmodSync(path, 0o755)
  }
  try {
    assert.equal(missingTargets(empty).length, 5, "an empty directory is missing all five builds")
    for (const os of ["darwin", "linux"]) {
      for (const arch of ["arm64", "amd64"]) fill(join(full, binaryFile(os, arch)), headerFor(os, arch))
    }
    fill(join(full, binaryFile("win32", "amd64")), headerFor("win32", "amd64"))
    const script = join(here, "..", "scripts", "build-native.mjs")
    // A present build with no manifest is refused since 2026-12-22 re-review, so
    // the fixture keeps a manifest that names the bytes the directory holds at
    // the moment of each run: what this test is about is the header, the
    // fingerprint and the clock, and the byte comparison still has to pass for
    // those to be read at all. The manifest is re-synced before every run of
    // `full` because the fixture overwrites files between runs.
    const syncManifest = (dir) => {
      for (const t of buildTargets) {
        const name = builtName(t)
        const file = join(dir, name)
        if (existsSync(file)) recordBuild(dir, name, { sha256: sha256Of(file), goos: t.goos, goarch: t.arch })
      }
    }
    const run = (env) =>
      new Promise((resolve) => {
        execFile(process.execPath, [script, "--check", "--strict"], { env: { ...process.env, CODAR_NATIVE_OUT: env } }, (e, stdout) =>
          resolve({ code: e?.code ?? 0, stdout }),
        )
      })
    const runFull = () => {
      syncManifest(full)
      return run(full)
    }
    // A directory that is not there at all is an installed package's state, and
    // five `missing` lines alone read as a broken build rather than as a tree that
    // never built anything: the refusal now says which (2026-12-31 review).
    const absent = await run(join(full, "..", "no-such-build-dir"))
    assert.notEqual(absent.code, 0, "a tree with no build directory is refused")
    assert.match(absent.stdout, /no native\/bin here, so nothing was built in this tree/, "and says the reason, not only the count")
    // …and the sentence has to send a person somewhere that exists. The first
    // version told them to run `npm run native:build`, a script this package never
    // had, so the one command offered as the way out of five `missing` lines was
    // itself a dead end (2026-12-31 re-review).
    const scripts = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")).scripts
    const named = absent.stdout.match(/npm run ([a-z:-]+)/g) ?? []
    assert.ok(named.length >= 1, "the sentence offers a command")
    for (const phrase of named) assert.ok(phrase.replace("npm run ", "") in scripts, `${phrase} is not a script of this package`)
    // A build made before the source it claims to be: the header, size and
    // mode are a real build's, so only the clock can say it predates main.go.
    // The suite's own fixtures get their freshness from the source's time.
    const freshSource = newestSourceMtime()
    // an unreadable source is not a pass: the gate must refuse rather than
    // date the builds against nothing, or a moved tree would wave them through
    assert.equal(newestSourceMtime(join(tmpdir(), "codar-no-such-source")), null, "an unreadable source dated itself")
    const undated = inspectTarget(full, { os: "darwin", arch: "arm64", goos: "darwin" }, null)
    assert.equal(undated.state, "broken", "a build passed while its source could not be read")
    assert.match(undated.reason, /source cannot be read/)
    // older than the source, not merely "a day ago": a checkout's .go files
    // may themselves be days old
    const older = new Date(freshSource - 60 * 60 * 1000)
    const utime = (path) => utimesSync(path, older, older)
    assert.ok(freshSource > 0, "the source has no .go files to date the builds by")
    for (const os of ["darwin", "linux"]) {
      for (const arch of ["arm64", "amd64"]) utime(join(full, binaryFile(os, arch)))
    }
    utime(join(full, binaryFile("win32", "amd64")))
    const stale = await runFull()
    assert.equal(stale.code, 1, "a build older than its source passed the strict check")
    assert.match(stale.stdout, /broken codar-proxy-darwin-arm64: older than its source/)
    const row = inspectTarget(full, { os: "darwin", arch: "arm64", goos: "darwin" }, freshSource)
    assert.equal(row.reason, "older than its source; run node scripts/build-native.mjs --all")
    // restored to now, the same files are this source's builds again
    const now = new Date()
    for (const os of ["darwin", "linux"]) {
      for (const arch of ["arm64", "amd64"]) utimesSync(join(full, binaryFile(os, arch)), now, now)
    }
    utimesSync(join(full, binaryFile("win32", "amd64")), now, now)

    // A pointer reads as a build through `statSync`, so the gate said "this is
    // the build" about a symlink while a *directory* of that name was refused
    // (2026-12-31 review). Inert for the artifact — staging copies bytes — but it
    // is the difference between a gate and a name lookup.
    const linkTarget = join(full, "real-darwin-arm64")
    const target = join(full, binaryFile("darwin", "arm64"))
    renameSync(target, linkTarget)
    symlinkSync(linkTarget, target)
    const linked = inspectTarget(full, { os: "darwin", arch: "arm64", goos: "darwin" }, freshSource)
    assert.equal(linked.state, "broken", "a symlink passed as this target's build")
    assert.match(linked.reason, /is a link, not a file of this directory/)
    unlinkSync(target)
    renameSync(linkTarget, target)
    assert.equal(inspectTarget(full, { os: "darwin", arch: "arm64", goos: "darwin" }, freshSource).state, "present", "and the real file is a build again")

    const refused = await run(empty)
    assert.equal(refused.code, 1, "the strict check passed with no builds")
    assert.match(refused.stdout, /missing codar-proxy-darwin-arm64/)
    const accepted = await runFull()
    assert.equal(accepted.code, 0, "the strict check refused a directory with every build")

    // A file whose header, size and mode are a build's, copied from another
    // tree (or made by hand): only the embedded fingerprint tells it apart, and
    // `cp` refreshes the mtime that used to be the only evidence.
    const unmarked = join(full, binaryFile("darwin", "amd64"))
    writeFileSync(unmarked, Buffer.concat([headerFor("darwin", "amd64"), Buffer.alloc(8192)]))
    chmodSync(unmarked, 0o755)
    const foreign = await runFull()
    assert.equal(foreign.code, 1, "a build with no fingerprint passed the strict check")
    assert.match(foreign.stdout, /broken codar-proxy-darwin-amd64: built from other sources/)
    fill(unmarked, headerFor("darwin", "amd64"))

    // Names alone used to be the check: an empty file, or one carrying the
    // wrong platform's header, would have shipped.
    fill(join(stub, binaryFile("darwin", "arm64")), Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
    writeFileSync(join(stub, binaryFile("linux", "arm64")), "")
    const short = await run(stub)
    assert.equal(short.code, 1, "the strict check passed with a wrong-platform build and an empty one")
    assert.match(short.stdout, /broken codar-proxy-darwin-arm64: not a darwin executable/)
    assert.match(short.stdout, /broken codar-proxy-linux-arm64: only 0 bytes/)

    // The magic says "an ELF" for both architectures, so a build of the other
    // one under this name used to pass: the header's machine decides.
    const mixed = join(full, binaryFile("linux", "amd64"))
    fill(mixed, headerFor("linux", "arm64"))
    const mislabelled = await runFull()
    assert.equal(mislabelled.code, 1, "an arm64 build named for amd64 passed the strict check")
    assert.match(mislabelled.stdout, /broken codar-proxy-linux-amd64: built for arm64, not amd64/)
    fill(mixed, headerFor("linux", "amd64"))

    // A fat archive is read by the machines it lists, not by whichever slice
    // comes first: a universal build that lists x86_64 before arm64 is still
    // an arm64 build, and one that lists only x86_64 is not.
    const fat = (...cpus) => {
      const header = Buffer.alloc(128)
      Buffer.from([0xca, 0xfe, 0xba, 0xbe]).copy(header)
      header.writeUInt32BE(cpus.length, 4)
      cpus.forEach((cpu, i) => header.writeUInt32BE(cpu, 8 + i * 20))
      return header
    }
    const universal = join(full, binaryFile("darwin", "arm64"))
    fill(universal, fat(0x01000007, 0x0100000c))
    const slices = await runFull()
    assert.equal(slices.code, 0, "a fat build with its arm64 slice second was refused")
    fill(universal, fat(0x01000007))
    const onlyAmd = await runFull()
    assert.equal(onlyAmd.code, 1, "a fat build with no arm64 slice passed as one")
    assert.match(onlyAmd.stdout, /broken codar-proxy-darwin-arm64: built for amd64, not arm64/)
    fill(universal, headerFor("darwin", "arm64"))
  } finally {
    for (const dir of [empty, full, stub]) rmSync(dir, { recursive: true, force: true })
  }
})

// the strict check, the staging step and the packed gate must read one
// directory, or a release can validate bytes it never publishes
test("every script that reads the builds resolves the same directory", () => {
  const pkg = join(here, "..")
  assert.equal(buildDir(pkg), join(pkg, "native", "bin"), "without the override the builds are native/bin")
  const before = process.env.CODAR_NATIVE_OUT
  const cwd = process.cwd()
  try {
    // run from somewhere that is not the package: a `resolve()` against the
    // caller's cwd answered /tmp/out when this test ran from /tmp, so the
    // assertion below only bit outside the package root
    process.chdir(tmpdir())
    process.env.CODAR_NATIVE_OUT = "out"
    // a relative override belongs to the package, not to whatever directory
    // the command was run from: tarball.mjs may be called from anywhere
    assert.equal(buildDir(pkg), join(pkg, "out"), "a relative override is not resolved against the caller's cwd")
    process.env.CODAR_NATIVE_OUT = join(tmpdir(), "codar-native-out")
    assert.equal(buildDir(pkg), join(tmpdir(), "codar-native-out"), "an absolute override is taken as given")
  } finally {
    process.chdir(cwd)
    if (before === undefined) delete process.env.CODAR_NATIVE_OUT
    else process.env.CODAR_NATIVE_OUT = before
  }
})

// the packed gate names the platform package a resolved build came from
test("the gate names the platform package from either separator", async () => {
  // The probe reads the path the way the machine writes it. On Windows that is
  // backslashes, and splitting only on "/" answered null for a build that did
  // come from the platform package — the install check would have failed there
  // for a reason of its own. The answer is npm's spelling whatever the path was.
  const { packagePathOf } = await import("../scripts/tarball.mjs")
  const here = join(tmpdir(), "codar-tarball", "consumer", "node_modules")
  assert.equal(packagePathOf(join(here, "magpie-plugin-codar-darwin-arm64", "bin", "codar-proxy-darwin-arm64"), here), "magpie-plugin-codar-darwin-arm64/bin/codar-proxy-darwin-arm64")
  const winHere = String.raw`C:\Users\x\AppData\Local\Temp\codar-tarball\consumer\node_modules`
  const winFound = String.raw`C:\Users\x\AppData\Local\Temp\codar-tarball\consumer\node_modules\magpie-plugin-codar-win32-x64\bin\codar-proxy-win32-amd64.exe`
  assert.equal(packagePathOf(winFound, winHere), "magpie-plugin-codar-win32-x64/bin/codar-proxy-win32-amd64.exe")
  // a build outside that node_modules tree is the checkout fallback, not a package
  assert.equal(packagePathOf(join(tmpdir(), "elsewhere", "bin", "codar-proxy-darwin-arm64"), here), null)
  assert.equal(packagePathOf(String.raw`C:\other\bin\codar-proxy-win32-amd64.exe`, winHere), null)
})

// the packed gate refuses a package that repeats the builds
test("the tarball gate refuses a main package that carries the builds", { timeout: 60_000 }, async () => {
  const { requireNativeBin } = await import("../scripts/tarball.mjs")
  const bare = mkdtempSync(join(tmpdir(), "codar-gate-bare-"))
  const empty = mkdtempSync(join(tmpdir(), "codar-gate-empty-"))
  const packed = mkdtempSync(join(tmpdir(), "codar-gate-packed-"))
  try {
    assert.equal(requireNativeBin(bare), 0, "a package without native/bin was refused")
    mkdirSync(join(empty, "native", "bin"), { recursive: true })
    assert.equal(requireNativeBin(empty), 0, "an empty native/bin directory was refused")
    mkdirSync(join(packed, "native", "bin"), { recursive: true })
    writeFileSync(join(packed, "native", "bin", binaryFile("darwin", "arm64")), Buffer.alloc(4096))
    assert.throws(() => requireNativeBin(packed), /carries native\/bin/, "five builds shipped a second time and passed")
  } finally {
    for (const dir of [bare, empty, packed]) rmSync(dir, { recursive: true, force: true })
  }
})

test("the published manifest cannot report a Go check that ran nothing", { timeout: 60_000 }, async () => {
  // The package ships `native/cmd/codar-proxy/main.go` and not its test file (the
  // row below pins the gate that keeps tests out), so the manifest's own
  // `npm run native:test` answered **exit 0** in an install with the single line
  // `?  github.com/MisonL/magpie-plugin-codar/native/cmd/codar-proxy  [no test
  // files]` — a green for a check that ran nothing, in a README that ships and
  // offers that command as the way to verify the transport (2026-12-31 review).
  // The script now refuses when the file is not there, and the README says which
  // commands are checkout-only.
  // the module-level `here` is test/, so its parent is the package
  const manifest = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8"))
  const script = manifest.scripts["native:test"]
  assert.match(script, /main_test\.go/, "the script names the file it needs")
  const dir = mkdtempSync(join(tmpdir(), "codar-notest-"))
  try {
    mkdirSync(join(dir, "native", "cmd", "codar-proxy"), { recursive: true })
    writeFileSync(join(dir, "native", "cmd", "codar-proxy", "main.go"), "package main\n")
    const gone = spawnSync("sh", ["-c", script], { cwd: dir, encoding: "utf8" })
    assert.notEqual(gone.status, 0, "without the test file the script does not answer green")
    assert.equal((gone.stdout + gone.stderr).includes("[no test files]"), false, "and no Go output is reached at all")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the gate refuses a package that carries the test suite", { timeout: 60_000 }, async () => {
  // The published package ships no tests (2026-12-17 review: they were 52% of
  // the unpacked bytes then, measured 56% on 2026-12-22 and 55.1% on 2026-12-23, and the panel's file scan read the suite's own
  // fixtures — loopback httptest servers, planted bidi characters — as findings
  // about the plugin). The gate is what keeps them out: it refuses a `test/`
  // directory or a Go test file in the unpacked package.
  const { requireNoTests } = await import("../scripts/tarball.mjs")
  const bare = mkdtempSync(join(tmpdir(), "codar-gate-notests-"))
  const withJs = mkdtempSync(join(tmpdir(), "codar-gate-withjs-"))
  const withGo = mkdtempSync(join(tmpdir(), "codar-gate-withgo-"))
  const withStray = mkdtempSync(join(tmpdir(), "codar-gate-stray-"))
  try {
    assert.equal(requireNoTests(bare), 0, "a package with no test code was refused")
    mkdirSync(join(withJs, "test"), { recursive: true })
    writeFileSync(join(withJs, "test", "plugin.test.mjs"), "// shipped by mistake\n")
    assert.throws(() => requireNoTests(withJs), /carries test code/, "a shipped test/ passed the gate")
    mkdirSync(join(withGo, "native", "cmd", "codar-proxy"), { recursive: true })
    writeFileSync(join(withGo, "native", "cmd", "codar-proxy", "main_test.go"), "package main\n")
    assert.throws(() => requireNoTests(withGo), /main_test\.go/, "a shipped Go test passed the gate")
    mkdirSync(join(withStray, "lib"), { recursive: true })
    writeFileSync(join(withStray, "lib", "helper.test.mjs"), "// shipped by mistake\n")
    writeFileSync(join(withStray, "stray_test.mjs"), "// shipped by mistake\n")
    writeFileSync(join(withStray, "lib", "foo.spec.js"), "// shipped by mistake\n")
    assert.throws(() => requireNoTests(withStray), /helper\.test\.mjs/, "a stray test file outside test/ passed the gate")
    assert.throws(() => requireNoTests(withStray), /foo\.spec\.js/, "a .spec.js file outside test/ passed the gate")
  } finally {
    for (const dir of [bare, withJs, withGo, withStray]) rmSync(dir, { recursive: true, force: true })
  }
})

// A real install through the package manager and a started child per
// manager: well past the runners' default five-second test bound. 300 s: the
// full bun suite on a loaded machine once ran this past 180 s, and the body
// kept running after the runner gave up on it (2026-12-23 review).
const INSTALL_MS = 300000
// fakeProxy is a stand-in for the Go binary: it speaks the same ready-file
// protocol and answers every request, logging one line per start so a test
// can see that a new process was started.
const fakeProxy = `#!/usr/bin/env node
// The real proxy stops when its stdin closes (main.go drains os.Stdin, and the
// transport spawns it with a pipe for exactly that reason). A stand-in that
// does not watch stdin outlives every run that starts one: twenty-five of them
// were still alive on this machine on 2026-12-11, the oldest four days old,
// each holding two sockets whose peer was gone. So the stand-in keeps the same
// contract as the thing it stands in for.
process.stdin.on("end", () => process.exit(0))
process.stdin.on("error", () => process.exit(0))
process.stdin.resume()
// The real proxy stops when its stdin closes (main.go drains os.Stdin, and the
// transport spawns it with a pipe for exactly that reason). A stand-in that
// does not watch stdin outlives every run that starts one: twenty-five of them
// were still alive on this machine on 2026-12-11, the oldest four days old,
// each holding two sockets whose peer was gone. So the stand-in keeps the same
// contract as the thing it stands in for.
import { createServer } from "node:net"
import { appendFileSync, rmSync, writeFileSync } from "node:fs"
const argv = process.argv.slice(2)
const arg = (n) => argv[argv.indexOf(n) + 1]
const transport = arg("-listen")
const address = arg("-address")
const ready = arg("-ready")
appendFileSync(process.env.FAKE_PROXY_LOG, process.pid + " " + ready + "\\n")
if (transport === "unix") rmSync(address, { force: true })
const server = createServer((socket) => {
  let buf = ""
  socket.on("error", () => {})
  socket.on("data", (d) => {
    buf += d.toString("latin1")
    if (!buf.includes("\\r\\n\\r\\n")) return
    const body = JSON.stringify({ code: 200, from: "fake" })
    socket.end("HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\nContent-Length: " + Buffer.byteLength(body) + "\\r\\n\\r\\n" + body)
  })
})
// The nonce arrives on stdin, the way the real proxy reads it (main.go): the
// environment is only the hand-run fallback now, and a stand-in that kept
// reading it answered a ready the plugin no longer recognises (2026-12-14).
let handshake = ""
const heard = new Promise((resolve) => {
  process.stdin.setEncoding("utf8")
  process.stdin.on("data", (d) => {
    handshake += d
    const nl = handshake.indexOf("\\n")
    if (nl >= 0) resolve(handshake.slice(0, nl))
  })
  setTimeout(() => resolve(""), 300)
})
// FAKE_PROXY_READY_MS delays a replacement's listen so a test can hold two
// requests on the same missing socket while that replacement is still
// starting (2026-12-23 review). Unset, nothing changes.
const slow = Number(process.env.FAKE_PROXY_READY_MS ?? 0)
const listen = (nonce) => {
  server.listen(address, () => writeFileSync(ready, JSON.stringify({ transport, address, pid: String(process.pid), ...(nonce || process.env.CODAR_PROXY_NONCE ? { nonce: nonce || process.env.CODAR_PROXY_NONCE } : {}) })))
}
heard.then((nonce) => {
  if (slow > 0) setTimeout(() => listen(nonce), slow)
  else listen(nonce)
})
`

// Windows is left out: npm's `.cmd` shims launch through a shell whose setup
// this check's own registry server has to answer, and it has not been made to
// work there yet (it failed on a real Windows machine: "Child returned status
// 128"). Everything else about Windows is covered by the windows job.
test("the packed main package installs and starts exactly this machine's platform package", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1", timeout: INSTALL_MS }, async (t) => {
  const { consumerInstall, packedPackage } = await import("../scripts/tarball.mjs")
  const { packageCpu, packageName } = await import("../native/binary-name.mjs")
  const managers = ["bun", "npm"].filter((cmd) => {
    try {
      execFileSync(cmd, ["--version"], { stdio: "ignore" })
      return true
    } catch {
      return false
    }
  })
  assert.ok(managers.length, "neither bun nor npm is on PATH; the gate needs one to test an install")
  const work = mkdtempSync(join(tmpdir(), "codar-consumer-"))
  // declared out here so the cleanup can put it back
  const savedDryRun = process.env.npm_config_dry_run
  // A test that runs out of budget under Bun keeps its body going, so the
  // finally below is not reached when the runner gives up; t.after does run
  // (measured 2026-12-23). Reap the stand-in proxies this test started (their
  // pids are the first column of the starts logs) and remove its directory
  // there too, so nothing it started is still answering or holding a socket
  // while the next test runs.
  const cleanup = () => {
    if (savedDryRun === undefined) delete process.env.npm_config_dry_run
    else process.env.npm_config_dry_run = savedDryRun
    try {
      for (const f of readdirSync(work)) {
        if (!/^starts-.*\.log$/.test(f)) continue
        const lines = readFileSync(join(work, f), "utf8").split("\n")
        for (const line of lines) {
          const pid = Number(line.split(" ")[0])
          if (!Number.isInteger(pid) || pid <= 1) continue
          try { process.kill(pid, "SIGKILL") } catch {}
        }
      }
    } catch {}
    rmSync(work, { recursive: true, force: true })
  }
  t.after(cleanup)
  try {
    // A stand-in build for every platform: it speaks the real ready-file
    // protocol, and the real Go build's own behaviour is tested next to it.
    const platform = []
    for (const t of buildTargets) {
      const dir = join(work, "staged", packageName(t.os, t.arch))
      mkdirSync(join(dir, "bin"), { recursive: true })
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: packageName(t.os, t.arch), version: "9.9.9", os: [t.os], cpu: [packageCpu(t.arch)], files: ["bin"] }))
      platform.push({ name: packageName(t.os, t.arch), file: binaryFile(t.os, t.arch), dir })
    }
    // The builds are stand-ins: a copy of the fake proxy under each name, so a
    // started proxy answers and logs.
    const pw = join(work, "fake-proxy.mjs")
    writeFileSync(pw, fakeProxy)
    chmodSync(pw, 0o755)
    const tarballs = []
    for (const p of platform) {
      copyFileSync(pw, join(p.dir, "bin", p.file))
      chmodSync(join(p.dir, "bin", p.file), 0o755)
      tarballs.push(packedPackage(p.dir, join(work, "tgz")))
    }
    const main = join(work, "main")
    mkdirSync(main)
    // What a release's main package says: the builds are its platform
    // packages, at its own exact version, and none of them ships here. The
    // modules are the real ones, except that the plugin's own copy of the
    // naming rule is the one this file imports — the gate's copies are checked
    // here too, and the suite must not read its own expectations as the
    // answer it is given.
    const optionalDependencies = Object.fromEntries(platform.map((p) => [p.name, "9.9.9"]))
    writeFileSync(join(main, "package.json"), JSON.stringify({ name: "magpie-plugin-codar", version: "9.9.9", files: ["index.mjs", "lib", "native/binary-name.mjs"], optionalDependencies }))
    copyFileSync(join(here, "..", "index.mjs"), join(main, "index.mjs"))
    cpSync(join(here, "..", "lib"), join(main, "lib"), { recursive: true })
    mkdirSync(join(main, "native"), { recursive: true })
    writeFileSync(join(main, "native", "binary-name.mjs"), copyOf("../native/binary-name.mjs"))
    const mainTarball = packedPackage(main, join(work, "tgz"))

    // the fixtures ask the same naming rule the packages and the runtime do,
    // both spellings of the arch included (2026-12-22 re-review)
    const mine = packageName(process.platform, process.arch)
    const mineFile = binaryFile(process.platform, process.arch)
    // The caller's npm flags must not reach the install: `npm publish
    // --dry-run` exports npm_config_dry_run, and a child npm under it answers
    // "added 1 package" while writing no node_modules at all — the gate then
    // read an ENOENT readdir as a broken artifact (2026-12-19 review, measured
    // with npm 12.2.3: the install reports success and installs nothing).
    process.env.npm_config_dry_run = "true"
    for (const manager of managers) {
      const report = await consumerInstall({ dir: join(work, `consumer-${manager}`), manager, main: mainTarball, platform: tarballs, probe: { url: "https://api.claw.speedai.com/v1/codar/models", env: { FAKE_PROXY_LOG: join(work, `starts-${manager}.log`) } } })
      assert.deepEqual(report.installed, [mine], `${manager} installed ${report.installed.join(", ") || "nothing"}, not exactly ${mine}`)
      assert.equal(report.proxy, `${mine}/bin/${mineFile}`, `${manager}: the plugin opened another package's build`)
      assert.equal(report.started, true, `${manager}: the plugin did not start the proxy (${JSON.stringify(report)})`)
      assert.equal(report.answer?.from, "fake", `${manager}: the proxy did not answer (${JSON.stringify(report)})`)

      // With nothing offered there is no proxy, and the plugin says which
      // reason rather than pretending it has one.
      const bare = await consumerInstall({ dir: join(work, `bare-${manager}`), manager, main: mainTarball, platform: [], probe: { url: "https://api.claw.speedai.com/v1/codar/models" } })
      assert.deepEqual(bare.installed, [], `${manager} installed a platform package with none offered: ${JSON.stringify(bare)}`)
      assert.equal(bare.proxy, null, "a proxy path was found with no platform package")
      assert.equal(bare.unavailable, "no platform package for this machine", JSON.stringify(bare))
    }
  } finally {
    cleanup()
  }
})

// copyOf is a source file of this repository as text, for a fixture that must
// carry its own copy of it. `files` is relative to this test file.
const copyOf = (files) => readFileSync(fileURLToPath(new URL(files, import.meta.url)), "utf8")

test("two requests that find the proxy dead get one replacement, not two", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1", timeout: 60_000 }, async () => {
  // One replacement for a refused pair, and closeProxy reaps every child it
  // started: both requests find the same missing socket while the replacement
  // is still coming up, and the cached start is shared between them.
  //
  // Measured 2026-12-24: the previous ordering also started exactly one
  // replacement (the in-flight `started` promise serialises the pair) and left
  // no orphan, even with six refused requests at once. This pins the visible
  // rule; it is not a reproduction of a race the public path cannot open.
  const dir = mkdtempSync(join(tmpdir(), "codar-native-pair-"))
  const bin = join(dir, "fake-proxy.mjs")
  const log = join(dir, "starts.log")
  writeFileSync(bin, fakeProxy)
  chmodSync(bin, 0o755)
  const savedBin = process.env.CODAR_PROXY_BIN
  const savedLog = process.env.FAKE_PROXY_LOG
  const savedSlow = process.env.FAKE_PROXY_READY_MS
  process.env.CODAR_PROXY_BIN = bin
  process.env.FAKE_PROXY_LOG = log
  const starts = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const [pid, ready] = line.split(" ")
            return { pid: Number(pid), ready }
          })
      : []
  const settle = async (pid) => {
    for (let i = 0; i < 200 && alive(pid); i++) await new Promise((r) => setTimeout(r, 10))
  }
  try {
    const url = "https://api.claw.speedai.com/v1/codar/models"
    const first = await proxyFetch(url)
    assert.equal(first.status, 200)
    const deadPid = starts()[0].pid
    // the socket is gone while the process keeps running: every connect is
    // refused, and two requests are in flight to notice it together
    const address = JSON.parse(readFileSync(starts()[0].ready, "utf8")).address
    rmSync(address, { force: true })
    // both requests find the same proxy dead and ask for its replacement while
    // that replacement is still coming up: without the widened window the
    // second one arrives after the first replacement is already running, and
    // the race never opens
    process.env.FAKE_PROXY_READY_MS = "1500"
    const both = await Promise.all([proxyFetch(url), proxyFetch(url)])
    for (const r of both) assert.equal(r.status, 200, "a refused proxy did not answer from its replacement")
    assert.equal(starts().length, 2, `the refused pair started ${starts().length - 1} replacements, not one`)
    await closeProxy()
    for (const { pid } of starts()) await settle(pid)
    assert.deepEqual(starts().filter((s) => alive(s.pid)).map((s) => s.pid), [], "closing the transport left a proxy running")
    void deadPid
  } finally {
    for (const { pid } of starts()) {
      try {
        process.kill(pid, "SIGKILL")
      } catch {}
    }
    if (savedBin === undefined) delete process.env.CODAR_PROXY_BIN
    else process.env.CODAR_PROXY_BIN = savedBin
    if (savedLog === undefined) delete process.env.FAKE_PROXY_LOG
    else process.env.FAKE_PROXY_LOG = savedLog
    if (savedSlow === undefined) delete process.env.FAKE_PROXY_READY_MS
    else process.env.FAKE_PROXY_READY_MS = savedSlow
    rmSync(dir, { recursive: true, force: true })
  }
})

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test("a proxy that dies is replaced, not mourned", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1", timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "codar-native-fake-"))
  const bin = join(dir, "fake-proxy.mjs")
  const log = join(dir, "starts.log")
  writeFileSync(bin, fakeProxy)
  chmodSync(bin, 0o755)
  const savedBin = process.env.CODAR_PROXY_BIN
  const savedLog = process.env.FAKE_PROXY_LOG
  process.env.CODAR_PROXY_BIN = bin
  process.env.FAKE_PROXY_LOG = log
  // one line per start: "<pid> <ready path>"
  const starts = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const [pid, ready] = line.split(" ")
            return { pid: Number(pid), ready }
          })
      : []
  const settle = async (pid) => {
    for (let i = 0; i < 200 && alive(pid); i++) await new Promise((r) => setTimeout(r, 10))
  }
  // gone waits for a path to disappear: the exit handler that removes a dead
  // proxy's directory runs on its own tick, after the pid is gone.
  const gone = async (path) => {
    for (let i = 0; i < 200 && existsSync(path); i++) await new Promise((r) => setTimeout(r, 10))
    return !existsSync(path)
  }
  try {
    const first = await proxyFetch("https://api.claw.speedai.com/v1/codar/models")
    assert.equal(first.status, 200)
    assert.equal((await first.text()).includes("fake"), true)
    assert.equal(starts().length, 1, "the fake proxy did not start")

    // (a) the process dies outright: its exit is seen, and the next request
    // starts another
    const dead = starts()[0].pid
    const deadHome = dirname(starts()[0].ready)
    process.kill(dead, "SIGKILL")
    await settle(dead)
    // A crash is the one exit closeProxy never sees: the directory holding
    // the ready file and the socket must go with the process, or every crash
    // leaves one behind in the temp root.
    assert.equal(await gone(deadHome), true, "a proxy that died left its directory behind")
    const second = await proxyFetch("https://api.claw.speedai.com/v1/codar/models")
    assert.equal(second.status, 200)
    assert.equal(starts().length, 2, "the dead proxy was not replaced")

    // (b) the socket disappears while the process it belongs to keeps running:
    // the exit is never seen, so only the refused connect can tell, and the
    // attempt that follows is what restarts it
    const running = starts()[1]
    assert.equal(alive(running.pid), true, "the second proxy did not stay up")
    const address = JSON.parse(readFileSync(running.ready, "utf8")).address
    rmSync(address, { force: true })
    const third = await proxyFetch("https://api.claw.speedai.com/v1/codar/models")
    assert.equal(third.status, 200)
    assert.equal(starts().length, 3, "a proxy whose socket vanished was not replaced")

    for (const { pid } of starts()) {
      try {
        process.kill(pid, "SIGKILL")
      } catch {}
      await settle(pid)
    }
  } finally {
    if (savedBin === undefined) delete process.env.CODAR_PROXY_BIN
    else process.env.CODAR_PROXY_BIN = savedBin
    if (savedLog === undefined) delete process.env.FAKE_PROXY_LOG
    else process.env.FAKE_PROXY_LOG = savedLog
    // the last proxy is killed above, but its exit handler runs on its own
    // tick: closeProxy is what makes the cleanup deterministic here
    await closeProxy()
    rmSync(dir, { recursive: true, force: true })
  }
})

// fakeProxyFailsOnce exits before publishing a ready file the first time it
// is started, and answers like fakeProxy after that: one transient start
// failure, then a working proxy.
const fakeProxyFailsOnce = `#!/usr/bin/env node
// The real proxy stops when its stdin closes (main.go drains os.Stdin, and the
// transport spawns it with a pipe for exactly that reason). A stand-in that
// does not watch stdin outlives every run that starts one: twenty-five of them
// were still alive on this machine on 2026-12-11, the oldest four days old,
// each holding two sockets whose peer was gone. So the stand-in keeps the same
// contract as the thing it stands in for.
process.stdin.on("end", () => process.exit(0))
process.stdin.on("error", () => process.exit(0))
process.stdin.resume()
// The real proxy stops when its stdin closes (main.go drains os.Stdin, and the
// transport spawns it with a pipe for exactly that reason). A stand-in that
// does not watch stdin outlives every run that starts one: twenty-five of them
// were still alive on this machine on 2026-12-11, the oldest four days old,
// each holding two sockets whose peer was gone. So the stand-in keeps the same
// contract as the thing it stands in for.
import { createServer } from "node:net"
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
const argv = process.argv.slice(2)
const arg = (n) => argv[argv.indexOf(n) + 1]
const log = process.env.FAKE_PROXY_LOG
const started = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\\n").filter(Boolean).length : 0)
const first = started() === 0
appendFileSync(log, process.pid + "\\n")
if (first) process.exit(1)
const transport = arg("-listen")
const address = arg("-address")
const ready = arg("-ready")
if (transport === "unix") rmSync(address, { force: true })
const server = createServer((socket) => {
  let buf = ""
  socket.on("error", () => {})
  socket.on("data", (d) => {
    buf += d.toString("latin1")
    if (!buf.includes("\\r\\n\\r\\n")) return
    const body = JSON.stringify({ code: 200, from: "fake" })
    socket.end("HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\nContent-Length: " + Buffer.byteLength(body) + "\\r\\n\\r\\n" + body)
  })
})
server.listen(address, () => writeFileSync(ready, JSON.stringify({ transport, address, pid: String(process.pid), ...(process.env.CODAR_PROXY_NONCE ? { nonce: process.env.CODAR_PROXY_NONCE } : {}) })))
`

// fakeProxyDeafTwice publishes a ready naming the socket this start asked for
// without listening on it, for its first two starts, and answers like
// fakeProxy from the third: a proxy that died and a replacement that did not
// come up, then one that would. The address must be the requested one — a start
// accepts only that path now — so what the fixture models is a socket nothing
// is listening on, not a socket the plugin never asked for.
const fakeProxyDeafTwice = `#!/usr/bin/env node
// The real proxy stops when its stdin closes (main.go drains os.Stdin, and the
// transport spawns it with a pipe for exactly that reason). A stand-in that
// does not watch stdin outlives every run that starts one: twenty-five of them
// were still alive on this machine on 2026-12-11, the oldest four days old,
// each holding two sockets whose peer was gone. So the stand-in keeps the same
// contract as the thing it stands in for.
process.stdin.on("end", () => process.exit(0))
process.stdin.on("error", () => process.exit(0))
process.stdin.resume()
// The real proxy stops when its stdin closes (main.go drains os.Stdin, and the
// transport spawns it with a pipe for exactly that reason). A stand-in that
// does not watch stdin outlives every run that starts one: twenty-five of them
// were still alive on this machine on 2026-12-11, the oldest four days old,
// each holding two sockets whose peer was gone. So the stand-in keeps the same
// contract as the thing it stands in for.
import { createServer } from "node:net"
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
const argv = process.argv.slice(2)
const arg = (n) => argv[argv.indexOf(n) + 1]
const log = process.env.FAKE_PROXY_LOG
const started = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\\n").filter(Boolean).length : 0)
const n = started()
appendFileSync(log, process.pid + "\\n")
const transport = arg("-listen")
const address = arg("-address")
const ready = arg("-ready")
if (n < 2) {
  writeFileSync(ready, JSON.stringify({ transport, address, pid: String(process.pid), ...(process.env.CODAR_PROXY_NONCE ? { nonce: process.env.CODAR_PROXY_NONCE } : {}) }))
  setTimeout(() => {}, 60000)
} else {
  if (transport === "unix") rmSync(address, { force: true })
  const server = createServer((socket) => {
    let buf = ""
    socket.on("error", () => {})
    socket.on("data", (d) => {
      buf += d.toString("latin1")
      if (!buf.includes("\\r\\n\\r\\n")) return
      const body = JSON.stringify({ code: 200, from: "fake" })
      socket.end("HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\nContent-Length: " + Buffer.byteLength(body) + "\\r\\n\\r\\n" + body)
    })
  })
  server.listen(address, () => writeFileSync(ready, JSON.stringify({ transport, address, pid: String(process.pid), ...(process.env.CODAR_PROXY_NONCE ? { nonce: process.env.CODAR_PROXY_NONCE } : {}) })))
}
`

// fakeProxyScripted follows FAKE_PROXY_STEPS, one entry per start: "ok"
// listens and answers, "fail" exits before writing a ready, "deaf" writes a
// ready naming the requested address without listening on it. The shaped
// sequence is what the retry-pause test needs: a failure arms the pause, a
// success must clear the memory, and a later deaf replacement must arm it
// again.
const fakeProxyScripted = `#!/usr/bin/env node
process.stdin.on("end", () => process.exit(0))
process.stdin.on("error", () => process.exit(0))
process.stdin.resume()
import { createServer } from "node:net"
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
const argv = process.argv.slice(2)
const arg = (n) => argv[argv.indexOf(n) + 1]
const log = process.env.FAKE_PROXY_LOG
const started = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\\n").filter(Boolean).length : 0)
const n = started()
appendFileSync(log, process.pid + "\\n")
const steps = (process.env.FAKE_PROXY_STEPS || "ok").split(",")
const mode = steps[n] || steps[steps.length - 1] || "ok"
if (mode === "fail") process.exit(1)
const transport = arg("-listen")
const address = arg("-address")
const ready = arg("-ready")
const readyBody = () => JSON.stringify({ transport, address, pid: String(process.pid), ...(process.env.CODAR_PROXY_NONCE ? { nonce: process.env.CODAR_PROXY_NONCE } : {}) })
if (mode === "deaf") {
  writeFileSync(ready, readyBody())
  setTimeout(() => {}, 60000)
} else {
  if (transport === "unix") rmSync(address, { force: true })
  const server = createServer((socket) => {
    let buf = ""
    socket.on("error", () => {})
    socket.on("data", (d) => {
      buf += d.toString("latin1")
      if (!buf.includes("\\r\\n\\r\\n")) return
      const body = JSON.stringify({ code: 200, from: "fake" })
      socket.end("HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\nContent-Length: " + Buffer.byteLength(body) + "\\r\\n\\r\\n" + body)
    })
  })
  server.listen(address, () => writeFileSync(ready, readyBody()))
}
`

// withProxyEnv runs body with this test's fake proxy named, and puts every
// environment variable back whatever happens.
async function withProxyEnv(files, body, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "codar-native-fake-"))
  const saved = { bin: process.env.CODAR_PROXY_BIN, log: process.env.FAKE_PROXY_LOG, retry: process.env.CODAR_PROXY_RETRY_MS }
  const bin = join(dir, "fake-proxy.mjs")
  const log = join(dir, "starts.log")
  writeFileSync(bin, files)
  chmodSync(bin, 0o755)
  process.env.CODAR_PROXY_BIN = bin
  process.env.FAKE_PROXY_LOG = log
  // the pause after a failed start, short enough for a test; a test that has to
  // *land inside* it asks for a wide one, because a 50 ms window is smaller than
  // the scheduling gap between two awaits on a loaded machine (2026-12-25 review)
  process.env.CODAR_PROXY_RETRY_MS = String(options.retryMs ?? 50)
  const starts = () =>
    existsSync(log)
      ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => Number(line.split(" ")[0]))
      : []
  try {
    await body({ starts })
  } finally {
    if (saved.bin === undefined) delete process.env.CODAR_PROXY_BIN
    else process.env.CODAR_PROXY_BIN = saved.bin
    if (saved.log === undefined) delete process.env.FAKE_PROXY_LOG
    else process.env.FAKE_PROXY_LOG = saved.log
    if (saved.retry === undefined) delete process.env.CODAR_PROXY_RETRY_MS
    else process.env.CODAR_PROXY_RETRY_MS = saved.retry
    await closeProxy()
    for (const pid of starts()) {
      try {
        process.kill(pid, "SIGKILL")
      } catch {}
    }
    rmSync(dir, { recursive: true, force: true })
  }
}

const later = (ms) => new Promise((r) => setTimeout(r, ms))

// REGISTRY_UNREACHABLE is the shape of "the registry could not be asked", as opposed
// to a wrong answer about a version: 429 is the rate limit a shared runner meets, 5xx
// is the registry having a bad minute, and the socket spellings are what the runtime
// under the gate says when a connection dies (bun answers `Socket is closed` where
// node answers `socket hang up` — measured 2026-12-25, and re-measured the same day
// against a listening-but-deaf local registry, where both runtimes reported
// `the registry did not answer within 10 s` instead: the spellings below are the set
// seen, not a proven mechanism). A refusal of that kind skips the three network
// reads with a note; an assertion failure is still a failure.
//
// It lives at module scope and is pinned by the table test below, because the block
// that uses it is entered only when CODAR_OFFLINE is unset, so a regression in this
// list cannot make the suite red on its own (2026-12-25 review).
const REGISTRY_UNREACHABLE =
  /socket disconnected|socket hang up|socket is closed|ERR_SOCKET_CLOSED|ECONNABORTED|other side closed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|ECONNREFUSED|certificate|Client network|the registry did not answer|the registry answered (?:[45]\d\d|Socket|socket)|is not valid JSON|EPROTO|redirected more than 5 times|the registry at \S+ (?:did not answer|could not be asked)/i

// A packed tarball ships no native/bin, so this is one of the tests that skip
// in a fresh clone and inside the gate's own run.
const shippedProxy = join(dirname(fileURLToPath(import.meta.url)), "..", "native", "bin", binaryFile(process.platform, process.arch === "x64" ? "amd64" : process.arch))

test("a stale CODAR_PROXY_NONCE in the environment is not handed to a native child", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1", timeout: 60_000 }, async () => {
  // The nonce goes down stdin for a native child; the environment keeps it
  // only for a JS fixture. An inherited value would be read as the handshake
  // and published in the ready, which this spawn cannot recognise
  // (2026-12-20 review).
  const dir = mkdtempSync(join(tmpdir(), "codar-stale-nonce-"))
  const seen = join(dir, "env.txt")
  const bin = join(dir, "fixture-proxy")
  writeFileSync(bin, `#!/bin/sh\nenv > "${seen}"\nexit 0\n`)
  chmodSync(bin, 0o755)
  const saved = { bin: process.env.CODAR_PROXY_BIN, nonce: process.env.CODAR_PROXY_NONCE, retry: process.env.CODAR_PROXY_RETRY_MS }
  // A proxy another test left running answers instead of starting this
  // fixture, and the environment file is then never written. Start clean (the
  // packed suite runs all six files in one process).
  await closeProxy()
  process.env.CODAR_PROXY_BIN = bin
  process.env.CODAR_PROXY_NONCE = "stale-nonce"
  process.env.CODAR_PROXY_RETRY_MS = "1"
  try {
    const got = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((e) => e)
    assert.equal(got?.name, "NativeUnavailable", `the fixture start answered ${got}`)
    let env = ""
    for (let i = 0; i < 200 && !existsSync(seen); i++) await later(10)
    if (existsSync(seen)) env = readFileSync(seen, "utf8")
    assert.match(env, /^CODAR_MODE=desktop$/m, "the child did not run, so this test proved nothing")
    assert.doesNotMatch(env, /^CODAR_PROXY_NONCE=/m, "the inherited nonce reached the child's environment")
  } finally {
    if (saved.bin === undefined) delete process.env.CODAR_PROXY_BIN
    else process.env.CODAR_PROXY_BIN = saved.bin
    if (saved.nonce === undefined) delete process.env.CODAR_PROXY_NONCE
    else process.env.CODAR_PROXY_NONCE = saved.nonce
    if (saved.retry === undefined) delete process.env.CODAR_PROXY_RETRY_MS
    else process.env.CODAR_PROXY_RETRY_MS = saved.retry
    await closeProxy()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the shipped proxy's ready is recognised, which is what the stdin nonce buys", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1" || !existsSync(shippedProxy), timeout: 60_000 }, async () => {
  // The nonce used to travel in the child's environment, where a same-user
  // process on Linux can read it from /proc/<pid>/environ — the very adversary
  // a planted ready file defends against (2026-12-14 review). It goes down the
  // child's stdin now, and this is the test that would notice if it stopped:
  // without the nonce the ready is not this start's, the plugin waits out its
  // deadline and falls back, and transportOf says "fetch".
  //
  // Real binary, no CODAR_PROXY_BIN: the fixture path keeps the environment,
  // so a fixture-based test cannot see this.
  const native = await import("../lib/native.mjs")
  // The skip above is the tree's answer, not this test's: the first cut asked
  // native.buildDir (which is not exported) and returned early on every
  // machine, so the test passed with its own subject deleted.
  assert.ok(existsSync(shippedProxy), "this test runs only where the shipped build is")
  const saved = process.env.CODAR_PROXY_BIN
  delete process.env.CODAR_PROXY_BIN
  // From a clean slot: a proxy another test left running answers without a
  // handshake at all, and that is what made the first cut of this test pass
  // with its subject deleted.
  await native.closeProxy?.()
  try {
    // The binary is read once before it is started. A cold copy of a 6 MB
    // program on an external volume is paged in during the spawn, and that alone
    // ate the five seconds the plugin waits for a ready: 5.2 s in a full-suite
    // run on this volume on 2026-12-23, 5.6 s on a loaded machine on
    // 2026-12-18, both past the deadline while the handshake itself was fine.
    // The read is what a second start in a real session already has; charging it
    // to the nonce is what makes the test fail for the box instead of the code.
    readFileSync(shippedProxy)
    const started = Date.now()
    // The handshake, not a round trip: `proxy()` is the function that reads
    // the ready file and decides whether it is this start's, which is exactly
    // what the nonce buys. The earlier cut asked the proxy to carry a real
    // request to `api.claw.speedai.com`, so the suite reached the vendor under
    // CODAR_OFFLINE=1 (2026-12-19 review) — and it proved nothing the start
    // does not: an unrecognised ready makes `proxy()` wait out its deadline and
    // answer null, which is asserted here.
    let p = await native.proxy()
    let took = Date.now() - started
    if (!p) {
      // A start that failed leaves the pause latched, so the second try goes
      // through the door the plugin itself uses: close, then ask again. A ready
      // that is not this start's answers null every time — that is the defect
      // this test is for — so the retry cannot hide it; only a machine that was
      // still paging the binary in changes the answer.
      await native.closeProxy()
      took = Date.now() - started
      p = await native.proxy()
    }
    assert.ok(p, `the shipped proxy's ready was not recognised: the start answered nothing, or nothing that was its own (two attempts in ${took} ms)`)
    assert.ok(p.info?.address, "the recognised ready named no listener")
    // And the listener that answered is the proxy's own: a host it does not
    // carry is refused at its own gate, before anything is forwarded, so this
    // asks it a question the vendor never sees.
    const refused = await sendVia(p.info, new URL("https://not-the-vendor.example/v1/models"), { method: "POST", body: "{}" })
    assert.equal(refused.status, 403, `the proxy did not refuse a host it does not carry: ${refused.status}`)
    // The time is not asserted: on a loaded machine (load average 539,
    // 2026-12-18) a recognised start was seen at 3.6 s and 5.6 s, past the
    // 5 s deadline an unrecognised ready would also wait out.
    void took
  } finally {
    if (saved !== undefined) process.env.CODAR_PROXY_BIN = saved
    await native.closeProxy?.()
  }
})

test("a proxy that ignores SIGTERM is escalated rather than left running", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1", timeout: 60_000 }, async () => {
  // The real binary honours both signals, so this only bites a wedged or
  // replaced one — which is exactly when closeProxy runs. Before the escalation
  // the plugin removed the directory and forgot the child, leaving a process
  // unreachable and unreapable for the life of the machine, one per start
  // (2026-12-13 review, measured with a fixture that traps SIGTERM).
  const trapping = `#!/usr/bin/env node
import { createServer } from "node:net"
import { writeFileSync } from "node:fs"
process.on("SIGTERM", () => {})
const argv = process.argv.slice(2)
const arg = (n) => argv[argv.indexOf(n) + 1]
const address = arg("-address")
const ready = arg("-ready")
// It answers, so the start succeeds and closeProxy is the caller that stops
// it: a fixture that only binds left the request to time out on a machine with
// no network, and the test hung on the fetch instead of the signal.
const server = createServer((socket) => {
  socket.on("error", () => {})
  socket.on("data", () => {
    if (socket.headersSent) return
    socket.headersSent = true
    socket.end("HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\nContent-Length: 2\\r\\nConnection: close\\r\\n\\r\\n{}")
  })
})
server.listen(address, () => {
  // the log withProxyEnv reads to find the pid it cleans up
  if (process.env.FAKE_PROXY_LOG) writeFileSync(process.env.FAKE_PROXY_LOG, String(process.pid) + "\\n", { flag: "a" })
  writeFileSync(ready, JSON.stringify({ transport: "unix", address, pid: String(process.pid), ...(process.env.CODAR_PROXY_NONCE ? { nonce: process.env.CODAR_PROXY_NONCE } : {}) }))
})
setInterval(() => {}, 1000)
`
  await withProxyEnv(trapping, async ({ starts }) => {
    await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch(() => {})
    const pid = starts()[0]
    assert.ok(pid, "the fixture started")
    await closeProxy()
    // Asked *at the return*, not after a long poll. The 2026-12-31 re-review
    // measured why: with the four-second poll this row used, a `closeProxy` that
    // does not await the escalation still passed — the poll simply waited out the
    // two seconds the un-awaited timer needs, and the row was green over the very
    // defect it names. `stopChild` resolves on the child's `exit` event, which
    // Node emits after libuv has reaped it, so no zombie can answer signal 0 here:
    // 400 ms is delivery jitter on a loaded machine, two seconds is the bug.
    const waited = Date.now()
    let alive = true
    while (Date.now() - waited < 400) {
      try {
        process.kill(pid, 0)
      } catch {
        alive = false
        break
      }
      await later(20)
    }
    assert.equal(alive, false, `the child (pid ${pid}) was still running ${Date.now() - waited} ms after closeProxy returned`)
  })
})

test("a start that failed is tried again after a pause, not remembered for the process's life", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1", timeout: 60_000 }, async () => {
  // One transient failure (a spawn error, the five-second ready deadline, a
  // machine resuming from sleep) used to be cached as "there is no proxy" for
  // as long as the process lived: the desktop transport never came back, and
  // every request and chat left through Bun's TLS without saying so.
  await withProxyEnv(fakeProxyFailsOnce, async ({ starts }) => {
    const first = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((e) => e)
    assert.equal(first?.name, "NativeUnavailable", `a failed start must be NativeUnavailable, not ${first}`)
    assert.equal(starts().length, 1, "the fake proxy's failing start did not run")
    await later(120)
    const second = await proxyFetch("https://api.claw.speedai.com/v1/codar/models")
    assert.equal(second.status, 200, "the request after the pause did not reach a working proxy")
    assert.equal(starts().length, 2, "the failed start was not tried again")
  })
})

test("a dead proxy whose replacement also refuses is retried after a pause, not latched off", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1", timeout: 60_000 }, async () => {
  // After a refused socket and one refused replacement, proxyFetch set
  // `closing = true`, and proxy() then answered null until an explicit
  // closeProxy the host never makes: one outage kept the whole session on the
  // plain fetch. The failure is remembered for a pause instead.
  await withProxyEnv(fakeProxyDeafTwice, async ({ starts }) => {
    const first = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((e) => e)
    assert.equal(first?.name, "NativeUnavailable", `two refused sockets must be NativeUnavailable, not ${first}`)
    assert.equal(/not listening/.test(first.message), true, `the refusal must name the dead proxy: ${first.message}`)
    assert.equal(starts().length, 2, "the replacement was not attempted once")
    // inside the pause the same reason is given: it is the transport that is
    // out, not the machine that has no build
    const paused = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((e) => e)
    assert.equal(/not listening/.test(paused.message), true, `the pause said: ${paused.message}`)
    await later(120)
    const second = await proxyFetch("https://api.claw.speedai.com/v1/codar/models")
    assert.equal(second.status, 200, "the request after the pause did not reach a working proxy")
    assert.equal(starts().length, 3, "the transport stayed latched off instead of trying again")
  })
})

test("a successful start re-arms the retry pause for a later outage", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1", timeout: 60_000 }, async () => {
  // failedAt was set on a failed start and never cleared on a successful one:
  // after the first outage the pause was disarmed for the rest of the
  // process, so a later dead proxy with a deaf replacement spawned a fresh
  // start on every request (2026-12-19 review, reproduced with the scripted
  // fixture: starts 1 -> 3 -> 4 where the pause should have held at 3).
  //
  // What is pinned is the pair f1bac65 changed. Either half alone is invisible
  // here: a clear at a healthy start makes the old `||=` record the new outage,
  // and `if (!retrying())` refreshes a timestamp the clear left behind; only
  // both together (the pre-fix state) let the outage run unpause (measured
  // 2026-12-25: each half reverted on its own kept this test green, reverting
  // both turned it red).
  const saved = process.env.FAKE_PROXY_STEPS
  process.env.FAKE_PROXY_STEPS = "fail,ok,deaf,deaf,ok"
  try {
    await withProxyEnv(fakeProxyScripted, async ({ starts }) => {
      const first = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((e) => e)
      assert.equal(first?.name, "NativeUnavailable", `a failed start must be NativeUnavailable, not ${first}`)
      assert.equal(starts().length, 1, "the failing start ran")
      // past the pause, asked until a start runs: waiting a fixed span is what made
      // this test the machine's. A 50 ms pause is narrower than the scheduling gap
      // between two awaits on a loaded box, so the step that meant "inside the pause"
      // was already past it and answered 200 (2026-12-25 review, from one failure in
      // a full-suite run; the pause is four seconds now and every wait here is
      // bounded polling, not a sleep).
      // ask until a start has run (the pause holds the transport off starting
      // one, so a request inside it returns the same error without spending a
      // process), and ask until an answer arrives: after the outage the scripted
      // fixture has one more deaf start to spend before the healthy one, so the
      // first start past the pause is not yet the serving one.
      const untilStart = async (was, tries = 80) => {
        for (let left = tries; left > 0; left--) {
          const r = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((e) => e)
          if (starts().length > was) return r
          await later(100)
        }
        return null
      }
      const untilServing = async (tries = 150) => {
        for (let left = tries; left > 0; left--) {
          const r = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((e) => e)
          if (r?.status === 200) return r
          await later(100)
        }
        return null
      }
      const ok = await untilStart(1)
      assert.equal(ok?.status, 200, `the start after the pause did not serve: ${ok?.message}`)
      assert.equal(starts().length, 2, "the successful start ran")
      // Kill the healthy proxy; the next request finds it dead and its
      // replacement (start 3) publishes a ready without listening.
      process.kill(starts()[1], "SIGKILL")
      await later(150)
      const dead = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((e) => e)
      assert.equal(/not listening/.test(dead?.message ?? ""), true, `dead proxy + deaf replacement said: ${dead?.message}`)
      // however many starts that outage cost (the killed proxy is restarted
      // once inside the same request), the count is the baseline the pause
      // must hold at.
      const armed = starts().length
      assert.ok(armed >= 3, `the dead proxy and its replacement did not both run: ${armed} starts`)
      // Inside that pause no new start may run.
      const paused = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((e) => e)
      assert.equal(/not listening/.test(paused?.message ?? ""), true, `the pause said: ${paused?.message}`)
      assert.equal(starts().length, armed, "the pause did not hold after an earlier successful start: a new start ran")
      // past the pause, asked until one of them starts a proxy again. Waiting a
      // fixed span instead is what made this test the machine's: the step above had
      // to fall inside the pause, and on a loaded box the two awaits between them
      // took longer than a 50 ms pause, so the request meant as "inside the pause"
      // was already past it and answered 200 (2026-12-25 review; the pause is now
      // four seconds and the wait here is bounded, not fixed).
      const back = await untilServing()
      assert.equal(back?.status, 200, `the transport did not recover after the pause: ${back?.message}`)
      assert.ok(starts().length > armed, "no start ran after the pause")
    }, { retryMs: 4000 })
  } finally {
    if (saved === undefined) delete process.env.FAKE_PROXY_STEPS
    else process.env.FAKE_PROXY_STEPS = saved
  }
})

test("the release digest says the same thing the build manifest does", { skip: process.platform === "win32" || !existsSync(join(here, "..", "native", "bin", "builds.json")), timeout: 120_000 }, async () => {
  // The tag-triggered CI job and the releasing machine run this one script, so
  // its output is what a release is compared against. If it drifted from the
  // manifest the comparison would be between two different questions
  // (2026-11-29 review).
  const { execFileSync } = await import("node:child_process")
  const root = join(here, "..")
  const out = execFileSync(process.execPath, [join(root, "scripts", "release-digest.mjs")], { encoding: "utf8" })
  const lines = out.trim().split("\n")
  const manifest = JSON.parse(readFileSync(join(root, "native", "bin", "builds.json"), "utf8"))
  assert.equal(lines[0], `source ${manifest.sourceHash}`, "the first line is the tree's fingerprint")
  const names = Object.keys(manifest.builds).sort()
  assert.equal(lines.length - 1, names.length, "one line per build the manifest records")
  for (const line of lines.slice(1)) {
    const [digest, name] = line.split(/\s+/)
    assert.ok(manifest.builds[name], `${name} is not in the manifest`)
    assert.equal(digest, manifest.builds[name].sha256, `${name}'s digest is the manifest's`)
  }
})

test("a digest directory built from another source says so instead of passing", { skip: process.platform === "win32" || !existsSync(join(here, "..", "native", "bin", "builds.json")), timeout: 60_000 }, async () => {
  // The header promised this and the code did not do it: a copy of another
  // tree's builds, all five named right, exited 0 and produced a SHA256SUMS
  // stating this source over those bytes — measured 2026-12-16 on a copy of
  // native/bin whose manifest named a different source. The bytes are tiny
  // stand-ins here because the manifest gate runs before any of them is read.
  const { spawnSync } = await import("node:child_process")
  const root = join(here, "..")
  const real = JSON.parse(readFileSync(join(root, "native", "bin", "builds.json"), "utf8"))
  const names = Object.keys(real.builds)
  const make = (manifest, tamper = null) => {
    const dir = mkdtempSync(join(tmpdir(), "codar-digest-"))
    for (const name of names) writeFileSync(join(dir, name), `stand-in for ${name}\n`)
    if (manifest) writeFileSync(join(dir, "builds.json"), JSON.stringify(manifest))
    if (tamper) writeFileSync(join(dir, tamper), "changed after the manifest\n")
    return dir
  }
  const digest = (dir) => spawnSync(process.execPath, [join(root, "scripts", "release-digest.mjs"), dir], { encoding: "utf8" })
  const record = (sourceHash, sizes) => ({
    sourceHash,
    builds: Object.fromEntries(names.map((n) => [n, { ...real.builds[n], sha256: sizes[n] }])),
  })
  const tiny = Object.fromEntries(names.map((n) => [n, sha256Of(join(root, "native", "bin", n))]))
  const created = []
  try {
    // another tree's manifest, same five names
    const foreign = make(record("0".repeat(64), tiny))
    created.push(foreign)
    const said = digest(foreign)
    assert.equal(said.status, 2, `a foreign directory passed: ${said.stdout}${said.stderr}`)
    assert.match(said.stderr, /built from another source/, "and names the reason")
    assert.equal(said.stdout.includes("source "), false, "no source line was printed for it")

    // no manifest at all: the bytes cannot say where they came from
    const bare = make(null)
    created.push(bare)
    const noManifest = digest(bare)
    assert.equal(noManifest.status, 2, `a directory with no manifest passed: ${noManifest.stdout}${noManifest.stderr}`)
    assert.match(noManifest.stderr, /builds\.json/, "and says which file is missing")

    // this tree's source, but a file that changed after the manifest was written
    const right = { ...tiny }
    const dir = make(record(real.sourceHash, right), names[0])
    created.push(dir)
    const mixed = digest(dir)
    assert.equal(mixed.status, 2, `a mixed directory passed: ${mixed.stdout}${mixed.stderr}`)
    assert.match(mixed.stderr, /is not the build builds\.json recorded/, "and names the file")
  } finally {
    for (const dir of created) rmSync(dir, { recursive: true, force: true })
  }
})

test("the release digest refuses the builds --check refuses", { skip: process.platform === "win32" || !existsSync(join(here, "..", "native", "bin", "builds.json")), timeout: 60_000 }, async () => {
  // The two gates of one directory disagreed: release-digest checked names and
  // manifest digests only, so a build that lost its executable bit, or one
  // swapped for the other architecture with the manifest updated, printed a
  // full digest while --check --strict refused the same directory
  // (2026-12-22 re-review).
  const { spawnSync } = await import("node:child_process")
  const root = join(here, "..")
  const bin = join(root, "native", "bin")
  const out = mkdtempSync(join(tmpdir(), "codar-digest-inspect-"))
  const digest = (d) => spawnSync(process.execPath, [join(root, "scripts", "release-digest.mjs"), d], { encoding: "utf8" })
  try {
    cpSync(bin, out, { recursive: true })
    // a non-executable file
    chmodSync(join(out, binaryFile("darwin", "amd64")), 0o644)
    const noExec = digest(out)
    assert.notEqual(noExec.status, 0, `the digest passed a non-executable build: ${noExec.stdout}${noExec.stderr}`)
    assert.match(noExec.stdout + noExec.stderr, /codar-proxy-darwin-amd64 not executable/, "and names why")
    // the other architecture's bytes under this name, manifest digest updated
    chmodSync(join(out, binaryFile("darwin", "amd64")), 0o755)
    copyFileSync(join(out, binaryFile("darwin", "arm64")), join(out, binaryFile("darwin", "amd64")))
    const manifestPath = join(out, "builds.json")
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
    manifest.builds[binaryFile("darwin", "amd64")].sha256 = sha256Of(join(out, binaryFile("darwin", "amd64")))
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
    const swapped = digest(out)
    assert.notEqual(swapped.status, 0, `the digest passed another target's bytes: ${swapped.stdout}${swapped.stderr}`)
    assert.match(swapped.stdout + swapped.stderr, /codar-proxy-darwin-amd64 built for arm64, not amd64/, "and names the target it is")
    // the byte flip with the manifest re-recorded: every gate that reads its
    // evidence out of native/bin passes, because builds.json is gitignored and
    // sits beside the bytes it vouches for. The committed seal is the copy that
    // cannot be moved with them (2026-12-31 review).
    // A fresh copy: the case above left another fault in `out`, and the ordered
    // gates name that one first. This case is about a directory whose only fault
    // is one the manifest agrees with.
    rmSync(join(out, binaryFile("darwin", "amd64")))
    copyFileSync(join(bin, binaryFile("darwin", "amd64")), join(out, binaryFile("darwin", "amd64")))
    cpSync(join(bin, "builds.json"), manifestPath)
    const agree = digest(out)
    assert.equal(agree.status, 0, `the restored copy should pass: ${agree.stdout}${agree.stderr}`)
    const flipped = join(out, binaryFile("darwin", "arm64"))
    const bytes = Buffer.from(readFileSync(flipped))
    bytes[3_000_000] ^= 0xff
    writeFileSync(flipped, bytes)
    const reSealed = JSON.parse(readFileSync(manifestPath, "utf8"))
    reSealed.builds[binaryFile("darwin", "arm64")].sha256 = sha256Of(flipped)
    writeFileSync(manifestPath, JSON.stringify(reSealed, null, 2))
    const tampered = digest(out)
    assert.notEqual(tampered.status, 0, `the digest passed a tampered build whose manifest agreed: ${tampered.stdout}${tampered.stderr}`)
    assert.match(tampered.stdout + tampered.stderr, /is not the sealed build/, "and names the seal as what disagrees")
    // a directory the seal says nothing about is not a pass either
    chmodSync(join(out, binaryFile("darwin", "amd64")), 0o644)
    // The seal half, driven through its own CLI. Nothing in the suite ran
    // `--seal` before, so the record every release is now compared against was the
    // one part of this gate no row could turn red (2026-12-31 re-review — CI's
    // macOS job was the only caller).
    const sealAt = mkdtempSync(join(tmpdir(), "codar-seal-"))
    const sealBin = join(sealAt, "native", "bin")
    mkdirSync(sealBin, { recursive: true })
    cpSync(bin, sealBin, { recursive: true })
    const sealEnv = { ...process.env, CODAR_OFFLINE: "1", CODAR_NATIVE_OUT: sealBin }
    const seal = () => spawnSync(process.execPath, [join(root, "scripts", "build-native.mjs"), "--seal"], { cwd: root, encoding: "utf8", env: sealEnv })
    try {
      const first = seal()
      assert.equal(first.status, 0, `sealing a directory that agrees with its manifest failed: ${first.stdout}${first.stderr}`)
      const lockPath = join(sealAt, "native", "builds.lock.json")
      const lock = JSON.parse(readFileSync(lockPath, "utf8"))
      assert.equal(Object.keys(lock.builds).length, 5, "it records all five builds")
      for (const name of Object.keys(lock.builds)) {
        assert.equal(lock.builds[name].sha256, sha256Of(join(sealBin, name)), `${name} is sealed as the bytes on disk`)
      }
      const again = seal()
      assert.equal(again.status, 0, `a second seal failed: ${again.stderr}`)
      assert.equal(readFileSync(lockPath, "utf8"), JSON.stringify(lock, null, 2) + "\n", "and a seal that moves nothing writes nothing new")
      // a byte flipped, the manifest left alone: sealing is refused, and nothing is
      // written — the gate that lets a person say "these bytes" must not let them
      // say it about bytes the manifest already disowns.
      const victim = join(sealBin, binaryFile("linux", "arm64"))
      const vbytes = Buffer.from(readFileSync(victim))
      vbytes[2_400_000] ^= 0xff
      writeFileSync(victim, vbytes)
      const before = readFileSync(lockPath, "utf8")
      const refused = seal()
      assert.notEqual(refused.status, 0, "sealing agreed with a manifest the bytes contradict")
      assert.match(refused.stdout + refused.stderr, /is not the bytes this tree built/, "and says which byte disagrees")
      assert.equal(readFileSync(lockPath, "utf8"), before, "nothing was rewritten by the refused seal")
      // re-record the manifest, and the seal now moves — saying so on the way out,
      // because the diff of a committed file is the alarm this record exists to raise.
      const reMan = JSON.parse(readFileSync(join(sealBin, "builds.json"), "utf8"))
      reMan.builds[binaryFile("linux", "arm64")].sha256 = sha256Of(victim)
      writeFileSync(join(sealBin, "builds.json"), JSON.stringify(reMan, null, 2))
      const moved = seal()
      assert.equal(moved.status, 0, `the re-seal failed: ${moved.stderr}`)
      assert.match(moved.stdout, /re-sealed codar-proxy-linux-arm64: [0-9a-f]{12}… -> [0-9a-f]{12}…/, "it names what moved")
      assert.doesNotMatch(moved.stdout.split("re-sealed")[1] ?? "", /darwin/, "and only what moved")
    } finally {
      rmSync(sealAt, { recursive: true, force: true })
    }
    const noSeal = spawnSync(process.execPath, [join(root, "scripts", "release-digest.mjs"), out], {
      encoding: "utf8",
      env: { ...process.env, CODAR_SEAL_FILE: join(out, "absent.lock.json") },
    })
    assert.notEqual(noSeal.status, 0, "an unreadable seal refuses the release, like a missing manifest")
    chmodSync(join(out, binaryFile("darwin", "amd64")), 0o755)
    // a build older than the source it claims to come from: --check refuses it
    // as stale, and the digest passed it while inspectTarget ran without the
    // source's clock (2026-12-22 re-review). A fresh copy of the real builds,
    // so the only fault is the age.
    const agedDir = mkdtempSync(join(tmpdir(), "codar-digest-aged-"))
    try {
      cpSync(bin, agedDir, { recursive: true })
      const agedFile = join(agedDir, binaryFile("darwin", "arm64"))
      utimesSync(agedFile, new Date("2020-01-01T00:00:00Z"), new Date("2020-01-01T00:00:00Z"))
      const aged = digest(agedDir)
      assert.notEqual(aged.status, 0, `the digest passed a stale build: ${aged.stdout}${aged.stderr}`)
      assert.match(aged.stdout + aged.stderr, /older than its source/, "and says it is stale")
    } finally {
      rmSync(agedDir, { recursive: true, force: true })
    }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test("staging refuses an empty build directory before it writes anything", { timeout: 120_000 }, async () => {
  // The five platform packages cannot be overwritten once published, so a
  // release that stages (or publishes) stale or missing builds is not
  // recoverable at the same version. The gate runs before staging, and its
  // sentence has to name the fix.
  const empty = mkdtempSync(join(tmpdir(), "codar-nobuild-"))
  try {
    const run = (args) =>
      spawnSync(process.execPath, [join(here, "..", "scripts", "native-packages.mjs"), ...args], {
        cwd: join(here, ".."),
        encoding: "utf8",
        env: { ...process.env, CODAR_NATIVE_OUT: empty },
      })
    for (const args of [[], ["--check"]]) {
      const out = run(args)
      assert.equal(out.status, 1, `${args.join(" ") || "staging"} passed with no builds: ${out.stdout}${out.stderr}`)
      assert.match(out.stderr, /no build/, `the refusal did not name the builds: ${out.stderr}`)
      assert.match(out.stderr, /native:all/, "the refusal did not name the fix")
    }
    assert.deepEqual(readdirSync(empty), [], "staging wrote something before the gate refused")
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
})

test("the proxy's head bound is longer than the plugin's, so one sentence decides", async () => {
  // The two live in different languages and nothing at runtime compares them,
  // which is how both came to be two minutes: a silent vendor could then
  // surface as either the plugin's "no answer in time" or the proxy's 504, and
  // the card is worded for the first (2026-12-16 review). Read from the two
  // files, because this is the only place the pair is visible at all.
  const go = readFileSync(join(here, "..", "native", "cmd", "codar-proxy", "main.go"), "utf8")
  const js = readFileSync(join(here, "..", "lib", "native.mjs"), "utf8")
  const goLine = /const requestTimeout = ([^\n]+)/.exec(go)?.[1] ?? ""
  const jsLine = /const NO_ANSWER_MS = ([^\n]+)/.exec(js)?.[1] ?? ""
  assert.ok(goLine && jsLine, `both bounds are where this reads them: ${JSON.stringify([goLine, jsLine])}`)
  const secs = (text) => {
    // "2*time.Minute + 20*time.Second" and "2 * 60 * 1000"
    let ms = 0
    for (const m of text.matchAll(/(\d+)\s*\*\s*(60)?\s*\*?\s*1000|(\d+)\s*\*\s*time\.(Minute|Second)/g)) {
      if (m[1]) ms += Number(m[1]) * (m[2] ? 60 : 1) * 1000
      else ms += Number(m[3]) * (m[4] === "Minute" ? 60000 : 1000)
    }
    return ms
  }
  const proxyMs = secs(goLine)
  const pluginMs = secs(jsLine)
  assert.ok(pluginMs > 0 && proxyMs > 0, `both parsed: proxy=${proxyMs} plugin=${pluginMs}`)
  assert.ok(proxyMs > pluginMs, `the proxy's ${proxyMs} ms bound does not outlast the plugin's ${pluginMs} ms one`)
})

test("a shared temp directory is not one a tcp token may travel in", async () => {
  // The Windows service case: TEMP unset, the runtime falls back to
  // %windir%\temp, and LOCALAPPDATA is gone too. The ready there names the
  // live tcp token, and 0600 is not an ACL on Windows, so another user could
  // borrow the proxy while it runs (2026-11-28 review). Such a start is
  // refused; the request falls back to the plain fetch.
  const { tempIsShared } = await import("../lib/native.mjs")
  const env = { SystemRoot: "C:\\Windows" }
  const shared = "C:\\Windows\\temp"
  assert.equal(tempIsShared(env, "win32", shared), true, "the shared root was accepted")
  const own = mkdtempSync(join(tmpdir(), "codar-localappdata-"))
  try {
    assert.equal(tempIsShared({ ...env, LOCALAPPDATA: own }, "win32", shared), false, "a per-user tree beside the shared temp was refused")
  } finally {
    rmSync(own, { recursive: true, force: true })
  }
  assert.equal(tempIsShared(env, "darwin", "/tmp"), false, "POSIX temp was read as shared")
  assert.equal(tempIsShared({ ...env, LOCALAPPDATA: "C:\\nowhere" }, "win32", shared), true, "a per-user tree that is not there was trusted")

  // ProgramData and Public are the additional shared roots (2026-12-05 review):
  // a service whose TEMP pointed at either kept its live tcp token there.
  assert.equal(tempIsShared({ ...env, SystemRoot: "C:\\Windows" }, "win32", "C:\\ProgramData\\Temp"), true, "ProgramData is shared")
  assert.equal(tempIsShared({ ...env, SystemRoot: "C:\\Windows" }, "win32", "C:\\Users\\Public\\Temp"), true, "Public is shared")
  assert.equal(tempIsShared({ ...env, SystemRoot: "C:\\Windows" }, "win32", "C:\\Users\\alice\\AppData\\Local\\Temp"), false, "a per-user temp is not shared")
  assert.equal(tempIsShared({ ...env, SystemRoot: "C:\\Windows" }, "win32", "C:\\Users\\Public\\Temp\\a\\nested"), true, "anything under a shared root is shared")

})

test("a ready without this start's nonce is not this start's", async () => {
  // The pid was the only thing tying a ready to its spawn, and on Windows the
  // port is the OS's choice: a same-user process could write a ready with the
  // real child's pid and its own loopback port, and sendVia would have sent
  // the account's Authorization there (2026-11-28 review). The nonce is made
  // by the parent and reaches only its own child.
  const { readyIsOurs } = await import("../lib/native.mjs")
  const nonce = "a".repeat(32)
  assert.equal(readyIsOurs({ nonce }, nonce), true, "the child's own echo was refused")
  assert.equal(readyIsOurs({ nonce: "b".repeat(32) }, nonce), false, "another nonce was accepted")
  assert.equal(readyIsOurs({}, nonce), false, "a ready with no nonce was accepted")
  assert.equal(readyIsOurs({ nonce }, ""), false, "an empty expectation was accepted")
  assert.equal(readyIsOurs(null, nonce), false, "a missing ready was accepted")
})

test("a staged package that is not the build it claims is refused", async () => {
  // Staging copies, so the file in the package must be the file in native/bin.
  // Size and mode alone passed a stale file left from an earlier version and a
  // hand-edited one (2026-11-27 review).
  const { stagePackages, checkPackages } = await import("../scripts/native-packages.mjs")
  const root = mkdtempSync(join(tmpdir(), "codar-staged-"))
  const bin = join(root, "bin")
  const out = join(root, "packages")
  mkdirSync(bin, { recursive: true })
  const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version
  const { binaryFile } = await import("../native/binary-name.mjs")
  const targets = [{ os: "darwin", arch: "arm64", file: binaryFile("darwin", "arm64") }, { os: "linux", arch: "arm64", file: binaryFile("linux", "arm64") }]
  try {
    for (const t of targets) {
      writeFileSync(join(bin, t.file), Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(8192, 1)]))
      chmodSync(join(bin, t.file), 0o755)
    }
    const wrote = stagePackages({ bin, out, version, targets })
    assert.equal(wrote.length, 2, "staging did not write the packages")
    const ok = checkPackages({ dir: out, version, bin, targets })
    assert.deepEqual(ok.map((r) => r.state), ["present", "present"], `freshly staged packages were refused: ${JSON.stringify(ok)}`)

    // the same size and mode, different bytes
    const victim = join(out, wrote[0].name, "bin", targets[0].file)
    const bytes = readFileSync(victim)
    bytes[bytes.length - 1] ^= 0xff
    writeFileSync(victim, bytes)
    chmodSync(victim, 0o755)
    const rows = checkPackages({ dir: out, version, bin, targets })
    assert.equal(rows[0].state, "broken", "a package carrying bytes that are not the build passed")
    assert.match(rows[0].reason, /is not the build in/)

    // The other package, untouched: what sits in `bin` is the answer, not just
    // the one file the manifest names. A symlink reads as a file through
    // `statSync`, and npm packs the bytes it points at; a second build beside it
    // is packed too, so a linux binary rode along in a darwin package while
    // --check said `present` (measured 2026-12-31: that pack grew by 6.2 MB and
    // nothing named it).
    const other = join(out, wrote[1].name, "bin", targets[1].file)
    const real = join(bin, targets[1].file)
    unlinkSync(other)
    symlinkSync(real, other)
    const linked = checkPackages({ dir: out, version, bin, targets })
    assert.equal(linked[1].state, "broken", "a staged build that is a pointer passed for a build")
    assert.match(linked[1].reason, /is a link, not a staged file/)
    unlinkSync(other)
    copyFileSync(real, other)
    chmodSync(other, 0o755)

    // The mode question, asked of the staged tree rather than the build directory.
    // `build-native --check` refuses a writable build since 2027-01-01, but a re-review
    // found it never reads `native/packages` at all: chmod 777 one staged binary, leave
    // the build beside it at 0755, and `--check` still printed `present` for that package
    // — the bytes match, so nothing asked who else may write the file npm ships.
    if (process.platform !== "win32") {
      chmodSync(other, 0o777)
      const world = checkPackages({ dir: out, version, bin, targets })
      assert.equal(world[1].state, "broken", "a staged binary writable by group or other passed for a release file")
      assert.match(world[1].reason, /writable by group or other/, "and names the mode, not the bytes")
      chmodSync(other, 0o755)
      assert.equal(checkPackages({ dir: out, version, bin, targets })[1].state, "present", "the same file at 0755 is staged again")
    }

    // The same question one level up, which the round that wrote the rule *below* it did not
    // ask: `bin` itself may be the link. A private directory holding one clean build, pointed
    // at from where the package's `bin` should be, read `present` — stat and lstat of the file
    // inside it both look right, and npm packs the target's bytes (2027-01-01 review, from the
    // lane that turned this repository's own "a gate file behind a link is not a gate" rule
    // onto the staged package).
    if (process.platform !== "win32") {
      const pkgBin = join(out, wrote[1].name, "bin")
      const moved = pkgBin + "-real"
      renameSync(pkgBin, moved)
      symlinkSync(moved, pkgBin)
      const walked = checkPackages({ dir: out, version, bin, targets })
      assert.equal(walked[1].state, "broken", "a bin directory that is a link passed for a staged directory")
      assert.match(walked[1].reason, /bin directory is a link/, "and names the level the link was found at")
      unlinkSync(pkgBin)
      renameSync(moved, pkgBin)
      assert.equal(checkPackages({ dir: out, version, bin, targets })[1].state, "present", "the same package with a directory of its own is staged again")
    }

    // And a package with no `bin` directory at all is refused *as* a missing directory. The
    // round that added the link check above lstat'ed it first, so ENOENT answered "cannot be
    // lstat'ed"; the first fix let it fall through, which reported `bin/<file> missing` — the
    // file-level sentence for a package with no directory, and a gate that answers with the
    // wrong sentence has no row that can pin the right one (2027-01-01 re-review, measured by
    // removing the directory and reading which reason came back both times).
    {
      const pkgBin = join(out, wrote[1].name, "bin")
      const kept = pkgBin + "-kept"
      renameSync(pkgBin, kept)
      const gone = checkPackages({ dir: out, version, bin, targets })
      assert.equal(gone[1].state, "broken", "a package with no bin directory passed")
      assert.match(gone[1].reason, /no bin directory/, `and the gate did not say why: ${gone[1].reason}`)
      renameSync(kept, pkgBin)
      assert.equal(checkPackages({ dir: out, version, bin, targets })[1].state, "present", "putting the directory back stages it again")
    }

    writeFileSync(join(out, wrote[1].name, "bin", "codar-proxy-freebsd-amd64"), Buffer.alloc(8192, 2))
    const stray = checkPackages({ dir: out, version, bin, targets })
    assert.equal(stray[1].state, "broken", "a second build in the package's bin passed")
    assert.match(stray[1].reason, /bin holds codar-proxy-freebsd-amd64 beside/, "and names the intruder")
    unlinkSync(join(out, wrote[1].name, "bin", "codar-proxy-freebsd-amd64"))
    assert.deepEqual(checkPackages({ dir: out, version, bin, targets }).map((r) => r.state), ["broken", "present"], "removing the intruder leaves only the byte change above")

    // The exec bit is read from the tarball npm would write, not from this
    // machine's stat, because the release that ships a mode 0o666 binary is the
    // one made on a platform whose stat says nothing (2026-12-31 review).
    const { modeProblems } = await import("../scripts/native-packages.mjs")
    assert.deepEqual(modeProblems([{ name: "p", file: "bin/x", mode: 0o755 }]), [], "an executable entry is what ships")
    assert.match(modeProblems([{ name: "p", file: "bin/x", mode: 0o644 }])[0] ?? "", /without an exec bit/, "a non-executable one is named")
    assert.match(modeProblems([{ name: "p", file: "bin/x", mode: null }])[0] ?? "", /npm did not say/, "and an npm that did not answer is not a pass")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a staged package carries its licence and a file list that packs both", async () => {
  // npm packs what `files` names, and the package states MIT. A manifest that
  // omits the field must not turn a missing licence into a pass, and a list
  // without bin/LICENSE must not ship a package the runtime cannot spawn
  // (2026-12-20 review).
  const { stagePackages, checkPackages } = await import("../scripts/native-packages.mjs")
  const root = mkdtempSync(join(tmpdir(), "codar-license-"))
  const bin = join(root, "bin")
  const out = join(root, "packages")
  mkdirSync(bin, { recursive: true })
  const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version
  const targets = [{ os: "darwin", arch: "arm64", file: binaryFile("darwin", "arm64") }]
  try {
    writeFileSync(join(bin, targets[0].file), Buffer.concat([headerFor("darwin", "arm64"), Buffer.alloc(8192)]))
    chmodSync(join(bin, targets[0].file), 0o755)
    const [staged] = stagePackages({ bin, out, version, targets })
    const dir = join(out, staged.name)
    const manifestPath = join(dir, "package.json")
    const original = readFileSync(manifestPath, "utf8")
    assert.deepEqual(checkPackages({ dir: out, version, bin, targets }).map((r) => r.state), ["present"])

    unlinkSync(join(dir, "LICENSE"))
    let row = checkPackages({ dir: out, version, bin, targets })[0]
    assert.equal(row.state, "broken")
    assert.match(row.reason, /LICENSE/)

    const noFiles = JSON.parse(original)
    delete noFiles.files
    writeFileSync(manifestPath, JSON.stringify(noFiles))
    writeFileSync(join(dir, "LICENSE"), "MIT\n")
    row = checkPackages({ dir: out, version, bin, targets })[0]
    assert.equal(row.state, "broken", "a manifest with no files list passed")
    assert.match(row.reason, /files/)

    const onlyBin = JSON.parse(original)
    onlyBin.files = ["bin"]
    writeFileSync(manifestPath, JSON.stringify(onlyBin))
    row = checkPackages({ dir: out, version, bin, targets })[0]
    assert.equal(row.state, "broken", "a files list without LICENSE passed")
    assert.match(row.reason, /LICENSE/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a half-published version is finished, not refused, and a foreign tarball stops the run", async () => {
  // A run that stopped after the second package left three behind it, and
  // re-running the same version used to refuse everything ("already
  // published") with no way forward: the version was dead (2026-11-28 review).
  // The packages the registry holds with THESE bytes are done; a package it
  // holds with another digest under this version is one npm cannot replace.
  const { publishPlan } = await import("../scripts/native-packages.mjs")
  const wrote = [{ name: "a", dir: "a" }, { name: "b", dir: "b" }, { name: "c", dir: "c" }]
  const want = { a: "sha-a", b: "sha-b", c: "sha-c" }
  const integrityOf = (n) => want[n]
  assert.deepEqual(publishPlan(wrote, [], {}, integrityOf), { skip: [], conflicts: [], unverified: [], pending: ["a", "b", "c"] }, "an untouched version must publish all five")
  assert.deepEqual(publishPlan(wrote, ["a"], { a: "sha-a" }, integrityOf), { skip: ["a"], conflicts: [], unverified: [], pending: ["b", "c"] }, "a package with this digest must be skipped, not refused")
  assert.deepEqual(publishPlan(wrote, ["a", "b"], { a: "sha-a", b: "sha-b" }, integrityOf), { skip: ["a", "b"], conflicts: [], unverified: [], pending: ["c"] }, "a run that stopped after two must finish the third")
  const clash = publishPlan(wrote, ["a"], { a: "sha-other" }, integrityOf)
  assert.deepEqual(clash.conflicts, [{ name: "a", got: "sha-other", want: "sha-a" }], "another tarball under the version was not a conflict")
  assert.deepEqual(publishPlan(wrote, ["a"], {}, integrityOf).pending, ["b", "c"], "a registry that states no digest must be answered on the version, as landed() is")
  // The other side of that line, and the one that let a release claim a match it never computed:
  // when THIS build's digest cannot be read (npm missing, a locked cache, a new --json shape), an
  // already-present version is not "published with this build's digest" (2026-12-31 review).
  const unreadable = publishPlan(wrote, ["a"], { a: "sha512-SOMEONE-ELSE" }, () => "")
  assert.deepEqual(unreadable.unverified, ["a"], "an unreadable local digest is unverified")
  assert.deepEqual(unreadable.skip, [], "and it is never reported as a match")
  assert.deepEqual(unreadable.pending, ["b", "c"], "the rest still waits its turn")
  assert.deepEqual(publishPlan(wrote, ["a"], {}, integrityOf).conflicts, [], "a registry that states no digest is still not a conflict")
})

test("a publish that failed is asked about, and only a version the registry has counts", async () => {
  // npm can report an error while the registry took the version, and the
  // packument lags the write. The release loop used to stop on the exit code
  // alone, which left four of five packages published and no way forward at
  // the same version.
  const { landed } = await import("../scripts/native-packages.mjs")
  let calls = 0
  assert.equal(landed("x", "1.0.0", { tookFn: () => (++calls < 3 ? [] : ["x"]), attempts: 3, pauseMs: 5 }), true, "a version that appeared after a moment was read as missing")
  assert.equal(calls, 3, "the registry was not asked again")
  assert.equal(landed("x", "1.0.0", { tookFn: () => [], attempts: 2, pauseMs: 5 }), false, "a version that never landed was read as published")
  assert.equal(landed("x", "1.0.0", { tookFn: () => { throw new Error("down") }, attempts: 2, pauseMs: 5 }), false, "an unreachable registry counted as a pass")
})

test("a build is checked against the source it was made from, and a foreign one is refused", { timeout: 120_000 }, async () => {
  // mtime says when a file was touched, and `cp` touches it: a stale binary
  // from this same repo passed every other check before the fingerprint. The
  // record `go version -m` reads says which program a file is; the fingerprint
  // built into it says which sources.
  const { buildInfoOf } = await import("../scripts/build-native.mjs")
  const dir = mkdtempSync(join(tmpdir(), "codar-buildinfo-"))
  try {
    const fake = join(dir, "fake.bin")
    writeFileSync(fake, Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(4096, 7)]))
    // The reader is driven with a stub here and in the two lines below: the
    // answer comes from `go version -m`, and a runner without a Go toolchain
    // (the macOS CI job has none) must not turn this into a skipped check that
    // still reads as a pass.
    const got = buildInfoOf(fake, () => ({ status: 1, stdout: "", stderr: "could not read Go build info: unrecognized file format" }))
    assert.equal(got?.ok, false, "a file with no Go build record read as this repo's build")
    const mine = buildInfoOf(fake, () => ({ status: 0, stdout: "x: go1.26.7\n\tpath\tgithub.com/MisonL/magpie-plugin-codar/native/cmd/codar-proxy\n" }))
    assert.equal(mine?.ok, true, "this repo's own build record was refused")
    const other = buildInfoOf(fake, () => ({ status: 0, stdout: "x: go1.26.7\n\tpath\tgithub.com/someone/else\n" }))
    assert.equal(other?.ok, false, "another module's build record was accepted")
    // Go absent is "no answer", not a pass
    assert.equal(buildInfoOf(fake, () => ({ error: { code: "ENOENT" } })), null, "a machine without go was read as a pass")
    // and a file with this repo's record but another tree's bytes is not this
    // tree's build: the fingerprint is carried inside the binary
    const { carriesSource } = await import("../scripts/build-native.mjs")
    assert.equal(carriesSource(fake), false, "a file with no fingerprint was read as this tree's build")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a plain --check refuses an unusable build too, not only --strict", { timeout: 120_000 }, async () => {
  // `--check` printed five missing targets and exited 0: the documented gate
  // spelling is `--check --strict`, and a release step that dropped the flag
  // waved the release through (2026-11-27 review). The two spellings answer
  // the same, with the flag naming the wording only.
  const empty = mkdtempSync(join(tmpdir(), "codar-check-nobuild-"))
  try {
    const run = (args) =>
      spawnSync(process.execPath, [join(here, "..", "scripts", "build-native.mjs"), ...args], {
        cwd: join(here, ".."),
        encoding: "utf8",
        env: { ...process.env, CODAR_NATIVE_OUT: empty },
      })
    for (const args of [["--check"], ["--check", "--strict"]]) {
      const out = run(args)
      assert.equal(out.status, 1, `${args.join(" ")} passed with no builds: ${out.stdout}${out.stderr}`)
      assert.match(out.stdout, /missing /, "the report still says what is missing")
    }
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
})

test("every files spelling npm packs the builds from is refused", async () => {
  // npm reads a bare directory, a "/**" glob and a "./" prefix as the same
  // members, and only the exact "native/bin" string used to be refused
  // (2026-11-27 review).
  const { mainPackageProblems } = await import("../scripts/native-packages.mjs")
  const { buildTargets } = await import("../scripts/build-native.mjs")
  const { packageName } = await import("../native/binary-name.mjs")
  const base = {
    version: "0.3.5",
    optionalDependencies: Object.fromEntries(buildTargets.map((t) => [packageName(t.os, t.arch), "0.3.5"])),
  }
  for (const files of [
    ["native/bin"], ["./native/bin"], ["native/bin/**"], ["native/**"], ["native"],
    // npm packs any path under native/ that holds a build; the staging tree
    // and a relocated bin directory are what a release actually has
    // (2026-11-28 review)
    ["native/packages"], ["native/bin-win"], ["native/bin/*.exe"],
  ]) {
    const said = mainPackageProblems({ ...base, files }).join(" ")
    assert.match(said, /files names native\/bin/, `${JSON.stringify(files)} slipped past the manifest check`)
  }
  for (const files of [["lib"], ["native/other"], ["scripts/**"]]) {
    assert.deepEqual(mainPackageProblems({ ...base, files }), [], `${JSON.stringify(files)} was read as shipping the builds`)
  }
  // npm also accepts an object of names in bundleDependencies
  const named = packageName(buildTargets[0].os, buildTargets[0].arch)
  for (const field of ["bundleDependencies", "bundledDependencies"]) {
    const said = mainPackageProblems({ ...base, [field]: { [named]: true } }).join(" ")
    assert.match(said, /bundled into the main package/, `a ${field} object hid a platform package`)
  }
})

test("a fingerprint appended to another build is not this tree's build", { timeout: 120_000 }, async () => {
  // The marker inside a binary is a string the linker wrote, and a string can
  // be appended to any file: the review of 2026-11-27 appended this tree's
  // marker to a build from other sources and watched --check --strict and
  // --buildinfo both pass. The manifest records the sha256 of the bytes the
  // build produced, which an append cannot satisfy.
  const { manifestProblems, recordBuild, sourceHash, sha256Of, binaryName } = await import("../scripts/build-native.mjs")
  const dir = mkdtempSync(join(tmpdir(), "codar-manifest-"))
  try {
    const t = { os: "darwin", goos: "darwin", arch: "amd64", go: "1.24.3", directive: "1.24.0", godebug: "" }
    const file = join(dir, binaryName(t))
    writeFileSync(file, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.alloc(4096, 7)]))
    // no manifest yet: nothing can vouch for it
    assert.match(manifestProblems(dir, t)[0] ?? "", /no builds\.json/, "a directory with no manifest read as vouched for")
    recordBuild(dir, binaryName(t), { sha256: sha256Of(file), goos: t.goos, goarch: t.arch, go: "go1.24.3", godebug: "" })
    assert.deepEqual(manifestProblems(dir, t), [], "a recorded build was refused")
    // the review's attack: same tree's marker, bytes that are not the build
    writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from(`codar-proxy-source:${sourceHash()}`)]))
    assert.match(manifestProblems(dir, t)[0] ?? "", /not the bytes this tree built/, "an appended fingerprint satisfied the manifest")
    // a manifest for other sources vouches for nothing
    recordBuild(dir, binaryName(t), { sha256: sha256Of(file), goos: t.goos, goarch: t.arch, go: "go1.24.3", godebug: "" }, "0".repeat(64))
    assert.match(manifestProblems(dir, t)[0] ?? "", /other sources/, "a manifest for another tree was accepted")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a request that says stream:false in its body gets an answer text() can read", async () => {
  // chatFetch takes the streaming branch on init.stream alone, which the host
  // sets. A caller that speaks the OpenAI way — `{"stream": false}` in the
  // body, no out-of-band flag — had its ordinary JSON answer handed over as a
  // stream, whose text()/json() throw "the answer was streamed"
  // (2026-11-27 review).
  const { sendVia, wantsStream } = await import("../lib/native.mjs")
  const { createServer } = await import("node:net")
  const body = JSON.stringify({ choices: [{ message: { content: "hi" } }] })
  const server = createServer((socket) => {
    socket.once("data", () => {
      socket.write(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
      socket.end()
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const port = server.address().port
  try {
    // what chatFetch decides (it used to pass stream: true for everything but
    // an explicit false) and what sendVia then does with it
    const said = JSON.stringify({ model: "m", stream: false, messages: [] })
    assert.equal(wantsStream(undefined, said), false, "a stream:false body was taken as a stream")
    assert.equal(wantsStream(undefined, JSON.stringify({ stream: true })), true, "a stream:true body was not a stream")
    assert.equal(wantsStream(true, said), true, "an explicit stream:true was overruled by the body")
    assert.equal(wantsStream(false, JSON.stringify({ stream: true })), false, "an explicit stream:false was overruled by the body")
    const send = () =>
      sendVia({ transport: "tcp", address: `127.0.0.1:${port}`, token: "t" }, new URL("https://api.kuaipaper.com/v1/chat/completions"), {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "k" },
        body: said,
      })
    const res = await send()
    assert.equal(await res.text(), body, "the buffered answer was not readable as text")
    assert.deepEqual(await (await send()).json(), JSON.parse(body), "the buffered answer was not readable as json")
  } finally {
    server.close()
  }
})

test("a build record says which platform and toolchain it was made for", async () => {
  // `go version -m` states GOOS, GOARCH, the toolchain and DefaultGODEBUG.
  // A file copied from the linux build is this repo's proxy and still not the
  // darwin artifact, and the review of 2026-11-27 found --buildinfo accepting
  // one copy under five names.
  const { artifactProblems, buildInfoOf } = await import("../scripts/build-native.mjs")
  const t = { os: "darwin", goos: "darwin", arch: "arm64", go: "1.24.3", directive: "1.24.0", godebug: "" }
  const record = (fields) =>
    buildInfoOf("/x", () => ({
      status: 0,
      stdout: `x: ${fields.go ?? "go1.24.3"}\n\tpath\tgithub.com/MisonL/magpie-plugin-codar/native/cmd/codar-proxy\n${Object.entries(fields)
        .filter(([k]) => k !== "go")
        .map(([k, v]) => `\tbuild\t${k}=${v}`)
        .join("\n")}\n`,
    }))
  const good = record({ GOOS: "darwin", GOARCH: "arm64" })
  assert.deepEqual(artifactProblems(good, t), [], "a correct record was refused")
  assert.match(artifactProblems(record({ GOOS: "linux", GOARCH: "arm64" }), t).join(" "), /built for linux, not darwin/)
  assert.match(artifactProblems(record({ GOOS: "darwin", GOARCH: "amd64" }), t).join(" "), /built for amd64, not arm64/)
  assert.match(artifactProblems(record({ GOOS: "darwin", GOARCH: "arm64", go: "go1.27.1" }), t).join(" "), /built by go1.27.1, not go1.24.3/)
  assert.match(artifactProblems(record({ GOOS: "darwin", GOARCH: "arm64", DefaultGODEBUG: "tlssecpmlkem=0" }), t).join(" "), /DefaultGODEBUG/)
  // a cgo build links the machine's libc and is not the static proxy the
  // packages ship; an ambient CGO_ENABLED=1 build passed every gate before
  // (2026-12-05 review)
  assert.match(artifactProblems(record({ GOOS: "darwin", GOARCH: "arm64", CGO_ENABLED: "1" }), t).join(" "), /CGO_ENABLED=1/)
  assert.deepEqual(artifactProblems(record({ GOOS: "darwin", GOARCH: "arm64", CGO_ENABLED: "0" }), t), [], "the static build was refused")
})

test("the temp root is per user on Windows, and the loopback spellings are this start's", { skip: process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1" }, async () => {
  // A service whose TEMP is unset falls back to %windir%\temp, which every
  // user can read — and the ready names the socket and (in tcp mode) the token
  // that proves a request came from this plugin. %LOCALAPPDATA% is per user by
  // construction. Outside that case the runtime's own temp is the answer.
  const { tempRoot } = await import("../lib/native.mjs")
  const la = mkdtempSync(join(tmpdir(), "codar-localappdata-"))
  try {
    assert.equal(tempRoot({}, "darwin", "/tmp/x"), "/tmp/x", "POSIX keeps the temp it was given")
    assert.equal(tempRoot({ LOCALAPPDATA: la }, "win32", "C:\\Users\\me\\Temp"), "C:\\Users\\me\\Temp", "a per-user temp is used as it is")
    const shared = tempRoot({ LOCALAPPDATA: la, SystemRoot: "C:\\Windows" }, "win32", "C:\\Windows\\temp")
    assert.equal(shared, join(la, "codar-plugin"), "a shared temp was used for the private directory")
    assert.equal(tempRoot({ SystemRoot: "C:\\Windows" }, "win32", "C:\\Windows\\temp"), "C:\\Windows\\temp", "with no LOCALAPPDATA the shared temp stays the answer")
    // A service can lack %LOCALAPPDATA% and still have the profile: the same
    // per-user tree is derived from it before the shared temp is used.
    const home = mkdtempSync(join(la, "home-"))
    mkdirSync(join(home, "AppData", "Local"), { recursive: true })
    const fromProfile = tempRoot({ USERPROFILE: home, SystemRoot: "C:\\Windows" }, "win32", "C:\\Windows\\temp")
    assert.equal(fromProfile, join(home, "AppData", "Local", "codar-plugin"), "the profile's own local directory was not used")
    // A link at the per-user path is not a per-user directory: the chmod would land
    // on the target, and the nonce would sit where the link points. Declining returns
    // the shared temp, which is the answer `tempIsShared` refuses the start over.
    const la2 = mkdtempSync(join(tmpdir(), "codar-linkla-"))
    try {
      const target = join(la2, "someone-elses-tree")
      mkdirSync(target)
      chmodSync(target, 0o777)
      symlinkSync(target, join(la2, "codar-plugin"))
      const linked = tempRoot({ LOCALAPPDATA: la2, SystemRoot: "C:\\Windows" }, "win32", "C:\\Windows\\temp")
      assert.equal(linked, "C:\\Windows\\temp", "a planted link was accepted as the private directory")
      assert.equal(lstatSync(join(target)).isSymbolicLink(), false, "and the chmod landed on the link's target")
      // Asked of the platform that can answer it, which is the rule this repository learned
      // from CI twice over and broke on its own first try: the version of this line asserted
      // 0o777 everywhere, so `windows` and `bun (windows-latest)` went red on it (438 is
      // libuv's 0o666 for any writable file), and the red named the wrong bug. What is
      // asserted on Windows is that the refusal did not *move* the target's mode at all.
      if (process.platform === "win32") {
        assert.equal(statSync(target).mode & 0o777, 0o666, "Windows was asked what its files' mode is")
      } else {
        assert.equal(statSync(target).mode & 0o777, 0o777, "the target kept the mode it had")
      }
      mkdirSync(join(la2, "fresh"))
      const made = tempRoot({ LOCALAPPDATA: join(la2, "fresh"), SystemRoot: "C:\\Windows" }, "win32", "C:\\Windows\\temp")
      assert.equal(made, join(la2, "fresh", "codar-plugin"), "an ordinary per-user path still wins")
      if (process.platform !== "win32") {
        assert.equal(statSync(made).mode & 0o777, 0o700, "and its mode is stated, not inherited from the umask")
      }
    } finally {
      rmSync(la2, { recursive: true, force: true })
    }
    assert.equal(tempRoot({ LOCALAPPDATA: join(la, "missing"), SystemRoot: "C:\\Windows" }, "win32", "C:\\Windows\\temp"), "C:\\Windows\\temp", "a LOCALAPPDATA that is not there falls back")
  } finally {
    rmSync(la, { recursive: true, force: true })
  }

  // The ready names a loopback port on Windows; both spellings loopback has are
  // this start's, and a port outside the range is not a listener at all.
  const { readyAddressOk } = await import("../lib/native.mjs")
  for (const [said, want] of [
    ["127.0.0.1:51234", true],
    ["[::1]:51234", true],
    ["localhost:51234", true],
    ["127.0.0.1:0", false],
    ["127.0.0.1:99999", false],
    ["0.0.0.0:8080", false],
    ["127.0.0.1", false],
  ]) {
    assert.equal(readyAddressOk({ transport: "tcp", address: said }, "\\.\\pipe\\x", "win32"), want, `${said} was read as ${!want}`)
  }
  assert.equal(readyAddressOk({ transport: "unix", address: "/tmp/a" }, "/tmp/a", "darwin"), true, "POSIX still compares the exact path")
  assert.equal(readyAddressOk({ transport: "unix", address: "/tmp/b" }, "/tmp/a", "darwin"), false, "and another path is not this start's")
})

test("a ready that is a link, a directory or oversized is no ready at all", { skip: process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1" }, async () => {
  // The ready decides where the account's Authorization is dialled, so its
  // shape is checked on the descriptor and not by path: a link is another
  // file (a same-user process could point it anywhere), a directory is not a
  // document, and a ready is a few hundred bytes — a "ready" of megabytes is
  // something else being read into the host process.
  const { readyFrom } = await import("../lib/native.mjs")
  const root = mkdtempSync(join(tmpdir(), "codar-ready-shape-"))
  try {
    const real = join(root, "real.json")
    const dir = join(root, "codar-plugin-shape1")
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(real, JSON.stringify({ transport: "unix", address: join(dir, "proxy.sock"), pid: "1" }))
    symlinkSync(real, join(dir, "ready.json"))
    assert.equal(readyFrom(dir), null, "a symlinked ready was read")

    const dir2 = join(root, "codar-plugin-shape2")
    mkdirSync(join(dir2, "ready.json"), { recursive: true, mode: 0o700 })
    assert.equal(readyFrom(dir2), null, "a ready that is a directory was read")

    const dir3 = join(root, "codar-plugin-shape3")
    mkdirSync(dir3, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir3, "ready.json"), "x".repeat(4096 + 1))
    assert.equal(readyFrom(dir3), null, "an oversized ready was read")

    const dir4 = join(root, "codar-plugin-shape4")
    mkdirSync(dir4, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir4, "ready.json"), JSON.stringify({ transport: "unix", address: join(dir4, "proxy.sock"), pid: "1" }))
    const ok = readyFrom(dir4)
    assert.equal(ok?.pid, "1", "a well-formed ready was refused")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a socket path past the unix limit says so instead of waiting it out", { skip: process.platform === "win32" || !existsSync(shippedProxy), timeout: 60_000 }, async () => {
  // 104 bytes on macOS, 108 on Linux: the proxy exits before listening, and the
  // plugin used to wait the whole ready deadline and fall back with no reason.
  // A machine with a long TMPDIR would lose the transport and have nothing to
  // report (2026-11-29 review).
  const nat = await import("../lib/native.mjs")
  // The skip above is the tree's answer. This used to `return` here instead,
  // which passed with nothing asserted on every machine without builds — the
  // shape this repository keeps finding (2026-12-15 review).
  const deep = mkdtempSync(join(tmpdir(), "codar-plugin-"))
  try {
    const longRoot = join(deep, "x".repeat(80))
    mkdirSync(longRoot, { recursive: true })
    const saved = process.env.TMPDIR
    process.env.TMPDIR = longRoot
    try {
      const before = Date.now()
      // The refusal's reason, not only its occurrence: the test is named for
      // the sentence, and asserting `proxy() === null` left the words free to
      // be replaced by any other failure (2026-12-15 review).
      const said = await nat.proxyFetch("https://api.claw.speedai.com/v1/codar/models").then(
        () => "(started)",
        (e) => String(e?.message ?? e),
      )
      const took = Date.now() - before
      assert.match(said, /socket path is too long for a unix socket: \d+ bytes/, `the refusal named: ${said}`)
      // what is being ruled out is waiting the 5 s deadline out, not a slow
      // runner: a 30 s ceiling still tells those apart (2026-12-05)
      assert.ok(took < 30_000, `it answered in ${took} ms rather than waiting the deadline out`)
    } finally {
      if (saved === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = saved
    }
  } finally {
    rmSync(deep, { recursive: true, force: true })
  }
})

test("a ready naming another pid is not this start's proxy", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1", timeout: 60_000 }, async () => {
  // The pid is what ties the ready to THIS spawn. A process that watches the
  // private directory appear can write a perfectly shaped ready before the
  // proxy does; without the pid comparison the plugin would dial whatever
  // socket it names and hand it the account's Authorization.
  const wrongPid = `#!/usr/bin/env node
import { createServer } from "node:net"
import { rmSync, writeFileSync } from "node:fs"
const argv = process.argv.slice(2)
const arg = (n) => argv[argv.indexOf(n) + 1]
const address = arg("-address")
const ready = arg("-ready")
rmSync(address, { force: true })
const server = createServer((socket) => { socket.on("error", () => {}) })
server.listen(address, () => writeFileSync(ready, JSON.stringify({ transport: "unix", address, pid: "1", ...(process.env.CODAR_PROXY_NONCE ? { nonce: process.env.CODAR_PROXY_NONCE } : {}) })))
`
  await withProxyEnv(wrongPid, async () => {
    const got = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((e) => e)
    assert.equal(got?.name, "NativeUnavailable", `a ready from another pid started the transport: ${got}`)
    assert.match(got.message, /did not start/, `the refusal said: ${got.message}`)
  })
})

test("a start that failed says so, rather than blaming a missing platform package", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1", timeout: 60_000 }, async () => {
  // A build that exists but exits before its ready file is not "no platform
  // package for this machine": the fix is different (a broken install, a
  // binary the OS refuses, a transient spawn failure), and the message is
  // what a bug report quotes.
  await withProxyEnv("#!/usr/bin/env node\nprocess.exit(1)\n", async () => {
    const first = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((e) => e)
    assert.equal(first?.name, "NativeUnavailable")
    assert.match(first.message, /did not start/, `a failed start said: ${first.message}`)
    assert.doesNotMatch(first.message, /no platform package/, `a failed start blamed the install: ${first.message}`)
    // and during the retry pause the reason is the same one
    const second = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((e) => e)
    assert.match(second.message, /did not start/, `the pause said: ${second.message}`)
  })
  // a machine with no package at all still says exactly that: it is the one
  // case where installing is the fix
  const saved = process.env.CODAR_PROXY_BIN
  process.env.CODAR_PROXY_BIN = join(tmpdir(), "codar-native-test-no-such-binary")
  try {
    const e = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((x) => x)
    assert.equal(String(e?.message).replace("codar native transport unavailable: ", ""), "no platform package for this machine", `an absent build said: ${e?.message}`)
  } finally {
    if (saved === undefined) delete process.env.CODAR_PROXY_BIN
    else process.env.CODAR_PROXY_BIN = saved
    // this phase's failure left the retry pause on: closeProxy clears it, so
    // the next test starts from a transport that has not just failed
    await closeProxy()
  }
})

test("a relative CODAR_PROXY_BIN is resolved against this process's cwd", { timeout: 30_000 }, () => {
  // spawn runs with cwd set to the binary's own directory, and a relative
  // override passed through that cwd was looked up twice ("sub/sub/proxy")
  // and exited before it started (2026-12-20 review).
  const saved = process.env.CODAR_PROXY_BIN
  process.env.CODAR_PROXY_BIN = "fixture/proxy.mjs"
  try {
    assert.equal(binaryPath(), resolve("fixture/proxy.mjs"))
  } finally {
    if (saved === undefined) delete process.env.CODAR_PROXY_BIN
    else process.env.CODAR_PROXY_BIN = saved
  }
})

test("a refused streamed answer read as text ends at the caller's own bound", { ...NO_UNIX, timeout: 60_000 }, async () => {
  // A chat request streams, and a refusal's body is read with text(). The
  // socket's deadline after a head is the stream's idle bound (five minutes),
  // so a refusal that named a body and never sent it kept text() — and the
  // card that quotes the vendor's sentence — pending long past the caller's
  // own timeout.
  const s = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write("HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: 10\r\n\r\n")
  })
  try {
    const ans = await request(s.path, { stream: true, timeoutMs: 300 })
    assert.equal(ans.status, 403)
    const out = await Promise.race([ans.text().catch((e) => e), later(2000).then(() => "still pending")])
    assert.equal(out?.code, "no_answer", `text() outlived the caller's bound: ${out}`)
    for (let i = 0; i < 200 && s.open > 0; i++) await later(10)
    assert.equal(s.open, 0, "the abandoned refusal kept its socket")
  } finally {
    await s.close()
  }
})

test("a refused streamed answer read as text is capped by the caller's own ceiling", { ...NO_UNIX, timeout: 60_000 }, async () => {
  // The refusal body is a short document, and text() must not read past
  // the ceiling the caller gave — nor report the overrun in a shape of
  // its own (2026-12-21 review). A 5000-byte body against a 1000-byte
  // ceiling has to fail with answer_too_large naming that ceiling.
  const body = "x".repeat(5000)
  const s = await listen((r, socket) => {
    socket.on("error", () => {})
    socket.write(`HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`)
  })
  try {
    const ans = await request(s.path, { stream: true, maxBytes: 1000 })
    assert.equal(ans.status, 403)
    const err = await ans.text().catch((e) => e)
    assert.equal(err?.code, "answer_too_large", `the cap error had no code: ${err}`)
    assert.match(String(err?.message ?? ""), /1000/, `the cap error did not name the ceiling: ${err?.message}`)
    for (let i = 0; i < 200 && s.open > 0; i++) await later(10)
    assert.equal(s.open, 0, "the over-cap refusal kept its socket")
  } finally {
    await s.close()
  }
})

test("the proxy's files live in a directory of this process's own", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1", timeout: 60_000 }, async () => {
  // The ready file tells this plugin where to send the account's credential.
  // In the shared temp directory its name was a pid (public) plus eight
  // characters of Math.random (not a CSPRNG), so another user on the machine
  // could plant a file this plugin would read as the listener's address. The
  // proxy's file and socket now sit in a mkdtemp directory, which is 0700:
  // nobody else can create either one.
  const dir = mkdtempSync(join(tmpdir(), "codar-native-private-"))
  const bin = join(dir, "fake-proxy.mjs")
  const log = join(dir, "starts.log")
  writeFileSync(bin, fakeProxy)
  chmodSync(bin, 0o755)
  const savedBin = process.env.CODAR_PROXY_BIN
  const savedLog = process.env.FAKE_PROXY_LOG
  process.env.CODAR_PROXY_BIN = bin
  process.env.FAKE_PROXY_LOG = log
  try {
    const ans = await proxyFetch("https://api.claw.speedai.com/v1/codar/models")
    assert.equal(ans.status, 200)
    const ready = readFileSync(log, "utf8").trim().split("\n")[0].split(" ")[1]
    const home = dirname(ready)
    assert.notEqual(home, tmpdir(), "the ready file is in the shared temp directory")
    assert.ok(home.startsWith(tmpdir()), "the directory is under the system temp root")
    const mode = statSync(home).mode & 0o777
    assert.equal(mode.toString(8), "700", `the proxy's directory is ${mode.toString(8)}, not private`)
    // and the socket the ready file names is inside it too
    const { address } = JSON.parse(readFileSync(ready, "utf8"))
    assert.equal(dirname(address), home, "the socket is outside the private directory")
  } finally {
    if (savedBin === undefined) delete process.env.CODAR_PROXY_BIN
    else process.env.CODAR_PROXY_BIN = savedBin
    if (savedLog === undefined) delete process.env.FAKE_PROXY_LOG
    else process.env.FAKE_PROXY_LOG = savedLog
    await closeProxy()
    rmSync(dir, { recursive: true, force: true })
  }
})

// The directory cleanup is the real binary's (native/cmd/codar-proxy/main.go):
// a stand-in executable cannot say whether the proxy has one. So this runs the
// build in this checkout, and leaves for a machine that has none.
const localBuild = binaryPath()
// binaryPath answers the checkout's path whether or not the file is there, so
// the packed tree (which ships no builds) has to be told apart by a file that
// exists: there this check is a skip, as the other build-dependent ones are.
test(
  "a proxy whose host was killed leaves no directory behind",
  { skip: process.platform === "win32" || !existsSync(localBuild) || !localBuild.startsWith(join(here, "..", "native", "bin")) || process.env.CODAR_PROXY_BIN ? "needs this checkout's own build" : false, timeout: 30_000 },
  async () => {
    // The proxy's socket, ready file and the 0700 directory holding them are
    // made for it by the host, which removes the directory when the proxy
    // exits. A host killed outright (a crash, the OOM killer, a SIGKILL)
    // never runs that handler. The proxy does exit by itself — the host's
    // death closes the pipe it reads — and it removes its own two files;
    // the directory, empty by then, used to stay for as long as the machine
    // ran, one per such death.
    // the name the plugin itself gives this directory: the proxy removes only a
    // directory it can tell was made for it (see the comment in main.go)
    const dir = mkdtempSync(join(tmpdir(), "cpk-"))
    // the same shape and name the plugin gives the proxy: a directory of its
    // own, made with mkdtemp under the name `codar-plugin-*`, directly under
    // the temp root — nesting it inside another temp dir made the socket path
    // exceed the 104-byte unix limit and the proxy exited before listening.
    // The name is what the proxy checks before removing it: a directory someone
    // else named is theirs, and removing "whatever holds the ready file" once
    // deleted a caller's own directory (2026-11-29 review).
    const home = mkdtempSync(join(tmpdir(), "codar-plugin-"))
    const hostScript = join(dir, "host.mjs")
    writeFileSync(
      hostScript,
      `import { spawn } from "node:child_process"
const child = spawn(process.env.PROXY_BIN, ["-listen", "unix", "-address", process.env.HOME_DIR + "/proxy.sock", "-ready", process.env.HOME_DIR + "/ready.json"], { stdio: ["pipe", "ignore", "ignore"] })
child.on("exit", () => process.exit(0))
child.unref()
setTimeout(() => {}, 60000)
`,
    )
    const host = spawn(process.execPath, [hostScript], {
      stdio: "ignore",
      env: { ...process.env, PROXY_BIN: localBuild, HOME_DIR: home },
    })
    // Twelve seconds per wait, not five: a full suite runs several proxies at
    // once, and a busy machine made the spawn alone outlast the old bound —
    // the test failed only in the whole-suite run (2026-11-28).
    const until = async (fn, tries = 600) => {
      for (let i = 0; i < tries && !fn(); i++) await new Promise((r) => setTimeout(r, 20))
      return fn()
    }
    try {
      assert.ok(await until(() => existsSync(join(home, "ready.json"))), "the proxy did not start")
      host.kill("SIGKILL")
      assert.equal(await until(() => !existsSync(home)), true, "the host's death left the proxy's directory behind")
    } finally {
      try {
        host.kill("SIGKILL")
      } catch {}
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

test("every platform's build carries its own sidecar's GODEBUG defaults", () => {
  // read off the sidecars with `go version -m`, and re-read on 2026-12-02 from
  // the then-current stable desktop (0.3.21) and on 2026-12-24 from 0.3.27:
  // macOS and Linux carry none (the 0.3.27 universal package still ships an
  // amd64 sidecar built by go1.24.3, and its arm64 slice carries none either),
  // Windows carries the go 1.24 set (its sidecar is a 1.24 module built by Go
  // 1.26.7) — identical in all three reads. tlssecpmlkem decides whether the
  // ClientHello offers
  // X25519MLKEM768, so getting this wrong changes the fingerprint.
  const win = buildTargets.filter((t) => t.os === "win32")
  assert.equal(win.length, 1)
  assert.equal(win[0].directive, "1.24.0", "a 1.26 directive would bake in no defaults at all")
  assert.match(win[0].godebug, /(^|,)tlssecpmlkem=0(,|$)/, "the Windows sidecar does not offer X25519MLKEM768")
  assert.match(win[0].godebug, /(^|,)tlssha1=1(,|$)/)
  for (const t of buildTargets.filter((t) => t.os !== "win32")) assert.equal(t.godebug, "", `${t.os}/${t.arch} carries no DefaultGODEBUG`)
  for (const t of buildTargets) assert.equal(t.directive, "1.24.0", `${t.os}/${t.arch} changed module directive`)
})

test("an official URL is the desktop's own definition", () => {
  // electron/cloud-network.cjs officialURL: https, no userinfo, no port, and
  // one of the four hosts. Anything else is the desktop's plain-fetch path.
  const yes = (s) => officialURL(new URL(s))
  assert.equal(yes("https://api.claw.speedai.com/v1/codar/models"), true)
  // officialURL compares the hostname as written, so a trailing dot is not
  // official for the desktop either; the proxy strips it only when reading a
  // Host header it is already forwarding
  assert.equal(yes("https://api.claw.speedai.com./v1/codar/models"), false, "a trailing dot is not official")
  assert.equal(yes("https://api.claw.speedai.com:8443/v1/codar/models"), false, "a port is not official")
  assert.equal(yes("https://user:pw@api.claw.speedai.com/v1/codar/models"), false, "userinfo is not official")
  assert.equal(yes("http://api.claw.speedai.com/v1/codar/models"), false, "plain http is not official")
  assert.equal(yes("https://evil.example/v1/codar/models"), false)
  assert.equal(yes("https://api.claw.speedai.com.evil.example/v1/codar/models"), false)
})

test("only the vendor's official hosts and only the proxy's binary are used", { timeout: 60_000 }, async () => {
  for (const h of ["codar-web.speedai.com", "api.claw.speedai.com", "api.kuaipaper.com", "test.api.kuaipaper.com"]) assert.ok(hosts.has(h), h)
  assert.equal(hosts.has("evil.example"), false)
  // the build script and the lookup agree on every name: a build the script
  // writes for a platform is the file the lookup opens on it (they disagreed
  // on Windows once, and a Windows build went unfound). The directory is the
  // install's to choose — a checkout opens `native/bin`, an npm install opens
  // the platform package it landed (issue #8: asserting the checkout path
  // failed in a normal npm layout on Windows) — so the name is the contract
  // here, and the scratch-package test below proves the package layout. On a
  // host running the other arch's runtime (Rosetta) the lookup resolves
  // through the fallback, which is the other arch's build of the platform.
  for (const [platform, arch] of [["darwin", "arm64"], ["darwin", "x64"], ["linux", "arm64"], ["linux", "x64"], ["win32", "x64"]]) {
    const file = join(here, "..", "native", "bin", binaryFile(platform, arch))
    const other = arch === "arm64" ? "x64" : "arm64"
    const resolved = binaryPath(platform, arch)
    assert.ok(
      [binaryFile(platform, arch), binaryFile(platform, other)].includes(basename(resolved)),
      `${platform}/${arch}: the lookup opens a build of that platform, not ${resolved}`,
    )
    if (dirname(resolved) === join(here, "..", "native", "bin")) assert.equal(resolved, file, `${platform}/${arch}: a checkout's own build is the file opened`)
    // what the build script writes is that same name
    assert.equal(builtName({ os: platform, arch: arch === "x64" ? "amd64" : arch }), binaryFile(platform, arch))
  }
  assert.equal(binaryFile("win32", "x64"), "codar-proxy-win32-amd64.exe")
  assert.equal(binaryFile("darwin", "x64"), "codar-proxy-darwin-amd64")
  assert.equal(binaryFile("linux", "arm64"), "codar-proxy-linux-arm64")

  // no binary for this platform: NativeUnavailable, which is exactly the
  // answer request() falls back on. A binary path that cannot exist, and the
  // explicit opt-out, both answer it.
  const saved = process.env.CODAR_PROXY_BIN
  process.env.CODAR_PROXY_BIN = join(tmpdir(), "codar-native-test-no-such-binary")
  try {
    const e = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((x) => x)
    assert.equal(e?.name, "NativeUnavailable")
  } finally {
    if (saved === undefined) delete process.env.CODAR_PROXY_BIN
    else process.env.CODAR_PROXY_BIN = saved
  }
  await assert.rejects(proxyFetch("https://evil.example/x"), (e) => e?.name === "NativeUnavailable")
  const off = process.env.CODAR_PLUGIN_DISABLE_NATIVE
  process.env.CODAR_PLUGIN_DISABLE_NATIVE = "1"
  try {
    await assert.rejects(proxyFetch("https://api.claw.speedai.com/v1/codar/models"), /disabled/)
  } finally {
    if (off === undefined) delete process.env.CODAR_PLUGIN_DISABLE_NATIVE
    else process.env.CODAR_PLUGIN_DISABLE_NATIVE = off
  }
})

test("importing the build script builds nothing", { timeout: 60_000 }, async () => {
  // The suite imports binaryName from scripts/build-native.mjs. Without a
  // main-module guard, that import ran the whole build: a Go toolchain
  // download and process.exit inside a test process. A child that only
  // imports the script must exit quietly.
  const dir = mkdtempSync(join(tmpdir(), "codar-native-import-"))
  try {
    const probe = join(dir, "probe.mjs")
    const script = pathToFileURL(join(here, "..", "scripts", "build-native.mjs")).href
    writeFileSync(probe, `await import(${JSON.stringify(script)})\n`)
    const { code, stdout, stderr } = await new Promise((resolve) => {
      execFile(process.execPath, [probe], { cwd: dir }, (e, stdout, stderr) => resolve({ code: e?.code ?? 0, stdout, stderr }))
    })
    assert.equal(code, 0, stderr)
    assert.equal(stdout, "", "importing build-native.mjs ran the build")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("each platform's build ships as its own npm package, under npm's own platform names", async () => {
  const { packageCpu, packageName, packageOs } = await import("../native/binary-name.mjs")
  // npm's cpu field is matched against process.arch, and npm refuses anything
  // else outright (npm 12.2.1, measured 2026-11-15: `cpu:["amd64"]` is
  // EBADPLATFORM, "Actual cpu: x64"; `cpu:["x64"]` installs). Bun does not
  // check the field at all, so the Go spelling would install for one package
  // manager and fail for the other.
  assert.equal(packageCpu("amd64"), "x64", "Go's amd64 is npm's x64")
  assert.equal(packageCpu("x64"), "x64")
  assert.equal(packageCpu("arm64"), "arm64")
  assert.equal(packageOs("win32"), "win32", "npm's os field is Node's platform name, as it is here")
  // The package carries the npm spelling; the binary inside it keeps the file
  // name the build script writes and the lookup opens (binaryFile).
  assert.equal(packageName("darwin", "x64"), "magpie-plugin-codar-darwin-x64")
  assert.equal(packageName("win32", "amd64"), "magpie-plugin-codar-win32-x64")
  assert.equal(packageName("linux", "arm64"), "magpie-plugin-codar-linux-arm64")
  assert.equal(packageName("darwin", "arm64"), "magpie-plugin-codar-darwin-arm64")
  // Every target the build script makes has a package, and no two share one.
  const names = buildTargets.map((t) => packageName(t.os, t.arch))
  assert.equal(names.length, 5)
  assert.equal(new Set(names).size, names.length)
})

test("the plugin opens the proxy from the platform package that was installed", { timeout: 60_000 }, async () => {
  // The package manager decides which platform package lands (bun and npm both
  // filter optionalDependencies by os/cpu, measured 2026-11-15), so the lookup
  // must follow what is installed rather than recompute it: a machine running
  // an x64 runtime under Rosetta reports process.arch x64 and needs the x64
  // build. The checkout's native/bin stays the fallback for a working tree.
  //
  // All of it in a scratch package of its own, with node_modules beside it: a
  // suite run inside a packed tarball has its own native/bin, and a fixture
  // planted in the real checkout's node_modules would be a file this test
  // wrote into a directory it does not own.
  const { packageName } = await import("../native/binary-name.mjs")
  // tmpdir is /var on macOS, a symlink to /private/var: compared as written,
  // the resolved path and the picked one differ and nothing matches.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "codar-native-lookup-")))
  mkdirSync(join(dir, "lib"))
  mkdirSync(join(dir, "native", "bin"), { recursive: true })
  // The plugin's own modules, so the lookup runs as the installed package does
  // — one scratch directory's layout, not the checkout's.
  for (const f of readdirSync(join(here, "..", "lib"))) copyFileSync(join(here, "..", "lib", f), join(dir, "lib", f))
  copyFileSync(join(here, "..", "native", "binary-name.mjs"), join(dir, "native", "binary-name.mjs"))
  const name = packageName("darwin", "arm64")
  const pkg = join(dir, "node_modules", name)
  const file = join(pkg, "bin", binaryFile("darwin", "arm64"))
  // Each case is a fresh import, because a resolution cache would answer the
  // last one otherwise.
  const lookup = async (platform, arch) => (await import(`${pathToFileURL(join(dir, "lib", "native.mjs")).href}?${Math.random()}`)).binaryPath(platform, arch)
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name, version: "0.0.0" }))
    writeFileSync(file, Buffer.concat([headerFor("darwin", "arm64"), Buffer.alloc(8192)]))
    assert.equal(await lookup("darwin", "arm64"), file, "the installed package was not opened")
    // The lookup's first answer is this platform's package. Its second is the
    // other architecture of the same platform when that is what landed; the
    // fallback is the checkout's build for the architecture asked for.
    assert.equal(await lookup("darwin", "x64"), file)
    assert.equal(await lookup("linux", "arm64"), join(dir, "native", "bin", binaryFile("linux", "arm64")))
  } finally {
    rmSync(pkg, { recursive: true, force: true })
  }
  assert.equal(await lookup("darwin", "arm64"), join(dir, "native", "bin", binaryFile("darwin", "arm64")), "the checkout did not answer once the package was gone")
  // CODAR_PROXY_BIN still wins over both.
  const saved = process.env.CODAR_PROXY_BIN
  process.env.CODAR_PROXY_BIN = join(tmpdir(), "codar-native-test-override")
  try {
    assert.equal(await lookup("darwin", "arm64"), join(tmpdir(), "codar-native-test-override"))
  } finally {
    if (saved === undefined) delete process.env.CODAR_PROXY_BIN
    else process.env.CODAR_PROXY_BIN = saved
    rmSync(dir, { recursive: true, force: true })
  }
})

// Two spawns of npm per package (view, publish preflight) put this past the
// runners' default five-second bound on a loaded machine.
test("a release ships each build as its own package, and the main package names all five", { timeout: 120000 }, async (t) => {
  const { checkPackages, mainPackageProblems, stagePackages, took } = await import("../scripts/native-packages.mjs")
  const { packageName } = await import("../native/binary-name.mjs")
  const bin = mkdtempSync(join(tmpdir(), "codar-native-pkgs-bin-"))
  const out = mkdtempSync(join(tmpdir(), "codar-native-pkgs-out-"))
  const version = "9.9.9"
  try {
    for (const t of buildTargets) {
      const path = join(bin, binaryFile(t.os, t.arch))
      writeFileSync(path, Buffer.concat([headerFor(t.os, t.arch), Buffer.alloc(8192)]))
      chmodSync(path, 0o755)
    }
    const staged = stagePackages({ bin, out, version })
    assert.equal(staged.length, 5, "not every platform got a package")
    for (const t of buildTargets) {
      const name = packageName(t.os, t.arch)
      const dir = join(out, name)
      const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
      assert.equal(manifest.name, name)
      assert.equal(manifest.version, version, "a package's version is the release's")
      assert.deepEqual(manifest.os, [t.os], "npm matches os against process.platform")
      assert.deepEqual(manifest.cpu, [t.arch === "amd64" ? "x64" : t.arch], "npm matches cpu against process.arch")
      assert.deepEqual(manifest.files, ["bin", "LICENSE"], "the build and the licence travel together")
      assert.equal(manifest.license, "MIT")
      const file = join(dir, "bin", binaryFile(t.os, t.arch))
      assert.deepEqual(readFileSync(file), readFileSync(join(bin, binaryFile(t.os, t.arch))), "the build was not copied")
      // An npm tarball keeps the mode it was packed with; a build that arrives
      // without it cannot be spawned, which is how the released tarball once
      // failed its own gate.
      // Windows has no execute bit and does not read one; the mode handed to
      // chmodSync is what npm keeps in the tarball.
      if (process.platform !== "win32") assert.ok((statSync(file).mode & 0o111) !== 0, `${name}'s build is not executable`)
    }
    assert.deepEqual(checkPackages({ dir: out, version }).filter((r) => r.state !== "present"), [])

    // A version that drifted from the main package's is a package nobody's
    // optionalDependencies name, and npm would refuse it as unsupported.
    const drifted = checkPackages({ dir: out, version: "9.9.10" })
    assert.equal(drifted.filter((r) => r.state !== "present").length, 5, "a drifted version passed")
    // A build missing from the staging area must not become an empty package.
    rmSync(join(out, packageName("linux", "arm64"), "bin", binaryFile("linux", "arm64")))
    const broken = checkPackages({ dir: out, version }).filter((r) => r.state !== "present")
    assert.equal(broken.length, 1)
    assert.match(broken[0].reason, /missing/)
    let refused
    try {
      stagePackages({ bin: join(bin, "nowhere"), out, version })
    } catch (e) {
      refused = e
    }
    assert.match(refused?.message ?? "", /no build/, "staging a platform with no build did not refuse")

    // A staging area that outlived its release must not ship its stale files
    // beside this build: npm packs the directory as it is, not what the copy
    // wrote. Re-staging replaces each package directory whole.
    const stale = join(out, packageName("darwin", "arm64"), "bin", "STALE-SHOULD-SHIP")
    writeFileSync(stale, "left over from an earlier release")
    stagePackages({ bin, out, version })
    assert.ok(!existsSync(stale), "a stale file in the staging area was packed with the build")
    assert.deepEqual(checkPackages({ dir: out, version }).filter((r) => r.state !== "present"), [], "re-staging left the packages broken")

    // What the main package must say for the platform packages to be reached.
    const good = {
      name: "magpie-plugin-codar",
      version,
      optionalDependencies: Object.fromEntries(buildTargets.map((t) => [packageName(t.os, t.arch), version])),
      files: ["index.mjs", "native/binary-name.mjs"],
    }
    assert.deepEqual(mainPackageProblems(good), [])
    const { [packageName("win32", "amd64")]: dropped, ...fewer } = good.optionalDependencies
    assert.match(mainPackageProblems({ ...good, optionalDependencies: fewer }).join(" "), /win32-x64/, "a platform package left out was not reported")
    assert.match(
      mainPackageProblems({ ...good, optionalDependencies: { ...good.optionalDependencies, [packageName("linux", "x64")]: "^9.9.9" } }).join(" "),
      /linux-x64/,
      "a range instead of the exact version was not reported",
    )
    assert.match(mainPackageProblems({ ...good, files: [...good.files, "native/bin"] }).join(" "), /native\/bin/, "the five builds would ship twice")

  // A version already on the registry cannot be replaced, and publishing the
  // rest of a version half way leaves one nobody can finish. The preflight is
  // read against the real registry: 0.3.0 is published, a version nobody has
  // taken is not, and a package that does not exist is not taken either.
  //
  // This is the one test that leaves the machine, so a registry that cannot be
  // reached says nothing about the preflight: a dropped TLS connection is not
  // a wrong answer. A network failure skips these three reads with a note; an
  // assertion failure is still a failure.
  if (process.env.CODAR_OFFLINE !== "1") {
    // A registry that answers with a refusal is not a wrong answer about the
    // version either: 429 is the rate limit a shared CI runner meets, and 5xx
    // is the registry having a bad minute. Both used to read as "the preflight
    // is broken" and turned a job red for a third party — the thing
    // catalog.yml's header was written to avoid (2026-12-15 review).
    const unreachable = REGISTRY_UNREACHABLE
    try {
      assert.deepEqual(took([{ name: "magpie-plugin-codar-darwin-x64" }], "0.3.0"), ["magpie-plugin-codar-darwin-x64"], "a taken version was not seen as taken")
      assert.deepEqual(took([{ name: "magpie-plugin-codar-darwin-x64" }], "9.9.99"), [], "an unpublished version was seen as taken")
      assert.deepEqual(took([{ name: "magpie-plugin-codar-darwin-artifact-not-real" }], "0.3.0"), [], "a package that does not exist was seen as taken")
    } catch (e) {
      if (!unreachable.test(String(e?.message ?? ""))) throw e
      t.diagnostic(`the registry could not be reached (${e.message}); the preflight's own reads are tested above`)
    }
  }
  } finally {
    for (const dir of [bin, out]) rmSync(dir, { recursive: true, force: true })
  }
})

test("the packaging CLI answers a broken start with one line, not a stack", { timeout: 60_000 }, async () => {
  // build-native answers a thrown start with `build-native: <message>` and
  // exit1, and reserves exit2 for an argument it does not know;
  // native-packages did the same for its argument, but a package.json it
  // cannot parse (a half-saved file, a merge left open) escaped as Node's
  // raw stack — the release run's log filled with frames, and the one line
  // that says what broke was lost at the bottom of them.
  const root = mkdtempSync(join(tmpdir(), "codar-pkgcli-"))
  try {
    cpSync(join(here, "..", "scripts"), join(root, "scripts"), { recursive: true })
    cpSync(join(here, "..", "native"), join(root, "native"), { recursive: true })
    writeFileSync(join(root, "package.json"), "{ broken\n")
    const run = spawnSync(process.execPath, [join(root, "scripts", "native-packages.mjs"), "--check"], { encoding: "utf8", timeout: 30000 })
    assert.equal(run.status, 1, "a start that cannot read the manifest fails the check")
    assert.match(run.stderr, /^native-packages: /, "and says so in the script's own one line")
    assert.ok(!/at .*\.mjs:\d+/.test(run.stderr), `no stack frames in the answer: ${run.stderr.slice(0, 160)}`)
    // an argument it does not know stays the exit2 it was
    const arg = spawnSync(process.execPath, [join(root, "scripts", "native-packages.mjs"), "--nope"], { encoding: "utf8", timeout: 30000 })
    assert.equal(arg.status, 2, "an unknown argument is still 'this script cannot run'")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("the proxy-start check starts its fixture and answers", { timeout: 90_000 }, async (t) => {
  // The Windows CI job runs this script because every suite test that starts a
  // proxy is skipped there; on this side it had no test of its own, so a
  // broken script would only show up on a Windows runner (2026-12-20 review).
  const script = join(here, "..", "scripts", "check-proxy-start.mjs")
  if (!existsSync(script)) {
    t.skip("this script is not in the packed package; the release machine is a checkout")
    return
  }
  const run = spawnSync(process.execPath, [script], { encoding: "utf8", timeout: 60_000 })
  assert.equal(run.status, 0, `the proxy-start check answered ${run.status}: ${run.stdout}${run.stderr}`)
  assert.match(run.stdout, /proxy start OK/)
})

test("a corrupt build manifest is refused, not read as an empty one", { timeout: 40_000 }, async () => {
  // The manifest is what says the bytes on disk are this tree's. A file that
  // cannot be parsed became {} and skipped the comparison, so --check --strict
  // exited 0 over builds nothing had vouched for (2026-12-20 review).
  const out = mkdtempSync(join(tmpdir(), "codar-bad-manifest-"))
  try {
    writeFileSync(join(out, "builds.json"), "{ half written\n")
    const run = spawnSync(process.execPath, [join(here, "..", "scripts", "build-native.mjs"), "--check", "--strict"], {
      encoding: "utf8",
      timeout: 30_000,
      env: { ...process.env, CODAR_NATIVE_OUT: out },
    })
    assert.equal(run.status, 2, `a corrupt manifest answered ${run.status}: ${run.stderr}`)
    assert.match(run.stderr, /cannot be read as a build manifest/, "the refusal names the file")
    assert.doesNotMatch(run.stdout, /^present /m, "no build was reported present from an unread manifest")
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test("the install check answers a missing build with one line and exit 2", { timeout: 90_000 }, async (t) => {
  // Its early failures happen before the scratch tree's try, so a thrown
  // refusal escaped as a stack and exit 1 where the gate promises a quiet
  // exit 2 (2026-12-20 review). The check is runnable here because the early
  // path needs no build: CODAR_NATIVE_OUT points at an empty directory.
  const script = join(here, "..", "scripts", "check-packed-install.mjs")
  if (!existsSync(script)) {
    t.skip("this script is not in the packed package; the release machine is a checkout")
    return
  }
  const empty = mkdtempSync(join(tmpdir(), "codar-cpi-empty-"))
  try {
    const run = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, CODAR_NATIVE_OUT: empty },
    })
    assert.equal(run.status, 2, `a missing build answered ${run.status}: ${run.stderr}`)
    assert.match(run.stderr, /^check-packed-install: /, "the gate's own one line is the answer")
    assert.ok(!/\n\s+at .*\.mjs:\d+/.test(run.stderr), `a stack escaped: ${run.stderr.slice(0, 240)}`)
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
})

test("the start's own fresh directory is never the sweep's victim, whatever its mtime", { ...NO_UNIX, timeout: 60_000 }, async () => {
  // The grace is the only other thing standing between a just-made directory
  // and the sweep: a suspended start or a clock jump past it would make the
  // start's own directory look dead. Its name is named to the sweep instead.
  const { sweepStaleDirs } = await import("../lib/native.mjs")
  const root = mkdtempSync(join(tmpdir(), "codar-sweep-own-"))
  const dir = join(root, "codar-plugin-own0001")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // a ready whose pid is gone: were it not named to the sweep, it would go
  const dead = spawn(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { stdio: ["ignore", "pipe", "ignore"] })
  const deadPid = await new Promise((r) => dead.stdout.once("data", (c) => r(Number(String(c)))))
  await new Promise((r) => dead.once("exit", r))
  writeFileSync(join(dir, "ready.json"), JSON.stringify({ transport: "tcp", address: "127.0.0.1:1", pid: String(deadPid) }))
  const past = new Date(Date.now() - 60000)
  utimesSync(dir, past, past)
  try {
    assert.deepEqual(await sweepStaleDirs({ root, minAgeMs: 30000, skip: [dir] }), [], "the named directory was swept")
    assert.ok(existsSync(dir))
    assert.deepEqual(await sweepStaleDirs({ root, minAgeMs: 30000 }), [dir], "unnamed, the same directory is a dead shell")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("the ready a start reads must name this start's own socket", { ...NO_UNIX, timeout: 30_000 }, async () => {
  // startProxy reads the ready the proxy wrote. A same-user process can plant
  // one inside the private directory before the proxy gets there, and sendVia
  // would then write the account's Authorization to whatever socket it named.
  // The read now takes the descriptor's own bytes (no link, a regular file,
  // bounded) and accepts only a listener this start could have made.
  const { readyAddressOk } = await import("../lib/native.mjs")
  const dir = mkdtempSync(join(tmpdir(), "codar-ready-"))
  const wanted = join(dir, "proxy.sock")
  try {
    const unix = (address) => ({ transport: "unix", address })
    assert.equal(readyAddressOk(unix(wanted), wanted), true, "the socket this start asked for was refused")
    assert.equal(readyAddressOk(unix(join(dir, "another.sock")), wanted), false, "a socket this start did not ask for was accepted")
    assert.equal(readyAddressOk(unix(join(tmpdir(), "elsewhere.sock")), wanted), false, "a socket outside the private directory was accepted")
    assert.equal(readyAddressOk(unix(""), wanted), false, "an empty address was accepted")
    assert.equal(readyAddressOk({}, wanted), false, "a ready with no address was accepted")
    assert.equal(readyAddressOk(unix(42), wanted), false, "a non-string address was accepted")
    // the transport is part of the identity: a ready claiming tcp on POSIX
    // reached connect(NaN, path) and threw out of the request instead of
    // falling back (2026-12-05 review)
    assert.equal(readyAddressOk({ transport: "tcp", address: wanted }, wanted), false, "a tcp ready was accepted on a unix platform")
    assert.equal(readyAddressOk({ address: wanted }, wanted), false, "a ready with no transport was accepted")
    // a link is not read, whatever it names: the sweep's own opening rule
    const real = join(dir, "real.json")
    writeFileSync(real, JSON.stringify({ address: join(dir, "proxy.sock") }))
    try {
      symlinkSync(real, join(dir, "ready.json"))
      const { proxyDead } = await import("../lib/native.mjs")
      assert.equal(proxyDead(dir), false, "a ready.json that is a link was read")
    } catch (e) {
      if (e?.code !== "EPERM" && e?.code !== "EACCES") throw e
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("no ready at all is never death: nothing recorded can prove the proxy gone", { ...NO_UNIX, timeout: 30_000 }, async () => {
  // A directory with no ready is a start between mkdtemp and its ready write
  // — possibly a live, paused one — or a kill in that sub-second window. The
  // earlier rule dialled the socket here, and Codex showed a paused proxy
  // whose queue was full answering ECONNREFUSED like a dead one; the sweep
  // keeps such a directory and lets the owner (or one manual clean-up tidy
  // the rare abandoned shell).
  const { proxyDead } = await import("../lib/native.mjs")
  const root = mkdtempSync(join(tmpdir(), "cdr-r-"))
  const dir = join(root, "codar-plugin-r1")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const sock = join(dir, "proxy.sock")
  const child = spawn(process.execPath, ["-e", `
    const net = require("node:net")
    const server = net.createServer(() => {})
    server.listen(process.argv[1], () => console.log("ready"))
  `, sock], { stdio: ["ignore", "pipe", "ignore"] })
  try {
    await new Promise((resolve, reject) => {
      child.stdout.once("data", () => resolve())
      child.once("exit", () => reject(new Error("the listener died before binding")))
    })
    child.kill("SIGKILL")
    await new Promise((r) => child.once("exit", r))
    assert.ok(existsSync(sock), "the killed process's socket path should outlive it")
    assert.equal(proxyDead(dir), false, "a refused socket with no ready was called dead")
    rmSync(sock)
    assert.equal(proxyDead(dir), false, "an empty directory was called dead")
    writeFileSync(sock, "a plain file where a socket was")
    assert.equal(proxyDead(dir), false, "a plain file where a socket was was called dead")
  } finally {
    try { child.kill("SIGKILL") } catch {}
    rmSync(root, { recursive: true, force: true })
  }
})

test("a ready without a pid, or in a shape the sweep does not know, leaves the shell alone", { timeout: 60000 }, async () => {
  // Every ready that cannot prove death is kept: an older build's (no pid),
  // an unreadable line, a FIFO, an oversized file. The sweep never deletes
  // what it could not judge.
  const { proxyDead } = await import("../lib/native.mjs")
  const root = mkdtempSync(join(tmpdir(), "codar-probe-unproven-"))
  const shapes = {
    "an older build's unix ready": { transport: "unix", address: "/tmp/whatever.sock" },
    "an older build's tcp ready": { transport: "tcp", address: "127.0.0.1:1" },
    "a pid past any real range": { transport: "tcp", address: "127.0.0.1:1", pid: "999999999999" },
    "a pid that is not a number": { transport: "tcp", address: "127.0.0.1:1", pid: "me" },
    "unreadable JSON": "{ not json",
  }
  try {
    for (const [label, ready] of Object.entries(shapes)) {
      const dir = join(root, "codar-plugin-s" + String(Object.keys(shapes).indexOf(label)).padStart(3, "0"))
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      if (typeof ready === "string") writeFileSync(join(dir, "ready.json"), ready)
      else writeFileSync(join(dir, "ready.json"), JSON.stringify(ready))
      assert.equal(proxyDead(dir), false, `${label}: a shell the sweep could not judge was declared dead`)
    }
    // a ready bigger than any the proxy writes is not read as one
    const huge = join(root, "codar-plugin-huge001")
    mkdirSync(huge, { recursive: true, mode: 0o700 })
    writeFileSync(join(huge, "ready.json"), JSON.stringify({ transport: "tcp", address: "127.0.0.1:1", pid: "1", pad: "x".repeat(8192) }))
    assert.equal(proxyDead(huge), false, "an oversized ready was judged")
    // a FIFO named ready.json would block a plain read forever
    const fifo = join(root, "codar-plugin-fifo001")
    mkdirSync(fifo, { recursive: true, mode: 0o700 })
    const made = spawnSync("mkfifo", [join(fifo, "ready.json")])
    if (made.status === 0) assert.equal(proxyDead(fifo), false, "a FIFO ready blocked or was judged")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a live pid keeps the shell even when its socket answers nothing", { ...NO_UNIX, timeout: 30_000 }, async () => {
  // Codex's reproduction: a paused proxy whose Unix accept queue is full
  // answers ECONNREFUSED exactly as a dead one does (measured 2026-11-23 on
  // macOS), so a connect probe deleted a live process's directory. The pid in
  // the ready is the answer that cannot be confused — a socket that answers
  // nothing (here: nothing is bound at all, the strongest form) keeps the
  // shell while the process lives, and a later sweep must too.
  const { proxyDead, sweepStaleDirs } = await import("../lib/native.mjs")
  const root = mkdtempSync(join(tmpdir(), "cdr-w-"))
  const dir = join(root, "codar-plugin-w1")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const ready = join(dir, "ready.json")
  // a proxy-shaped child: it records its pid the way the proxy does, then
  // stops (SIGSTOP stands in for the wedged process whose queue is full)
  const child = spawn(process.execPath, ["-e", `
    const fs = require("node:fs")
    fs.writeFileSync(process.argv[1], JSON.stringify({ transport: "unix", address: process.argv[2], pid: String(process.pid) }))
    console.log("ready")
    setInterval(() => {}, 1000)
  `, ready, join(dir, "proxy.sock")], { stdio: ["ignore", "pipe", "ignore"] })
  try {
    await new Promise((resolve, reject) => {
      child.stdout.once("data", () => resolve())
      child.once("exit", (code) => reject(new Error(`the stand-in exited ${code}`)))
    })
    child.kill("SIGSTOP")
    assert.equal(proxyDead(dir), false, "a live pid's shell was declared dead over a silent socket")
    const past = new Date(Date.now() - 60000)
    utimesSync(dir, past, past)
    assert.deepEqual(await sweepStaleDirs({ root, minAgeMs: 30000 }), [], "the sweep took a live wedged proxy's directory")
    assert.ok(existsSync(dir))
  } finally {
    try { child.kill("SIGKILL") } catch {}
    await new Promise((r) => child.once("exit", r))
    rmSync(root, { recursive: true, force: true })
  }
})

test("a pid that is gone is death, whatever its socket says", { timeout: 60_000 }, async () => {
  // The other side: the proxy wrote its pid and exited. Its socket may even
  // still answer for a moment (a leftover path) — nobody is behind it.
  const { proxyDead } = await import("../lib/native.mjs")
  const root = mkdtempSync(join(tmpdir(), "codar-probe-deadpid-"))
  const dir = join(root, "codar-plugin-dead01")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const child = spawn(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { stdio: ["ignore", "pipe", "ignore"] })
  const pid = await new Promise((resolve) => child.stdout.once("data", (c) => resolve(Number(String(c)))))
  await new Promise((r) => child.once("exit", r))
  writeFileSync(join(dir, "ready.json"), JSON.stringify({ transport: "tcp", address: "127.0.0.1:1", pid: String(pid) }))
  try {
    assert.equal(proxyDead(dir), true, "a dead pid's shell was kept")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a ready.json that is a symlink is never read, so it cannot prove death", { timeout: 60_000 }, async () => {
  // Codex, 2026-11-24: the shape check ran on the path and the read on the
  // path again, so a same-user plant could swap in a symlink to a dead-pid
  // JSON between them and have a live proxy's directory swept. POSIX has
  // O_NOFOLLOW for it, and Windows has no such flag in Node, so the check
  // every platform runs is identity: the path's own inode must be the
  // descriptor's. Either way a link at the name is not read and the shell
  // stays. (Windows without Developer Mode cannot make a symlink at all —
  // the case is then moot, and the test says so rather than failing.)
  const { proxyDead } = await import("../lib/native.mjs")
  const root = mkdtempSync(join(tmpdir(), "cdr-ln-"))
  const dir = join(root, "codar-plugin-lnk01")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const elsewhere = join(root, "planted.json")
  const dead = spawn(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { stdio: ["ignore", "pipe", "ignore"] })
  const deadPid = await new Promise((r) => dead.stdout.once("data", (c) => r(Number(String(c)))))
  await new Promise((r) => dead.once("exit", r))
  writeFileSync(elsewhere, JSON.stringify({ transport: "unix", address: join(dir, "proxy.sock"), pid: String(deadPid) }))
  try {
    try {
      symlinkSync(elsewhere, join(dir, "ready.json"))
    } catch (e) {
      assert.match(String(e?.code), /^(EPERM|EACCES)$/, `a symlink failed for an unexpected reason: ${e?.message}`)
      return // no link privilege here: the plant cannot be made either
    }
    assert.equal(proxyDead(dir), false, "a symlinked ready was followed and its dead pid taken as proof")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a ready that marks another PID namespace is kept, not swept", { timeout: 60_000 }, async () => {
  // ESRCH is a question about THIS namespace: process.kill(pid, 0) answers it
  // only inside the caller's own PID namespace, and a shared temp root across
  // containers (one uid, different namespaces — the adversarial review's
  // finding, 2026-11-24) would make a live proxy in another namespace read as
  // gone. The proxy therefore marks its namespace in the ready file, and a
  // mark this sweep cannot match against its own is unproven: kept.
  const { proxyDead } = await import("../lib/native.mjs")
  const root = mkdtempSync(join(tmpdir(), "cdr-ns-"))
  try {
    const dead = spawn(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { stdio: ["ignore", "pipe", "ignore"] })
    const deadPid = await new Promise((r) => dead.stdout.once("data", (c) => r(Number(String(c)))))
    await new Promise((r) => dead.once("exit", r))
    const other = join(root, "codar-plugin-ns1")
    mkdirSync(other, { recursive: true, mode: 0o700 })
    writeFileSync(join(other, "ready.json"), JSON.stringify({ transport: "tcp", address: "127.0.0.1:1", pid: String(deadPid), nsid: "pid:[not-this-one]" }))
    assert.equal(proxyDead(other), false, "a ready from another namespace was swept on this namespace's ESRCH")
    // a ready with no mark at all is a macOS/Windows proxy (no PID namespaces,
    // no /proc to mark from): judged by its pid as usual
    const unmarked = join(root, "codar-plugin-ns2")
    mkdirSync(unmarked, { recursive: true, mode: 0o700 })
    writeFileSync(join(unmarked, "ready.json"), JSON.stringify({ transport: "tcp", address: "127.0.0.1:1", pid: String(deadPid) }))
    assert.equal(proxyDead(unmarked), true, "an unmarked dead pid was kept")
    // a mark in a shape this sweep does not understand is not judged either
    const odd = join(root, "codar-plugin-ns3")
    mkdirSync(odd, { recursive: true, mode: 0o700 })
    writeFileSync(join(odd, "ready.json"), JSON.stringify({ transport: "tcp", address: "127.0.0.1:1", pid: String(deadPid), nsid: 42 }))
    assert.equal(proxyDead(odd), false, "a numeric namespace mark was judged")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a pid that is not a decimal integer is no pid this sweep acts on", async () => {
  // The proxy writes a decimal string. Everything else — a JSON number, a
  // boolean (Number would make true → 1), a float, a negative, pid 1 itself,
  // a hex or space-padded string — is a shape the sweep does not understand,
  // and an ununderstood shape is kept, never judged. The number 4242 is in
  // the list on purpose: it is a well-formed pid, and only the string shape
  // is what the proxy writes.
  const { proxyDead } = await import("../lib/native.mjs")
  const root = mkdtempSync(join(tmpdir(), "cdr-pid-"))
  const shapes = [true, 1.5, -4, 1, 4242, "1", "0x10", " 12", "12abc", 4194305, null, {}]
  try {
    for (const pid of shapes) {
      const dir = join(root, "codar-plugin-p" + String(shapes.indexOf(pid)).padStart(3, "0"))
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(join(dir, "ready.json"), JSON.stringify({ transport: "unix", address: join(dir, "proxy.sock"), pid }))
      assert.equal(proxyDead(dir), false, `pid ${JSON.stringify(pid)} was judged`)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("only ESRCH is death: another answer to a pid question keeps the shell", async () => {
  // Codex's injection: an EIO from process.kill(pid, 0) made a live pid read
  // as dead and its directory swept. The kernel's ESRCH is the only answer
  // that proves the process gone; permission and error answers prove nothing.
  const { proxyDead } = await import("../lib/native.mjs")
  const root = mkdtempSync(join(tmpdir(), "codar-probe-kill-"))
  const dir = join(root, "codar-plugin-kill01")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, "ready.json"), JSON.stringify({ transport: "unix", address: join(dir, "proxy.sock"), pid: String(process.pid) }))
  const realKill = process.kill
  try {
    for (const code of ["EPERM", "EIO", "EINVAL", "EACCES", undefined]) {
      process.kill = () => {
        throw Object.assign(new Error(String(code)), code ? { code } : {})
      }
      assert.equal(proxyDead(dir), false, `${code ?? "an uncoded error"} from the pid question was read as death`)
    }
    process.kill = () => {
      throw Object.assign(new Error("gone"), { code: "ESRCH" })
    }
    assert.equal(proxyDead(dir), true, "ESRCH is the one answer that proves the process gone")
  } finally {
    process.kill = realKill
    rmSync(root, { recursive: true, force: true })
  }
})

test("a sweep drops only dead, aged directories under our prefix", { ...NO_UNIX, timeout: 60_000 }, async () => {
  // The rule sweepStaleDirs follows, pinned against a root of its own so no
  // real proxy can be caught in it: under the prefix, past the grace, and
  // proven dead by its own ready — a recorded pid that is gone. Every other
  // shape survives: a live pid, an older build's ready (no pid — never
  // guessed at), no ready at all, an empty shell, a planted link, a socket
  // path that is a plain file, a fresh start, a name outside the prefix, a
  // directory that cannot be read.
  const { sweepStaleDirs } = await import("../lib/native.mjs")
  const root = mkdtempSync(join(tmpdir(), "codar-sweep-test-"))
  const past = new Date(Date.now() - 60000)
  const mk = (name) => {
    const dir = join(root, name)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    return dir
  }
  // a directory's mtime follows its last content write, so the age is set
  // after the shapes are filled, the way a dead proxy's directory sits
  // untouched from its death onward
  const age = (dir) => utimesSync(dir, past, past)
  try {
    // a pid that has exited, recorded the way the proxy writes it
    const dead = spawn(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { stdio: ["ignore", "pipe", "ignore"] })
    const deadPid = await new Promise((r) => dead.stdout.once("data", (c) => r(Number(String(c)))))
    await new Promise((r) => dead.once("exit", r))
    const readyGone = mk("codar-plugin-gone001")
    writeFileSync(join(readyGone, "ready.json"), JSON.stringify({ transport: "unix", address: join(readyGone, "proxy.sock"), pid: String(deadPid) }))
    age(readyGone)
    // an older build's ready, naming a socket that is gone: no pid, no proof
    const oldReady = mk("codar-plugin-oldr004")
    writeFileSync(join(oldReady, "ready.json"), JSON.stringify({ transport: "unix", address: join(oldReady, "proxy.sock"), token: "aa" }))
    age(oldReady)
    const staleSock = mk("codar-plugin-oldc002")
    writeFileSync(join(staleSock, "proxy.sock"), "a plain file where a socket was")
    age(staleSock)
    const empty = mk("codar-plugin-nada003")
    age(empty)
    const live = mk("codar-plugin-live004")
    // fresh is judged-dead material inside the grace: a ready whose pid is
    // gone, but the directory is younger than the window, must survive
    const fresh = mk("codar-plugin-fresh5")
    writeFileSync(join(fresh, "ready.json"), JSON.stringify({ transport: "unix", address: join(fresh, "proxy.sock"), pid: String(deadPid) }))
    const unrelated = mk("codar-plugins-other6")
    writeFileSync(join(unrelated, "ready.json"), "{}")
    age(unrelated)
    const unreadable = mk("codar-plugin-hush007")
    writeFileSync(join(unreadable, "ready.json"), "{}")
    age(unreadable)

    // one real server answers inside `live`, at the address its ready names
    const sock = join(live, "proxy.sock")
    const server = createServer()
    await new Promise((r, rej) => {
      server.once("error", rej)
      server.listen(sock, r)
    })
    writeFileSync(join(live, "ready.json"), JSON.stringify({ transport: "unix", address: sock, pid: String(process.pid) }))
    age(live)
    chmodSync(unreadable, 0o000)
    // a same-user plant could name the directory's socket a SYMLINK to
    // another process's live socket: with no ready there is no pid and no
    // verdict, so the shell stays and nothing is dialled through the link.
    const linkShell = mk("codar-plugin-link08")
    symlinkSync(sock, join(linkShell, "proxy.sock"))
    age(linkShell)
    try {
      const removed = await sweepStaleDirs({ root, minAgeMs: 30000 })
      assert.deepEqual(removed, [readyGone], "only the ready with a dead pid is death")
      assert.ok(!existsSync(readyGone), "the dead shell is gone for real")
      // everything the sweep cannot prove dead stays, however it looks
      for (const [label, dir] of [
        ["an older build's ready", oldReady],
        ["a plain file wearing the socket's name", staleSock],
        ["an empty directory", empty],
        ["a live pid", live],
        ["a planted link", linkShell],
        ["inside the grace", fresh],
        ["outside the prefix", unrelated],
        ["unreadable", unreadable],
      ]) {
        assert.ok(!removed.includes(dir), `${label} was swept`)
        assert.ok(existsSync(dir), `${label} was removed`)
      }
      assert.ok(existsSync(sock), "the linked socket's target stands")
      assert.equal((await sweepStaleDirs({ root, minAgeMs: 30000 })).length, 0, "a second sweep finds nothing new")
    } finally {
      await new Promise((r) => server.close(r))
      try { unlinkSync(sock) } catch {}
      chmodSync(unreadable, 0o700)
    }
  } finally {
    // macOS releases an unlinked socket's directory slot on its own clock,
    // and a recursive rm racing that answers ENOTEMPTY — which is not in
    // rmSync's own retry list. The sweep retried loop gives it a moment; a
    // root that still resists is the OS temp cleaner's to finish, not a
    // product failure worth failing the test over (every assertion above
    // has already run by this point).
    const { rm } = await import("node:fs/promises")
    for (let i = 0; i < 20; i++) {
      try {
        await rm(root, { recursive: true, force: true })
        break
      } catch {
        await new Promise((r) => setTimeout(r, 50))
      }
    }
  }
})

test("every shipped build is made without a VCS stamp", async () => {
  // Go stamps VCS information into a binary by default, read from the
  // checkout the build runs in — not from the source. The 0.2.0 through
  // 0.2.3 builds carried vcs.revision=c90d4d9 (v0.1.2) and
  // vcs.modified=true because native/bin was last built before the 0.2.0
  // tree, so the stamp named a commit the binary was not built from. A
  // review reads build info; it must not read something false, so the flag
  // is pinned here rather than left out by habit.
  const { buildArgs } = await import("../scripts/build-native.mjs")
  const args = buildArgs("native/bin/x")
  assert.ok(args.includes("-buildvcs=false"), "the build turns VCS stamping off")
  assert.deepEqual(args.slice(0, 2), ["build", "-trimpath"], "and keeps the build path out")
  assert.equal(args.at(-1), "./cmd/codar-proxy")
})

test("a fallback answer that stalls after its head still ends", async () => {
  // The fallback used to release both bounds with the head: its deadline was
  // cleared and the caller's relay detached as soon as the headers arrived,
  // so a body that went silent was read with no deadline at all — the exact
  // unbounded state the bound exists to remove (2026-12-02 review). The
  // deadline is an idle one now, and this is the case it exists for.
  const server = createServer2((req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.write("data: first\n\n")
    // and then nothing, for longer than the deadline below
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  // close() waits for every connection, and the stalled one is the point of
  // this test: without dropping it first a missing bound shows up as a hung
  // file instead of a failed test.
  const done = async () => {
    server.closeAllConnections?.()
    await new Promise((r) => server.close(r))
  }
  try {
    const url = `http://127.0.0.1:${server.address().port}/v1/chat/completions`
    // The deadline also has to release the caller's abort listener. Deleting
    // stop() from the timer left `settled` false and the relay attached to
    // this signal for its whole life, one per timed-out request — a leak a
    // body-only assertion cannot see (2026-12-05 test review, measured: 0
    // listeners on the fixed code, 1 in the mutant).
    const ctl = new AbortController()
    let listeners = 0
    const original = ctl.signal.addEventListener.bind(ctl.signal)
    ctl.signal.addEventListener = (...args) => {
      if (args[0] === "abort") listeners++
      return original(...args)
    }
    const originalOff = ctl.signal.removeEventListener.bind(ctl.signal)
    ctl.signal.removeEventListener = (...args) => {
      if (args[0] === "abort") listeners--
      return originalOff(...args)
    }
    // 2000 ms, not 300: the same deadline covers the head and then the silence,
    // and 300 left under a third of a millisecond for a loaded machine to accept
    // the connection and send the first chunk — the flake was a head deadline
    // firing before the head, not the idle bound this test is about
    // (2026-12-14, 2 of 3 runs red on a quiet machine). This is the non-stream
    // body's bound: a streamed answer moves to STREAM_IDLE_MS after the head
    // (2026-12-21 review), and that switch has its own test below.
    const ans = await chatFetch(url, { method: "POST", body: '{"stream":false}', stream: false, timeoutMs: 2000, signal: ctl.signal })
    const reader = ans.body.getReader()
    await reader.read()
    const rest = (async () => {
      for (;;) {
        const { done } = await reader.read()
        if (done) return "done"
      }
    })().then(() => "done", (e) => `threw:${e?.code ?? e?.name}`)
    const settled = await Promise.race([rest, new Promise((r) => setTimeout(() => r("hung"), 6000))])
    assert.equal(settled, "threw:no_answer", `the stalled body ended as ${settled}, not on its deadline`)
    assert.equal(listeners, 0, "the deadline released the caller's abort listener")
  } finally {
    await done()
  }
})

test("a fallback stream's silence is bounded by the stream bound, not the head bound", // bun's own per-test budget is five seconds, and this test waits six on
  // purpose: without a stated budget the bun run ends it for the machine
  // (2026-12-23 review).
  {
    timeout: 30_000,
  },
  async () => {
  // The fallback used to keep the wait-for-head deadline for the
  // whole body, so a stream that paused 2–5 minutes between chunks
  // was cut where the proxy path answered (2026-12-21 review). This
  // pins the switch: a long silence after the head ends the read on
  // the stream's own bound, not the short one.
  const server = createServer2(async (req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.write("data: first\n\n")
    // six times the head bound: at 1200 ms against 400 this test ended on the
    // head deadline once in a full-suite run on a cold copy, because the head
    // itself had not reached the transport in 400 ms under that load
    // (2026-12-23 review)
    await new Promise((r) => setTimeout(r, 6000))
    res.write("data: second\n\n")
    res.end()
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  try {
    const url = `http://127.0.0.1:${server.address().port}/v1/chat/completions`
    // 1000 ms would end it before the pause if the head bound still
    // covered the body; the stream bound (five minutes) is what this read
    // should use.
    const ans = await chatFetch(url, { method: "POST", body: '{"stream":true}', stream: true, timeoutMs: 1000 })
    let text = ""
    for await (const chunk of ans.body) text += new TextDecoder().decode(chunk)
    assert.match(text, /data: second/, "the stream's silence past the head bound was not cut")
  } finally {
    server.closeAllConnections?.()
    await new Promise((r) => server.close(r))
  }
})

test(
  "a slow fallback stream is not cut for being long",
  // three seconds of streaming, so the budget is stated: bun's five-second
  // default ended it on a loaded machine before the last chunk arrived
  // (2026-12-24 review).
  { timeout: 30_000 },
  async () => {
  // The bound is silence, not duration: an idle deadline re-armed on every
  // chunk lets a stream that keeps sending outlive it, which is the whole
  // difference between this and a plain timeout.
  // 250 ms apart against a 2000 ms deadline: the stream still outlives the
  // deadline (12 x 250 = 3000 ms), while every gap has 8x of margin. The
  // previous numbers (60 ms against 400) failed once in a full-suite run on
  // 2026-12-24, at 650 ms with `no_answer`: a bound fired, and this wrapper's
  // head and idle bounds are the same timer, so the read does not say which of the
  // two was late. That instance was not reproduced afterwards (three reruns of the
  // old numbers on a loaded machine passed, 2026-12-24 re-review), so the margin
  // here is for an observed failure, not for a proven mechanism — and it is the
  // same margin its sibling test moved to for the same kind of observation
  // (2026-12-23 review) after the one before that (2026-12-05).
  let sent = 0
  const server = createServer2(async (req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" })
    for (let i = 0; i < 12; i++) {
      res.write(`data: ${i}\n\n`)
      sent++
      await new Promise((r) => setTimeout(r, 250))
    }
    res.end()
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  try {
    const url = `http://127.0.0.1:${server.address().port}/v1/chat/completions`
    const ans = await chatFetch(url, { method: "POST", body: '{"stream":true}', stream: true, timeoutMs: 2000 })
    let text = ""
    for await (const chunk of ans.body) text += new TextDecoder().decode(chunk)
    assert.equal(sent, 12, "the server finished sending")
    assert.match(text, /data: 11/, "the last chunk arrived: the idle bound cut a stream that was not idle")
  } finally {
    server.closeAllConnections?.()
    await new Promise((r) => server.close(r))
  }
  })


test("the registry's own failures are the only thing that skips the preflight", () => {
  // The list is used inside an `if (CODAR_OFFLINE !== "1")` block, so nothing else in
  // this file can notice it being wrong: a dropped pattern means an online run goes
  // red for a third party's bad minute (which is what the list exists to prevent), and
  // an over-wide one means a real assertion about the registry is skipped as "network"
  // (2026-12-25 review). Both directions are pinned here, offline, without a socket.
  for (const said of [
    "magpie-plugin-codar-darwin-x64: the registry answered Socket is closed",
    "magpie-plugin-codar-darwin-x64: Socket is closed",
    "read ECONNRESET",
    "socket hang up",
    "connect ETIMEDOUT 104.16.0.0:443",
    "getaddrinfo ENOTFOUND registry.npmjs.org",
    "queryA EAI_AGAIN registry.npmjs.org",
    "magpie-plugin-codar-darwin-x64: the registry answered 429 Too Many Requests",
    "magpie-plugin-codar-darwin-x64: ERR_SOCKET_CLOSED",
    "magpie-plugin-codar-darwin-x64: connect ECONNABORTED 127.0.0.1:443",
    "magpie-plugin-codar-darwin-x64: other side closed",
    // a corporate egress answering 403, and a portal answering 200 with a login page:
    // both are the registry not being asked properly, not a wrong answer about a version
    // (2026-12-25 review, reproduced against a local server on the real `took()` path)
    "magpie-plugin-codar-darwin-x64: the registry answered 403 Forbidden",
    "magpie-plugin-codar-darwin-x64: the registry answered Unexpected token '<', \"<html>bloc\" is not valid JSON",
    "magpie-plugin-codar-darwin-x64: the registry answered write EPROTO ... wrong version number",
    "magpie-plugin-codar-darwin-x64: the registry redirected more than 5 times",
    "magpie-plugin-codar-darwin-x64: the registry answered 503 Service Unavailable",
    "magpie-plugin-codar-darwin-x64: the registry did not answer within 10 s",
    "magpie-plugin-codar-darwin-x64: the registry at https://registry.npmjs.org could not be asked",
    "ECONNREFUSED 127.0.0.1:443",
    "unable to verify the first certificate",
  ]) {
    assert.match(said, REGISTRY_UNREACHABLE, `a network shape the skip list does not know: ${said}`)
  }
  for (const said of [
    "a taken version was not seen as taken",
    "the version the registry lists is not the one published",
    "the registry answered 200 with no package at all",
    "expected the preflight to refuse an unknown package",
  ]) {
    assert.doesNotMatch(said, REGISTRY_UNREACHABLE, `an assertion dressed up as the network: ${said}`)
  }
})

test(
  "the fetch road ignores the proxy environment, as the proxy's transport does",
  { timeout: 30_000 },
  async () => {
  // The Go transport clears Proxy for every host in the desktop's official set
  // (main.go's applyProxyPolicy, measured against the 0.3.27 sidecars on 2026-12-25),
  // and this road — the runtime's own fetch, which guarded.mjs wraps with the
  // redirect rule — never consults the proxy environment either. Until that read the
  // two roads disagreed for the three account hosts: with HTTP(S)_PROXY set, the same
  // check-in left through the proxy on one road and direct on the other, and nothing
  // told the person which had carried the credential.
  //
  // The decoy is a listener that answers nothing. If either road ever starts honouring
  // the environment — a proxy agent installed on the runtime, a change to this
  // transport — the read goes to it and dies on its own deadline instead of quietly
  // passing.
  const origin = createServer2((req, res) => {
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ code: 200, message: "ok" }))
  })
  const decoy = createServer2(() => {})
  await new Promise((r) => origin.listen(0, "127.0.0.1", r))
  await new Promise((r) => decoy.listen(0, "127.0.0.1", r))
  const close = async (srv) => {
    srv.closeAllConnections?.()
    await new Promise((r) => srv.close(r))
  }
  const named = ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"]
  const was = named.map((k) => [k, process.env[k]])
  for (const k of named) process.env[k] = `http://127.0.0.1:${decoy.address().port}`
  try {
    const url = `http://127.0.0.1:${origin.address().port}/v1/chat/completions`
    const ans = await chatFetch(url, { method: "POST", body: "{}", timeoutMs: 8000 })
    const text = await ans.text()
    assert.match(text, /"code":200/, "the read reached the origin, not the proxy in the environment")
  } finally {
    for (const [k, v] of was) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await close(origin)
    await close(decoy)
  }
  })

test("a caller's cancel after the head reaches the fallback transport", async () => {
  // The relay used to be detached with the head, so a cancel that arrived
  // afterwards reached nothing: the read stayed pending and the connection
  // was held. It stays attached until the body ends now.
  let closed = false
  const server = createServer2((req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.write("data: first\n\n")
    req.on("close", () => {
      closed = true
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const done = async () => {
    server.closeAllConnections?.()
    await new Promise((r) => server.close(r))
  }
  try {
    const ctl = new AbortController()
    const url = `http://127.0.0.1:${server.address().port}/v1/chat/completions`
    const ans = await chatFetch(url, { method: "POST", body: '{"stream":true}', stream: true, timeoutMs: 30_000, signal: ctl.signal })
    const reader = ans.body.getReader()
    await reader.read()
    ctl.abort(new Error("the caller gave up"))
    const rest = (async () => {
      for (;;) {
        const { done } = await reader.read()
        if (done) return "done"
      }
    })().then(() => "done", (e) => `threw:${e?.name}`)
    const settled = await Promise.race([rest, new Promise((r) => setTimeout(() => r("hung"), 3000))])
    assert.notEqual(settled, "hung", "the read outlived the caller's cancel, so the cancel never reached the transport")
    // the server's close event can land after a fixed pause under load: one
    // full-suite run on 2026-12-24 sampled at 200 ms with the flag still
    // unset, then passed five isolated runs and the next full run. Wait for
    // the event, don't sample once.
    for (let left = 3000; !closed && left > 0; left -= 25) await new Promise((r) => setTimeout(r, 25))
    assert.equal(closed, true, "the transport kept the connection after the cancel")
  } finally {
    await done()
  }
})

test("a fallback answer past its cap is refused, not read to the end", async () => {
  // The cap is the proxy's, one wrapper deep; the fallback's tests exercised
  // the proxy's own copy but not this one, so `if (false && read > limit)`
  // left the whole file green while a 5-byte answer passed a 4-byte cap
  // (found by mutation, 2026-12-02).
  const server = createServer2((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" })
    res.end("12345")
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  try {
    const url = `http://127.0.0.1:${server.address().port}/v1/chat/completions`
    const ans = await chatFetch(url, { method: "POST", body: "{}", maxBytes: 4 })
    await assert.rejects(
      async () => {
        await ans.text()
      },
      (e) => e?.code === "answer_too_large",
      "an answer past the fallback's cap was read to the end",
    )
  } finally {
    server.closeAllConnections?.()
    await new Promise((r) => server.close(r))
  }
})

test("a start that failed says the proxy's own reason", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1", timeout: 60_000 }, async () => {
  // The proxy's stderr used to be discarded, so a listen failure, an
  // unwritable ready and a bad address all collapsed into "the proxy did not
  // start" — the one sentence a bug report quotes, with the reason missing
  // (2026-12-05 review).
  const complaint = "listen unix /tmp/x/proxy.sock: bind: address already in use"
  await withProxyEnv(`#!/usr/bin/env node\nconsole.error(${JSON.stringify(complaint)})\nprocess.exit(1)\n`, async () => {
    const got = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((e) => e)
    assert.equal(got?.name, "NativeUnavailable", `a broken start answered: ${got}`)
    assert.match(got.message, /did not start/, `the refusal said: ${got.message}`)
    assert.match(got.message, /address already in use/, `the proxy's own words were dropped: ${got.message}`)
  })

  // The line is the *child's*, and `CODAR_PROXY_BIN` may name the desktop's own
  // binary, whose stderr nobody here has reviewed: the last line used to be kept
  // verbatim and travelled into a thrown message and into `chatFetch.said`
  // (2027-01-01 review — nothing prints it today, which is the only reason it stayed
  // latent). The reason still has to survive the cut, or this row undoes the one above.
  await withProxyEnv(
    `#!/usr/bin/env node\nconsole.error("bind failed for token eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VyIjoiZml4In0.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")\nprocess.exit(1)\n`,
    async () => {
      const got = await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch((e) => e)
      assert.match(got.message, /bind failed/, "the cut removed the reason with the credential")
      assert.ok(!got.message.includes("eyJhbGciOiJIUzI1NiIs"), `the proxy's stderr carried a credential into the message: ${got.message}`)
    },
  )
})

test("a rewritten answer keeps the transport name of the answer it replaces", { skip: process.platform === "win32", timeout: 60_000 }, async () => {
  // `chatFetch.transportOf` answers per request, and the chat path that a person asks the
  // question about is the one that was REFUSED — which is exactly the answer `gatedChat`
  // rebuilds as a new Response, so the WeakMap key the transport wrote was not the object
  // the host holds (measured 2027-01-01: `transportOf` returned "" through the wrapper while
  // `chatFetch.said` still named the road). `carryTransport` is the move that survives the
  // rewrite. What this row can pin is the helper; the wrapper case needs a live transport
  // inside the stub file, which it cannot have, so the wiring is stated in the comment at
  // `gatedChat` rather than claimed as covered.
  const srv = createServer2((req, res) => {
    res.writeHead(403, { "content-type": "application/json" })
    res.end(JSON.stringify({ message: "nope" }))
  })
  await new Promise((r) => srv.listen(0, "127.0.0.1", r))
  try {
    const original = await chatFetch(`http://127.0.0.1:${srv.address().port}/v1/chat/completions`, { method: "POST", body: "{}" })
    const how = chatFetch.transportOf(original)
    assert.ok(how.startsWith("fetch"), `the fallback branch did not name itself: ${how || "(empty)"}`)
    const rewritten = new Response("{}", { status: 403, headers: { "content-type": "application/json" } })
    assert.equal(chatFetch.transportOf(rewritten), "", "an answer nobody carried already knew its transport")
    assert.equal(chatFetch.carryTransport(rewritten, original), rewritten, "and the carry hands back the new object")
    assert.equal(chatFetch.transportOf(rewritten), how, "the rewritten answer lost the road it was carried on")
  } finally {
    srv.close()
  }
})

test("which transport carried a request is answered per request, not per last writer", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1", timeout: 60_000 }, async () => {
  // chatFetch.said is one slot: with two chats in flight it names whichever
  // finished last, and the request a person asks about is usually the one that
  // failed. transportOf answers per Response (2026-12-05 review).
  const dir = mkdtempSync(join(tmpdir(), "codar-native-said-"))
  const bin = join(dir, "fake-proxy.mjs")
  writeFileSync(bin, fakeProxy)
  chmodSync(bin, 0o755)
  const saved = { bin: process.env.CODAR_PROXY_BIN, log: process.env.FAKE_PROXY_LOG }
  const savedFetch = globalThis.fetch
  process.env.CODAR_PROXY_BIN = bin
  process.env.FAKE_PROXY_LOG = join(dir, "starts.log")
  globalThis.fetch = async () => new Response("from fetch", { status: 200 })
  try {
    const url = "https://api.claw.speedai.com/v1/chat/completions"
    const form = new FormData()
    form.set("prompt", "hello")
    const fellBack = await chatFetch(url, { method: "POST", body: form })
    assert.equal(await fellBack.text(), "from fetch")
    assert.match(chatFetch.transportOf(fellBack), /^fetch/, "the fallback did not name itself")
    // a later proxied request must not rewrite the earlier answer
    const proxied = await chatFetch(url, { method: "POST", body: "{}" })
    assert.equal(chatFetch.transportOf(proxied), "proxy", "the proxy did not name itself")
    assert.match(chatFetch.transportOf(fellBack), /^fetch/, "a later request rewrote an earlier one's answer")
    await proxied.body?.cancel?.()
  } finally {
    if (saved.bin === undefined) delete process.env.CODAR_PROXY_BIN
    else process.env.CODAR_PROXY_BIN = saved.bin
    if (saved.log === undefined) delete process.env.FAKE_PROXY_LOG
    else process.env.FAKE_PROXY_LOG = saved.log
    globalThis.fetch = savedFetch
    await closeProxy()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the stand-in proxies stop when their stdin closes, as the real one does", { skip: process.platform === "win32", timeout: 30_000 }, async () => {
  // main.go drains os.Stdin and the transport spawns the proxy with a pipe for
  // that reason, so a proxy whose host ends goes with it. The stand-ins the
  // tests write did not watch stdin at all: every run left one behind, and on
  // 2026-12-11 twenty-five were still alive here, the oldest four days old,
  // each holding two sockets whose peer was gone. Removing the drain from a
  // stand-in must therefore cost this test a red, or the leak comes back
  // silently (measured: one leftover per run without it, none with it).
  const dir = mkdtempSync(join(tmpdir(), "codar-native-stdin-"))
  const bin = join(dir, "fake-proxy.mjs")
  writeFileSync(bin, fakeProxy)
  chmodSync(bin, 0o755)
  let proxy
  try {
    const { spawn } = await import("node:child_process")
    const ready = join(dir, "ready.json")
    proxy = spawn(process.execPath, [bin, "-listen", "unix", "-address", join(dir, "proxy.sock"), "-ready", ready], {
      env: { ...process.env, FAKE_PROXY_LOG: join(dir, "starts.log") },
      stdio: ["pipe", "ignore", "ignore"],
    })
    const deadline = Date.now() + 10_000
    while (!existsSync(ready) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
    assert.ok(existsSync(ready), "the stand-in never wrote its ready file")
    const exited = new Promise((resolve) => proxy.once("exit", resolve))
    proxy.stdin.end()
    const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r("still running"), 10_000))])
    assert.notEqual(code, "still running", "closing stdin did not stop the stand-in, so every run that starts one leaves it behind")

    // The other direction: a child that answers *neither* goodbye, stopped through
    // the transport's own close. `closeProxy` scheduled the SIGKILL escalation and
    // returned; a host that exits within that window left the process running, with
    // its directory already removed — unreachable and unreapable by that instance
    // (2026-12-31 review). The real shipped binary self-reaps on stdin EOF, so this
    // is the replaced-binary case the comment in stopChild names, not the ordinary one.
    // Skipped where the transport is switched off: this half starts a child
    // through `proxyFetch`, which is exactly what CODAR_PLUGIN_DISABLE_NATIVE
    // routes around (the packed gate runs with it set, 2026-12-31 review).
    if (process.env.CODAR_PLUGIN_DISABLE_NATIVE !== "1") {
    const stubborn = join(dir, "stubborn.mjs")
    writeFileSync(stubborn, stubbornProxy)
    chmodSync(stubborn, 0o755)
    const pidFile = join(dir, "stubborn.pid")
    const savedBin = process.env.CODAR_PROXY_BIN
    const savedPid = process.env.STUBBORN_PID_FILE
    process.env.CODAR_PROXY_BIN = stubborn
    process.env.STUBBORN_PID_FILE = pidFile
    try {
      await closeProxy()
      await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch(() => null)
      const pid = Number(readFileSync(pidFile, "utf8").trim())
      assert.ok(pid > 0, "the stubborn stand-in started and recorded its pid")
      assert.equal(stubbornAlive(pid), true, "it is alive before the close, or the row proves nothing")
      await closeProxy()
      assert.equal(stubbornAlive(pid), false, `closeProxy returned while pid ${pid} was still running`)
    } finally {
      if (savedBin === undefined) delete process.env.CODAR_PROXY_BIN
      else process.env.CODAR_PROXY_BIN = savedBin
      if (savedPid === undefined) delete process.env.STUBBORN_PID_FILE
      else process.env.STUBBORN_PID_FILE = savedPid
      await closeProxy()
    }
    }
  } finally {
    // A stand-in that ignores stdin keeps this process alive after the
    // assertion has already failed: measured 2026-12-11, the red test reported
    // in 10.5 s and the run then never exited. Killing it here keeps a failure
    // a failure instead of a hang.
    try { proxy?.kill?.("SIGKILL") } catch {}
    rmSync(dir, { recursive: true, force: true })
  }
})

const stubbornProxy = `#!/usr/bin/env node
// A stand-in that answers neither goodbye: it traps SIGTERM and does not exit on
// stdin close. The escalation in stopChild exists for exactly this shape (a wedged
// or replaced binary), and it used to be only *scheduled* — a host that exited
// inside the window left the child running with its directory already removed
// (2026-12-31 review).
process.on("SIGTERM", () => {})
process.stdin.resume()
import { createServer } from "node:net"
import { rmSync, writeFileSync } from "node:fs"
const argv = process.argv.slice(2)
const arg = (n) => argv[argv.indexOf(n) + 1]
const transport = arg("-listen")
const address = arg("-address")
const ready = arg("-ready")
if (transport === "unix") rmSync(address, { force: true })
const server = createServer((socket) => { socket.on("error", () => {}); socket.destroy() })
server.listen(address, () => {
  writeFileSync(ready, JSON.stringify({ transport, address, pid: String(process.pid), ...(process.env.CODAR_PROXY_NONCE ? { nonce: process.env.CODAR_PROXY_NONCE } : {}) }))
  if (process.env.STUBBORN_PID_FILE) writeFileSync(process.env.STUBBORN_PID_FILE, String(process.pid))
})
`

test("a started proxy does not keep the process alive", { skip: process.platform === "win32" || process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1", timeout: 60_000 }, async () => {
  // The child is unref'd, but its stderr pipe was not: a readable stream with
  // a live reader is a handle, so any short-lived consumer of the plugin —
  // `node scripts/catalog.mjs --check` is the one that matters — printed its
  // verdict and then hung for as long as the proxy lived (2026-12-06).
  const dir = mkdtempSync(join(tmpdir(), "codar-native-unref-"))
  const bin = join(dir, "fake-proxy.mjs")
  writeFileSync(bin, fakeProxy)
  chmodSync(bin, 0o755)
  try {
    const { spawnSync } = await import("node:child_process")
    const script = `
      const { proxyFetch } = await import(${JSON.stringify(new URL("../lib/native.mjs", import.meta.url).href)})
      await proxyFetch("https://api.claw.speedai.com/v1/codar/models").catch(() => {})
      console.log("done")
    `
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      // FAKE_PROXY_LOG is what the fixture appends its start to; without it the
      // fixture throws on its first line and no proxy is started at all — the
      // test then passed with nothing to hang on (2026-12-06).
      env: { ...process.env, CODAR_PROXY_BIN: bin, FAKE_PROXY_LOG: join(dir, "starts.log") },
      encoding: "utf8",
      timeout: 20_000,
    })
    assert.ok(existsSync(join(dir, "starts.log")), "the proxy was started")
    assert.equal(run.status, 0, `the process did not exit on its own (status ${run.status}, signal ${run.signal}): ${run.stderr}`)
    assert.match(run.stdout, /done/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a shared temp directory is recognized whatever spelling it arrives in", async () => {
  // The rule says the proxy does not start where every user on the machine can
  // read its token. It compared the raw text of `%TEMP%` against the shared
  // roots, so `C:\\Windows\\.\\Temp`, `C:\\Windows\\System32\\..\\Temp` and a
  // changed case all read as somebody's own directory, and the live token went
  // there anyway (2026-12-22 review).
  const { sharedTemp } = await import("../lib/native.mjs")
  const env = { SystemRoot: "C:\\Windows", ProgramData: "C:\\ProgramData", PUBLIC: "C:\\Users\\Public" }
  for (const said of [
    "C:\\Windows\\Temp",
    "C:\\WINDOWS\\TEMP",
    "C:\\Windows\\.\\Temp",
    "C:\\Windows\\System32\\..\\Temp",
    "c:\\windows\\temp\\codar",
    "C:\\ProgramData",
    "C:\\ProgramData\\x\\..\\y",
    "C:\\Users\\Public",
    "C:\\Users\\Public\\..\\..\\ProgramData\\z",
    // the Win32 name rules: a trailing dot or space does not name another
    // directory, and the extended-length prefix names the path after it
    // (2026-12-22 re-review)
    "C:\\Windows\\Temp.",
    "C:\\Windows\\Temp ",
    "C:\\Windows\\Temp.\\codar",
    "\\\\?\\C:\\Windows\\Temp",
    "\\\\.\\C:\\Windows\\Temp",
  ]) {
    assert.equal(sharedTemp(env, said, "win32"), true, `${said} is the shared temp`)
  }
  for (const said of [
    "C:\\Users\\me\\AppData\\Local\\codar-plugin",
    "C:\\Windows\\Temp\\..\\..\\Users\\me",
    "C:\\Windows\\TemporaryIntelligence",
    "C:\\ProgramDatax",
    "/tmp",
  ]) {
    assert.equal(sharedTemp(env, said, "win32"), false, `${said} is not a shared root`)
  }
  // an extended-length UNC path names the UNC path itself: stripping the
  // four-character prefix alone left `UNC\server\share`, so the extended
  // spelling of a shared root's UNC path was never recognized — the proxy
  // started in a directory every user of the share can read (2026-12-22
  // re-review)
  const unc = { SystemRoot: "\\\\server\\share\\Windows", ProgramData: "C:\\ProgramData", PUBLIC: "C:\\Users\\Public" }
  for (const said of [
    "\\\\server\\share\\Windows\\Temp",
    "\\\\?\\UNC\\server\\share\\Windows\\Temp",
    "\\\\.\\UNC\\server\\share\\Windows\\Temp",
  ]) {
    assert.equal(sharedTemp(unc, said, "win32"), true, `${said} is the shared temp`)
  }
  // the fold is the Windows question; a POSIX temp is never answered by it
  assert.equal(sharedTemp(env, "/tmp", "darwin"), false, "a POSIX temp is not a Windows root")
  assert.equal(sharedTemp(env, "C:\\Windows\\Temp", "linux"), false, "and a Windows spelling on Linux is not either")
  // and both guards read the same fold: a trailing dot and an extended-length
  // prefix choose the per-user directory and are refused without one
  // (2026-12-22 re-review)
  const { tempRoot, tempIsShared } = await import("../lib/native.mjs")
  const la = mkdtempSync(join(tmpdir(), "codar-la-"))
  try {
    const envOwn = { ...env, LOCALAPPDATA: la }
    assert.equal(tempIsShared(envOwn, "win32", "C:\\Windows\\Temp."), false, "a trailing dot on the shared temp still sends the start to the person's own directory")
    assert.equal(tempRoot(envOwn, "win32", "\\\\?\\C:\\Windows\\.\\Temp"), join(la, "codar-plugin"), "and the extended-length spelling is folded into the shared root the same way")
    assert.equal(tempIsShared(env, "win32", "C:\\Windows\\Temp."), true, "and with no per-user directory it is still refused")
  } finally {
    rmSync(la, { recursive: true, force: true })
  }
})

test("one answer bound for both transports", async () => {
  // The proxy path took the smaller of the stream ceiling and the caller's;
  // the fetch fallback took the caller's alone, so a caller naming 100 MiB read
  // 100 MiB on one path and was cut at 64 MiB on the other (2026-12-22 review).
  const { answerCap } = await import("../lib/native.mjs")
  const MiB = 1024 * 1024
  assert.equal(answerCap({ stream: true, maxBytes: 100 * MiB }), 64 * MiB, "a stream is held to the stream ceiling")
  assert.equal(answerCap({ stream: true, maxBytes: 8 * MiB }), 8 * MiB, "and to the caller's when it is smaller")
  assert.equal(answerCap({ stream: true }), 64 * MiB, "a stream that names none gets the stream ceiling")
  assert.equal(answerCap({ maxBytes: 100 * MiB }), 100 * MiB, "a buffered answer keeps the caller's ceiling")
  assert.equal(answerCap({}), 8 * MiB, "and the buffered default when it names none")
  assert.equal(answerCap({ maxBytes: -5 }), 8 * MiB, "an unusable number is no number")
})

test("the fetch fallback holds a buffered answer to the buffered ceiling", async () => {
  // answerCap was tested on its own and the fallback was not shown to use it:
  // bounded read the caller's number alone, so a buffered answer with no
  // maxBytes was bounded at the streaming ceiling (64 MiB) on the fetch path
  // and at 8 MiB through the proxy (2026-12-22 re-review).
  const MiB = 1024 * 1024
  const payload = Buffer.alloc(9 * MiB, 0x61)
  const server = createServer2((req, res) => {
    res.writeHead(200, { "content-length": String(payload.length), "content-type": "text/plain" })
    res.end(payload)
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  try {
    const url = `http://127.0.0.1:${server.address().port}/v1/chat/completions`
    const ans = await chatFetch(url, { method: "POST", body: "{}", timeoutMs: 5000 })
    await assert.rejects(
      () => ans.text(),
      (e) => e?.code === "answer_too_large" || /larger than the bound/.test(String(e?.message ?? "")),
      "a buffered answer past 8 MiB is cut at the 8 MiB bound",
    )
  } finally {
    await new Promise((r) => server.close(r))
  }
})

test("a redirect is judged on the name the resolver uses", async () => {
  // The other half of the same pair, and it is not the allow-list half: a
  // Location the proxy follows (main.go's checkRedirect cuts a trailing dot
  // before it compares) has to be a hop here too, or the two transports answer
  // one redirect differently — the fallback returning the 3xx where the proxy
  // followed it. The rule and its test live in test/guarded.test.mjs; this one
  // says the address allow-list keeps the desktop's spelling (2026-12-22 review).
  const { hopOf } = await import("../lib/guarded.mjs")
  const vendor = "https://api.claw.speedai.com"
  assert.equal(hopOf(vendor, `${vendor}/v1/x`, "https://api.claw.speedai.com./v1/y"), "https://api.claw.speedai.com./v1/y")
  assert.equal(officialURL(new URL("https://api.claw.speedai.com/v1/x")), true)
  assert.equal(officialURL(new URL("https://api.claw.speedai.com./v1/x")), false, "as the desktop spells it")
})

test("a 32-bit Windows build is named the way npm names it", async () => {
  // The file name is Go's spelling (`386`), the package's cpu field is npm's
  // (`ia32`), and the build script had its own copy of the rule that knew only
  // the amd64 fold — so the runtime resolved one package name for the same
  // build and the staging script wrote another (2026-12-22 review).
  const { packageCpu, packageName, binaryFile } = await import("../native/binary-name.mjs")
  assert.equal(packageCpu("ia32"), "ia32", "npm's name for 32-bit x86")
  assert.equal(packageCpu("386"), "ia32", "reached from either spelling")
  assert.equal(binaryFile("win32", "ia32"), "codar-proxy-win32-386.exe", "while the file keeps Go's")
  assert.equal(packageName("win32", "ia32"), "magpie-plugin-codar-win32-ia32")
  assert.equal(packageName("win32", "386"), packageName("win32", "ia32"), "one package under both spellings")
  // and the staging script asks the same function rather than keeping its own.
  // The packed package ships no scripts/, so the claim is only asked where the
  // file is (2026-12-22 review).
  const staged = join(here, "..", "scripts", "native-packages.mjs")
  if (existsSync(staged)) {
    const text = readFileSync(staged, "utf8")
    assert.match(text, /from "\.\.\/native\/binary-name\.mjs"/, "the naming lives in one file")
    assert.match(text, /packageCpu/, "including the cpu fold")
    assert.ok(!/const\s+packageCpu\s*=/.test(text), "and not a second copy of it")
  }
})

test("a build the manifest does not name is refused by both gates", { timeout: 90_000 }, async (t) => {
  // Deleting one entry from builds.json beside a modified binary made
  // `--check --strict` exit 0 and `release-digest.mjs` print the tampered
  // digest: the manifest's own source hash still matched, so the two checks of
  // one tree disagreed, and the release door reads the first of them
  // (2026-12-22 review).
  const bin = join(here, "..", "native", "bin")
  if (!existsSync(join(bin, "builds.json"))) {
    // Both gates need a built tree: the manifest is what an entry is deleted
    // from. A fresh clone and the packed package have none, and the release
    // machine is a checkout with one.
    t.skip("no native/bin builds in this tree; the two gates have nothing to read")
    return
  }
  const out = mkdtempSync(join(tmpdir(), "codar-unlisted-"))
  try {
    cpSync(bin, out, { recursive: true })
    const manifest = JSON.parse(readFileSync(join(out, "builds.json"), "utf8"))
    // A file that is really there: a checkout built for the machine it runs on
    // may have no darwin/arm64 binary, and an absent one answers "missing"
    // before the manifest's own sentence is reached (2026-12-22 re-review).
    const target = buildTargets.find((t) => existsSync(join(out, builtName(t))))
    if (!target) {
      t.skip("no built file beside the manifest; the gate has nothing to name")
      return
    }
    const dropped = builtName(target)
    delete manifest.builds[dropped]
    writeFileSync(join(out, "builds.json"), JSON.stringify(manifest, null, 2))
    // one byte changed in place: the size and the fingerprint marker are not
    // what this test is about, and appending bytes hit the earlier gate's own
    // rule first (2026-12-22 re-review)
    const file = join(out, dropped)
    const bytes = readFileSync(file)
    bytes[Math.floor(bytes.length / 2)] ^= 0x01
    writeFileSync(file, bytes)
    const strict = spawnSync(process.execPath, [join(here, "..", "scripts", "build-native.mjs"), "--check", "--strict"], {
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, CODAR_NATIVE_OUT: out },
    })
    assert.notEqual(strict.status, 0, `--check --strict passed a build the manifest does not name: ${strict.stdout}${strict.stderr}`)
    assert.match(strict.stdout + strict.stderr, new RegExp(`${dropped}.*is not in builds.json`), "and it names the target")
    const digest = spawnSync(process.execPath, [join(here, "..", "scripts", "release-digest.mjs"), out], { encoding: "utf8", timeout: 60_000 })
    assert.notEqual(digest.status, 0, `the release digest passed the same directory: ${digest.stdout}${digest.stderr}`)
    assert.match(digest.stdout + digest.stderr, /is not in its builds\.json/, "and says so the same way")
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test("a build whose bytes no longer match builds.json is refused by --check and --stage", { timeout: 120_000 }, async (t) => {
  // --check and --stage read checkTargets (magic, size, executable bit,
  // source marker) and never consulted the manifest's own sha256: a build
  // with bytes appended after its build passed --check with exit 0, and
  // --stage replaced the five staged packages from that same directory, while
  // --check --strict and release-digest refused it (2026-12-23 review).
  if (!existsSync(join(here, "..", "native", "bin", "builds.json"))) {
    t.skip("no native/bin builds in this tree; the two gates have nothing to read")
    return
  }
  const root = mkdtempSync(join(tmpdir(), "codar-unrecorded-"))
  try {
    // preserveTimestamps: a copy that stamps the files with the copy's own
    // clock can write native/bin before native/cmd and make every build look
    // older than its source (bun's cpSync did, 2026-12-23)
    cpSync(join(here, "..", "scripts"), join(root, "scripts"), { recursive: true, preserveTimestamps: true })
    cpSync(join(here, "..", "native"), join(root, "native"), { recursive: true, preserveTimestamps: true })
    cpSync(join(here, "..", "package.json"), join(root, "package.json"), { preserveTimestamps: true })
    cpSync(join(here, "..", "LICENSE"), join(root, "LICENSE"), { preserveTimestamps: true })
    // Stage this copied tree's own builds first. --check needs a staged set,
    // and a fresh checkout with built native/bin but no native/packages (the
    // macOS CI job runs the suite before its --stage step) has none; taking
    // whatever the developer's tree happened to have staged also hid this from
    // the suite on a machine where native/packages existed (2026-12-24
    // re-review: the test failed 1 !== 0 on any built tree without staging).
    rmSync(join(root, "native", "packages"), { recursive: true, force: true })
    const run = (args) =>
      spawnSync(process.execPath, [join(root, "scripts", "native-packages.mjs"), ...args], {
        encoding: "utf8",
        timeout: 60_000,
        cwd: root,
      })
    const stagedClean = run(["--stage"])
    assert.equal(stagedClean.status, 0, "an untouched tree could not be staged:\n" + stagedClean.stdout + stagedClean.stderr)
    const clean = run(["--check"])
    assert.equal(clean.status, 0, "an untouched tree was refused:\n" + clean.stdout + clean.stderr)
    const target = buildTargets.find((t) => existsSync(join(root, "native", "bin", builtName(t))))
    assert.ok(target, "no built file in the copied native/bin")
    const file = builtName(target)
    // The same tail goes onto the build and onto any staged copy of it, so
    // the package still equals the build directory: only the manifest hash
    // can tell these bytes are no longer what this tree built.
    const tail = Buffer.from("an appended tail")
    appendFileSync(join(root, "native", "bin", file), tail)
    const packages = join(root, "native", "packages")
    const staged = existsSync(packages) ? readdirSync(packages) : []
    let sentinel = null
    for (const name of staged) {
      const copy = join(packages, name, "bin", file)
      if (!existsSync(copy)) continue
      appendFileSync(copy, tail)
    }
    if (staged.length) {
      // a marker inside a staged package: a refused --stage must not rewrite it
      sentinel = join(packages, staged[0], "sentinel")
      writeFileSync(sentinel, "keep")
    }
    const check = run(["--check"])
    assert.equal(check.status, 1, `--check passed bytes the manifest no longer names: ${check.stdout}${check.stderr}`)
    assert.match(check.stderr, new RegExp(file + ".*not the bytes this tree built"), "and names the build and the manifest")
    const stage = run(["--stage"])
    assert.equal(stage.status, 1, `--stage replaced the packages from bytes the manifest no longer names: ${stage.stdout}${stage.stderr}`)
    assert.match(stage.stderr, new RegExp(file + ".*not the bytes this tree built"), "and names the same refusal")
    if (sentinel) assert.ok(existsSync(sentinel), "--stage rewrote the staging tree before refusing")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a build tree whose manifest is absent or from another source is refused by both gates", { timeout: 90_000 }, async (t) => {
  // The same tree the release door reads: `--check --strict` printed five
  // `present` and exited 0 with no builds.json, and with a manifest written for
  // another tree's sources, while release-digest refused both (2026-12-22
  // re-review).
  const bin = join(here, "..", "native", "bin")
  if (!existsSync(join(bin, "builds.json"))) {
    t.skip("no native/bin builds in this tree; the gates have nothing to read")
    return
  }
  const out = mkdtempSync(join(tmpdir(), "codar-other-source-"))
  const check = () =>
    spawnSync(process.execPath, [join(here, "..", "scripts", "build-native.mjs"), "--check", "--strict"], {
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, CODAR_NATIVE_OUT: out },
    })
  const digest = () => spawnSync(process.execPath, [join(here, "..", "scripts", "release-digest.mjs"), out], { encoding: "utf8", timeout: 60_000 })
  try {
    cpSync(bin, out, { recursive: true })
    // a manifest for another tree's sources
    const manifest = JSON.parse(readFileSync(join(out, "builds.json"), "utf8"))
    writeFileSync(join(out, "builds.json"), JSON.stringify({ ...manifest, sourceHash: "0".repeat(64) }, null, 2))
    const strict = check()
    assert.notEqual(strict.status, 0, `--check --strict passed a manifest from another tree: ${strict.stdout}${strict.stderr}`)
    assert.match(strict.stdout + strict.stderr, /other sources/, "and names the reason")
    assert.notEqual(digest().status, 0, "the release digest refused the same directory")
    // no manifest at all
    rmSync(join(out, "builds.json"))
    const bare = check()
    assert.notEqual(bare.status, 0, `--check --strict passed builds with no manifest: ${bare.stdout}${bare.stderr}`)
    assert.match(bare.stdout + bare.stderr, /no builds\.json beside it/, "and names what is missing")
    assert.notEqual(digest().status, 0, "the release digest refused it too")
    // a leftover file that is none of the five targets
    writeFileSync(join(out, "codar-proxy-solaris-sparc"), "old target")
    writeFileSync(join(out, "builds.json"), JSON.stringify(manifest, null, 2))
    const stray = check()
    assert.notEqual(stray.status, 0, `--check --strict passed a leftover target file: ${stray.stdout}${stray.stderr}`)
    assert.match(stray.stdout + stray.stderr, /codar-proxy-solaris-sparc.*not one of this tree's targets/, "and names the file")
    // and a directory that is not there yet — the fresh clone's normal state —
    // prints the five missing rows rather than an ENOENT stack (2026-12-22
    // re-review)
    const gone = join(out, "never-built")
    const absent = spawnSync(process.execPath, [join(here, "..", "scripts", "build-native.mjs"), "--check", "--strict"], {
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, CODAR_NATIVE_OUT: gone },
    })
    assert.equal(absent.status, 1, `--check --strict on a directory that does not exist: ${absent.stdout}${absent.stderr}`)
    assert.match(absent.stderr, /5 target\(s\) unusable \(5 missing\)/, "and says five are missing")
    assert.ok(!/ENOENT|at .*\.mjs:/.test(absent.stderr), `it answered with a stack: ${absent.stderr}`)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test("the mode arm is asked of the platform that can answer it", async () => {
  // `a release refuses a package without every platform's build` pins the mode arm, and that
  // row is skipped on Windows — which left the `process.platform !== "win32"` half of it
  // unreachable from every machine that has ever run it: deleting only that term turned
  // nothing red in the whole suite (2027-01-01 review). The arm's other half is the same
  // lesson CI taught this round in the other direction, so the predicate is now a function of
  // its own, and both of its terms can be asked on any host.
  const { modeGuarded } = await import("../scripts/build-native.mjs")
  assert.equal(modeGuarded({ goos: "linux" }, "darwin"), true, "a Unix build answers the mode question")
  assert.equal(modeGuarded({ goos: "linux" }, "win32"), false, "a Windows host cannot, whatever it builds")
  assert.equal(modeGuarded({ goos: "windows" }, "darwin"), false, "and a Windows target never does, whoever builds it")
  assert.equal(modeGuarded({}, "darwin"), true, "a target naming no OS is still guarded")
})

test("the proxy's forwarded list and this one name the same headers", async () => {
  // The fallback filters with `keepChatHeaders`, which is built from `FORWARDED` here; the
  // Go child writes its own copy of the same names when it builds the upstream request. That
  // is two spellings of one rule across a language boundary — the shape this file keeps being
  // shown — and the hop limits on the same boundary have had a comparing row since
  // 2026-12-19 while these never did. Adding a name to `FORWARDED` alone turned no row red:
  // the fallback would then ship a header the proxy refuses, which is two transports answering
  // one chat request differently (2027-01-01 review).
  const { FORWARDED } = await import("../lib/native.mjs")
  const go = readFileSync(fileURLToPath(new URL("../native/cmd/codar-proxy/main.go", import.meta.url)), "utf8")
  const list = /var forwarded = \[\]string\{([^}]*)\}/.exec(go)?.[1] ?? ""
  const names = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1].toLowerCase())
  assert.ok(names.length >= 4, `the proxy's forwarded list was not read at all: ${JSON.stringify(list)}`)
  assert.deepEqual(
    [...FORWARDED].map((h) => h.toLowerCase()).sort(),
    names.sort(),
    `the fallback sends ${FORWARDED.join(", ")} while the proxy forwards ${names.join(", ")}`,
  )
})
