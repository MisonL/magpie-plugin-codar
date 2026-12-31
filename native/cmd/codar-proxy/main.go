// codar-proxy speaks for the plugin's catalog, check-in and points requests
// the way the Codar desktop sidecar speaks for the desktop's.
//
// The desktop never calls the vendor from its Electron processes: gateway
// requests leave through a Go sidecar binary (Resources/bin/codar in the
// desktop package; read from 0.3.13, re-read from 0.3.21 on 2026-12-02 and
// from 0.3.27 on 2026-12-24 — same Go 1.24.3 on macOS, same go1.26.7 and
// DefaultGODEBUG on Windows), and its provider client is
// internal/provider.newProviderHTTPClient, recovered from those binaries:
//
//	t := http.DefaultTransport.(*http.Transport).Clone()
//	t.DialContext = dialWithLastKnownAddress(t.DialContext)
//	if os.Getenv("CODAR_MODE") != "desktop" && providerAPIRequiresDirectConnection(base) {
//		t.Proxy = nil
//		if mode == "web" || mode == "cloud" { t.DialContext = retryCloudGatewayDial(t.DialContext) }
//		if explicitProxyEnvironmentConfigured() { slog.Info("provider API direct connection enabled", "msg", "proxy_env_detected", ...) }
//	}
//	return cloudnet.DesktopTransport(t)	// the same wrap on macOS, inlined
//
// Both readings were corrected by the 2026-12-24 re-read against the
// disassembly, and neither changes this program's wire: the branch is `&&`, not
// the `||` this comment used to say (the Windows build keeps the arguments
// un-inlined under `-N -l`: the `mode != "desktop"` flag is stored, tested, and
// only then does the call to providerAPIRequiresDirectConnection happen, and the
// false path leaves the stored flag 0), so a desktop-mode sidecar does not enter
// the block at all. And retryCloudGatewayDial — which arrived with 0.3.27 and
// rewrites the same DialContext slot (0xb8) with a retry wrapper — sits behind a
// CODAR_MODE test that only the vendor's web and cloud builds pass.
//
// What a desktop-mode request does instead: the cloned transport keeps
// ProxyFromEnvironment for one statement, because the function ends by wrapping it
// in internal/cloudnet's scoped transport, and (*Manager).newTransport clones a
// transport and writes 0x0 to its Proxy slot. So the vendor's official hosts are
// still reached directly, with HTTP(S)_PROXY ignored — the outcome this program
// reproduces in one step at applyProxyPolicy instead of two. The wrap is on both
// platforms (Windows shows the explicit CALL; macOS inlines it, which is why `go
// tool nm` names the function only in the Windows binary while the macOS one
// carries the go:itab for cloudnet.scopedTransport at the end of the function).
// What this program does not reproduce is the manager's own bookkeeping —
// candidate selection and connection reuse behind that transport — and nothing of
// it reaches the bytes the vendor sees: the measured writes inside
// newProviderHTTPClient are 0xb8 twice and 0xa8 once, and no other field.
//
// dialWithLastKnownAddress substitutes (&net.Dialer{Timeout: 30s, KeepAlive:
// 30s}).DialContext when the one it is given is nil. Read off the macOS
// binary (0.3.13, Go 1.24.3): the nil check and the write are on Transport
// offset 0xb8 — DialContext, whose neighbour Proxy at 0xa8 is what the last
// branch zeroes — and the value written is the closure named
// newProviderHTTPClient.dialWithLastKnownAddress.func1. The function touches
// no other transport field: DialTLSContext (0xc8) stays nil, so TLS is
// net/http's own handshake, as on any Go client. (TLSClientConfig is not the
// function's either: Clone gives the copy DefaultTransport's non-nil one
// before the function runs.) The DefaultTransport clone already carries a
// non-nil DialContext (its own net.Dialer with the same 30s values), so the
// substitution is unreachable in practice; it is kept for the shape.
//
// The macOS binary of 0.3.27 is the same function as the Windows one — Clone,
// 0xb8, 0xa8, the scoped wrap — built by Go 1.24.3 with no DefaultGODEBUG and
// CGO_ENABLED=0. Worth knowing when reading a fat Mach-O: `go version -m` on the
// universal sidecar reports only its first slice (GOARCH=amd64, which is what an
// earlier note here mistook for "Apple Silicon runs it under Rosetta"); thinning
// the same file with `lipo -thin arm64` reports GOARCH=arm64 GOARM64=v8.0, so the
// package ships a native arm64 sidecar. This program also ships one build per
// architecture, and which one runs changes no byte on the wire because Go's TLS
// is pure Go.
//
// The go.mod next to this file keeps the module at Go 1.24 for every target:
// on macOS and Linux that matches the sidecars (no DefaultGODEBUG), and on
// Windows it reproduces theirs exactly (the go 1.24 defaults are what a
// 1.26.7 toolchain bakes in for a 1.24 module), which matters because
// tlssecpmlkem=0 alone changes the ClientHello's group list.
// scripts/build-native.mjs checks each finished binary against the sidecar's
// own defaults rather than against "none".
//
// Usage: codar-proxy -listen unix|<tcp> -address <path|host:port> [-ready <file>] [-version]
//
// The plugin sends plain HTTP/1.1 over the socket or loopback port it started
// with requests the plugin itself wrote the credentials into; the proxy
// forwards each one to https://<Host><path>?<query> over the sidecar's
// transport and relays the answer. Only hosts in officialHosts are forwarded.
// In TCP mode every request must carry X-Codar-Proxy-Token with the token.
//
// What leaves is what the desktop's own requests carry: Host (the name alone:
// the sidecar's provider client is given https://<host> as its base, so no
// :443 is ever in its Host header), User-Agent, Accept-Encoding from the
// transport, and from the plugin only the headers in `forwarded`. Every other
// header the plugin or the host adds is dropped.
//
// The version the request travels over is whatever the server selects, as on
// the sidecar, and the UA follows it: Go's own transport offers ALPN
// [h2 http/1.1] and reads back the choice — against api.claw.speedai.com
// today that is HTTP/1.1 with User-Agent "Go-http-client/1.1"; against
// api.kuaipaper.com it is h2 with "Go-http-client/2.0". Both were captured on
// the wire from this binary and from the 0.3.17 sidecars, and match.
//
// The socket's mode is 0600 and it is removed on exit. When ready-file is
// given, the listener's JSON {"transport", "address", "pid", "nonce", "nsid",
// "token"} is written there once the listener is up and removed on exit: `nonce`
// is the parent's handle read from stdin (absent when unnamed), `nsid` the Linux
// PID namespace, `token` the per-run header token in TCP mode. SIGTERM and SIGINT stop
// it; with a ready-file it also stops when stdin closes, the way the sidecar
// stops when the desktop it serves goes away.
package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// officialHosts are the hosts the desktop's own code accepts (OFFICIAL_HOSTS
// in electron/cloud-network.cjs), the only ones this proxy forwards to.
var officialHosts = map[string]bool{
	"codar-web.speedai.com":  true,
	"api.claw.speedai.com":   true,
	"api.kuaipaper.com":      true,
	"test.api.kuaipaper.com": true,
}

// sourceHash is the fingerprint of the sources this binary was built from. The
// release scripts set it with -ldflags -X; a build that carries none is one the
// gate refuses, because a copied or hand-made file can look like a build.
var sourceHash = ""

// tokenHeader is how TCP-mode requests prove they come from the plugin.
const tokenHeader = "X-Codar-Proxy-Token"

// forwarded are the plugin headers a forwarded request may carry. A card
// request sends Authorization and Content-Type, and those two are all it ever
// has. A chat request is not the desktop's — the app talks to its sidecar in
// its own shape — and the vendor's Anthropic models authenticate with
// X-Api-Key and state Anthropic-Version, so a chat request that carried them
// would lose its credential and its protocol on the way out. A header the
// plugin did not send is not added: this is a list of what may pass, not what
// is written.
var forwarded = []string{"Authorization", "Content-Type", "X-Api-Key", "Anthropic-Version"}

// requestTimeout bounds the wait for a response head. After the head the body
// is not timed here: the plugin keeps its own silence bound and destroys the
// socket when it passes, and r.Context carries that to this request.
//
// Twenty seconds longer than the plugin's own two minutes (lib/native.mjs's
// NO_ANSWER_MS) on purpose: both used to be two minutes and started within
// milliseconds of each other, so a silent vendor could surface either as the
// plugin's "no answer in time" or as this proxy's 504 — two different sentences,
// and a card written for the first (2026-12-16 review). This bound is the
// backstop for a caller that names none (a hand-run curl), so the plugin always
// decides.
const requestTimeout = 2*time.Minute + 20*time.Second

// headTimeout is requestTimeout for one handler. A variable so a test can
// drive the head bound without waiting two minutes for it.
var headTimeout = requestTimeout

func main() {
	log.SetFlags(0)
	log.SetPrefix("codar-proxy: ")

	listen := flag.String("listen", defaultListen(), "unix or tcp")
	address := flag.String("address", "", "socket path, or 127.0.0.1:0 for tcp")
	ready := flag.String("ready", "", "file to publish the listener's address in")
	version := flag.Bool("version", false, "print the source fingerprint this binary was built from, and exit")
	flag.Parse()

	// Reading it is what keeps it: a package-level var nothing references is
	// not emitted at all, and -X then sets nothing (the gate saw exactly that).
	if *version {
		fmt.Println(sourceHash)
		return
	}

	if *address == "" {
		log.Fatalf("missing -address")
	}

	var ln net.Listener
	var err error
	network := strings.ToLower(*listen)
	switch network {
	case "unix":
		ln, err = listenUnix(*address)
	case "tcp":
		// The proxy answers on loopback only. It carries the vendor's
		// credential for the life of each request, and an address on any
		// other interface would offer that to the network; the plugin passes
		// 127.0.0.1:0, and this refuses anything else rather than trusting
		// its caller. 0.0.0.0:0 used to be accepted and reported [::]:port.
		if err := loopbackTCPAddress(*address); err != nil {
			log.Fatalf("%v", err)
		}
		ln, err = net.Listen("tcp", *address)
	default:
		log.Fatalf("unknown -listen %q", *listen)
	}
	if err != nil {
		log.Fatalf("listen %s: %v", network, err)
	}
	addr := ln.Addr().String()

	// log.Fatalf exits without running defers, so a startup failure after the
	// listener exists must remove what it created by hand: a socket left in
	// the temp directory would outlive the process that could not start.
	failStartup := func(format string, args ...any) {
		_ = ln.Close()
		if network == "unix" {
			_ = os.Remove(*address)
		}
		if *ready != "" {
			_ = os.Remove(*ready)
		}
		log.Fatalf(format, args...)
	}

	// The token is always generated here, never taken from the command line:
	// an argument is readable by any process of the same user on Linux
	// (/proc/pid/cmdline), and nothing ever passed one.
	var token string
	if network == "tcp" {
		b := make([]byte, 16)
		if _, err := rand.Read(b); err != nil {
			failStartup("token: %v", err)
		}
		token = hex.EncodeToString(b)
	}

	server := &http.Server{
		Handler:           &forwarder{token: token},
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       90 * time.Second,
	}

	// Serve returns once the listener closes; the socket and ready file go
	// after that, so whatever waits on them sees the last of them.
	closed := make(chan struct{})
	stop := once(func() {
		_ = ln.Close()
		close(closed)
	})
	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, syscall.SIGTERM, syscall.SIGINT)
	go func() {
		<-sigs
		stop()
	}()
	nonce := ""
	var nonceMu sync.Mutex
	// publishReady (below) serialises the nonce snapshot and the write: the
	// late-stdin goroutine and the first publish at the end of startup can
	// both publish, and the two share one side file (`<ready>.part`). The
	// goroutine's late line could land while the first write held it, so the
	// two renames raced for the same name and the loser failed with ENOENT
	// (2026-12-19 review; `writeReady` itself serialises, see there). Holding
	// the snapshot inside the same critical section also keeps a stale
	// no-nonce write from overwriting a nonce that arrived meanwhile: whoever
	// writes second reads the nonce as it is then.
	publish := func() {
		if *ready == "" {
			return
		}
		err := publishReady(*ready, func() string {
			nonceMu.Lock()
			defer nonceMu.Unlock()
			return nonce
		}, func(nonce string) []byte {
			data, _ := json.Marshal(readyInfo(network, addr, os.Getpid(), token, nonce))
			return data
		}, writeReady)
		if err != nil {
			failStartup("ready file %s: %v", *ready, err)
		}
	}
	// The nonce comes from the parent through stdin, not the environment: on
	// Linux a same-user process can read /proc/<pid>/environ, so a secret in
	// there is a secret the process it protects from could read too — and the
	// ready file is exactly what a planted socket needs (2026-12-14 review).
	// The environment stays as a fallback for a hand-run and for a binary the
	// caller named by path.
	if *ready != "" {
		stdin := bufio.NewReader(os.Stdin)
		line := make(chan string, 1)
		// Read in the background and wait a bounded moment for it: a caller
		// that writes the nonce (the plugin) answers in microseconds, and one
		// that does not — a hand-run from a terminal, a probe that only wants
		// the socket — must not sit here until its stdin closes, which is how
		// the first cut of this blocked every such start (2026-12-14).
		go func() {
			said, err := stdin.ReadString('\n')
			late := strings.TrimRight(said, "\r\n")
			// A line that arrives after the grace below has already published
			// a ready without it: rewritten here, because a ready the parent
			// cannot recognise costs it the whole deadline and is reported as
			// "another start" — the wrong reason, and a start that worked
			// downgraded to plain fetch (2026-12-15 review, measured with the
			// line written 400 ms late).
			if late != "" {
				nonceMu.Lock()
				// A line that arrives after the grace wins over the environment
				// fallback, which may be a stale value the caller did not clear:
				// the first cut only wrote when nonce was empty, so a late line
				// from this spawn never replaced an inherited value
				// (2026-12-20 review).
				var changed bool
				nonce, changed = lateNonce(late, nonce)
				nonceMu.Unlock()
				if changed {
					publish()
				}
			}
			line <- late
			if err == nil {
				_, _ = io.Copy(io.Discard, stdin)
			}
			// The plugin owns this process: its stdin closes when the host ends.
			stop()
		}()
		select {
		case nonce = <-line:
		case <-time.After(time.Second):
			// a second, not 200 ms: a child descheduled between creating this
			// goroutine and reaching the select would otherwise publish a
			// ready with no nonce in it.
		}
		nonceMu.Lock()
		nonce = nonceOf(nonce, os.Getenv)
		nonceMu.Unlock()
	}
	// Written after the nonce is read: the ready is what carries it.
	publish()

	err = server.Serve(ln)
	// A stop mid-stream used to close the socket first: the plugin saw a cut
	// body with none of the abort signal a handler's panic gives it. A bounded
	// drain lets an answer already being written finish (2026-11-29 review).
	drainCtx, cancelDrain := context.WithTimeout(context.Background(), 5*time.Second)
	_ = server.Shutdown(drainCtx)
	cancelDrain()
	stop()
	<-closed
	if network == "unix" {
		_ = os.Remove(*address)
	}
	if *ready != "" {
		removeReadyAndOwnDir(*ready)
	}
	if err != nil && !errors.Is(err, http.ErrServerClosed) && !errors.Is(err, net.ErrClosed) {
		log.Printf("serve: %v", err)
		os.Exit(1)
	}
}

// removeReadyAndOwnDir takes back the two things this process made: the ready
// file it published, and the directory it was published in.
//
// The directory is the plugin's (it made it with mkdtemp and removes it when
// this process exits). A plugin that was killed outright never runs that exit
// handler, so its directory stayed behind — empty once the file goes — for
// every such death.
//
// Only a directory named the way mkdtemp names it is removed. That prefix is
// the whole rule: "whatever holds the ready file" is a wider set than "this
// proxy's own directory", and deleting it once took a caller's directory with
// it (a hand-run, a test). os.Remove refuses a non-empty one, so a plugin's
// directory that still holds something is left alone too.
func removeReadyAndOwnDir(ready string) {
	_ = os.Remove(ready)
	if dir := filepath.Dir(ready); strings.HasPrefix(filepath.Base(dir), "codar-plugin-") {
		_ = os.Remove(dir)
	}
}

func defaultListen() string {
	if os.PathSeparator == '\\' {
		return "tcp"
	}
	return "unix"
}

// loopbackTCPAddress refuses a TCP listen address on anything but loopback.
// The proxy carries the vendor's credential for the life of each request, and
// the plugin's own caller passes 127.0.0.1:0; an address naming another
// interface (0.0.0.0:0, [::]:0, a LAN address) would offer that to the
// network, so it is refused here rather than trusted to the caller.
// lookupIP is net.LookupIP behind a name, so the localhost rule can be tested
// without a hosts file that maps localhost somewhere else.
var lookupIP = net.LookupIP

func loopbackTCPAddress(address string) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return fmt.Errorf("tcp address %q: %v", address, err)
	}
	if strings.EqualFold(host, "localhost") {
		// The name is not a loopback guarantee: a hosts file can map it
		// anywhere. Resolve it and require every answer to be loopback, the
		// address the listener would actually bind (2026-12-20 review).
		ips, err := lookupIP(host)
		if err != nil || len(ips) == 0 {
			return fmt.Errorf("tcp address %q: localhost did not resolve: %v", address, err)
		}
		for _, ip := range ips {
			if !ip.IsLoopback() {
				return fmt.Errorf("tcp address %q: localhost resolves to %s, not loopback", address, ip)
			}
		}
		return nil
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		return nil
	}
	return fmt.Errorf("tcp address %q is not loopback; the proxy listens on 127.0.0.1:0 only", address)
}

func listenUnix(path string) (net.Listener, error) {
	// A socket left by a killed run would make Listen fail.
	_ = os.Remove(path)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		_ = ln.Close()
		return nil, err
	}
	return ln, nil
}

// addressMap is a sync.Map keyed by host.
type addressMap struct {
	m sync.Map
}

func (a *addressMap) Load(host string) (string, bool) {
	v, ok := a.m.Load(host)
	if !ok {
		return "", false
	}
	return v.(string), true
}

func (a *addressMap) Store(host, address string) { a.m.Store(host, address) }

func once(f func()) func() {
	var s sync.Once
	return func() { s.Do(f) }
}

// lastAddresses is the sidecar's sync.Map from host to the address that host
// last answered on, so a failed lookup can fall back to it.
var lastAddresses addressMap

// newProviderTransport builds the sidecar's provider transport for base.
func newProviderTransport(base string) *http.Transport {
	t := http.DefaultTransport.(*http.Transport).Clone()
	// net/http's default floor follows the toolchain; this pins it, so the floor
	// the comment above describes is one this program chose rather than one a
	// newer Go happened to pick (2026-11-29 review). DefaultTransport's
	// TLSClientConfig is nil, so this is a new config, not a set field on a
	// shared one.
	if t.TLSClientConfig == nil {
		t.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12}
	} else if t.TLSClientConfig.MinVersion == 0 {
		t.TLSClientConfig = t.TLSClientConfig.Clone()
		t.TLSClientConfig.MinVersion = tls.VersionTLS12
	}

	original := t.DialContext
	if original == nil {
		original = (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext
	}
	t.DialContext = wrapLastKnownAddress(original)
	// A local client can open as many connections as it likes; without caps one
	// process holds a goroutine and a TLS connection each, and the vendor sees
	// the fan-out as this account's (2026-11-29 review).
	t.MaxConnsPerHost = 32
	t.MaxIdleConnsPerHost = 16
	applyProxyPolicy(t, base)
	return t
}

// wrapLastKnownAddress is the sidecar's dialer: every successful dial of a
// named host records the address it answered on, and a later failed lookup of
// that host retries the recorded address before giving up.
func wrapLastKnownAddress(original func(context.Context, string, string) (net.Conn, error)) func(context.Context, string, string) (net.Conn, error) {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, _, splitErr := net.SplitHostPort(addr)
		named := splitErr == nil && net.ParseIP(host) == nil

		conn, err := original(ctx, network, addr)
		if err == nil {
			if named {
				if remote := conn.RemoteAddr(); remote != nil {
					lastAddresses.Store(host, remote.String())
				}
			}
			return conn, nil
		}
		var netErr net.Error
		if errors.As(err, &netErr) && netErr.Timeout() {
			return nil, err
		}
		if !named {
			return nil, err
		}
		if last, ok := lastAddresses.Load(host); ok {
			if conn, retryErr := original(ctx, network, last); retryErr == nil {
				log.Printf("provider host lookup failed; connected to its last address: host=%s err=%v", addr, err)
				return conn, nil
			}
		}
		log.Printf("provider host lookup failed and its last address is unreachable: host=%s err=%v", addr, err)
		return nil, err
	}
}

// applyProxyPolicy is the sidecar's proxy decision for base: a host in the
// desktop's official set is reached directly, with the proxy environment ignored.
//
// Measured 2026-12-25 against both 0.3.27 sidecars. Inside newProviderHTTPClient
// the branch is `mode != "desktop" && providerAPIRequiresDirectConnection(base)`,
// so a desktop-mode client does not clear Proxy at all — the wrap it returns does:
// cloudnet's scoped transport sends an official URL to (*Manager).RoundTrip, and
// (*Manager).newTransport clones a transport and writes 0 to its Proxy slot
// (transport.go:165). What routes a request there is cloudnet.officialHosts, and
// the four strings its init assigns (transport.go:24-27, resolved from the
// binary's string blob) are exactly the four names in the map above. So the
// desktop ignores HTTP(S)_PROXY for every host this proxy is allowed to forward,
// and this program now does the same, decided off the same set.
//
// The rule this replaces — nil for the gateway host only, and the environment's
// proxy for the three account hosts while CODAR_MODE said desktop — came from
// reading that branch as `||` and from not following the wrap. It also split this
// plugin's two roads over one request: the fetch fallback in lib/native.mjs never
// consults the proxy environment (and magpie's host starts with none), so a
// check-in went out through a proxy on the Go road and direct on the fallback
// road, and the person could not tell which carried their credential.
func applyProxyPolicy(t *http.Transport, base string) {
	if !officialHosts[providerAPIHostname(base)] {
		// Unreachable through the forwarder, which refuses any base outside
		// officialHosts. Kept as the shape: off that set the sidecar's own client
		// goes on using ProxyFromEnvironment, so the clone would go as it is.
		log.Printf("host outside the desktop's official set: host=%s", providerAPIHostname(base))
		return
	}
	t.Proxy = nil
	if explicitProxyEnvironmentConfigured() {
		log.Printf("provider API direct connection enabled: msg=proxy_env_detected host=%s", providerAPIHostname(base))
	}
}

// providerAPIHostname reads base's host the way the sidecar does: trimmed,
// parsed, lower-cased, less a trailing dot.
func providerAPIHostname(base string) string {
	u, err := url.Parse(strings.TrimSpace(base))
	if err != nil {
		return ""
	}
	return strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
}

// proxyEnvFlags are the variables explicitProxyEnvironmentConfigured reads.
var proxyEnvFlags = []string{"HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"}

func explicitProxyEnvironmentConfigured() bool {
	for _, k := range proxyEnvFlags {
		if strings.TrimSpace(os.Getenv(k)) != "" {
			return true
		}
	}
	return false
}

// forwarder sends each request to the official host its Host header names.
//
// One client per host: newProviderHTTPClient is built for a base, and its
// proxy decision is that base's (the gateway goes direct, anything else in
// desktop mode keeps the environment's proxy). A single client built for the
// gateway would have answered every allowlisted host with the gateway's
// decision, quietly sending the others past HTTPS_PROXY.
type forwarder struct {
	token   string
	mu      sync.Mutex
	clients map[string]*http.Client
}

// clientFor is the provider client for one official host, built on first use.
func (f *forwarder) clientFor(host string) *http.Client {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.clients == nil {
		f.clients = make(map[string]*http.Client, len(officialHosts))
	}
	if c, ok := f.clients[host]; ok {
		return c
	}
	c := &http.Client{
		Transport:     newProviderTransport("https://" + host),
		CheckRedirect: checkRedirect,
	}
	f.clients[host] = c
	return c
}

// checkRedirect keeps a redirect inside the allowance the request started
// with. Go's default policy follows any Location, keeps Authorization for a
// same-domain or subdomain target, and would even follow an https → http
// downgrade: the four-host allowlist would hold for the first request only.
// A redirect is followed only on the host the request started on: the
// credential in `forwarded` belongs to that host, and Go's client copies
// X-Api-Key to any target at all (Authorization it keeps across subdomains),
// so a redirect to another official host would hand one service's credential
// to another. Anything else is returned to the caller as the answer it is.
func checkRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= 5 {
		return errors.New("codar-proxy: too many redirects")
	}
	if req.URL.Scheme != "https" {
		return errors.New("codar-proxy: redirect leaves https")
	}
	// A Location that writes a user in its authority is no hop either: the
	// host comparison ignores userinfo, so "https://someone@vendor/…" would
	// pass every check below while the name means something else to a cookie
	// store or a credential helper. The JS fallback's hopOf refuses the same
	// shape (2026-11-27 review).
	if req.URL.User != nil {
		return errors.New("codar-proxy: redirect names a user")
	}
	// A Location that names the address the request was just sent to is not a hop
	// forward: the chain would ask that endpoint again, with the same credential,
	// until the length cap refused — five vendor requests for one answer, where the
	// JS fallback's hopOf stops at the first (the two roads decided a
	// self-referential redirect differently; 2026-12-31 review).
	if n := len(via); n > 0 && via[n-1].URL.String() == req.URL.String() {
		return errors.New("codar-proxy: redirect returns to the same address")
	}
	// The first request is checked portless (officialURL), and a redirect that
	// keeps the host name but not the port is a different service.
	if req.URL.Port() != "" {
		return errors.New("codar-proxy: redirect names a port")
	}
	host := strings.TrimSuffix(strings.ToLower(req.URL.Hostname()), ".")
	if !officialHosts[host] {
		return errors.New("codar-proxy: redirect leaves the official hosts")
	}
	if len(via) > 0 && host != strings.TrimSuffix(strings.ToLower(via[0].URL.Hostname()), ".") {
		return errors.New("codar-proxy: redirect changes host")
	}
	return nil
}

// readyInfo is what the ready file publishes: the listener's address, the
// proxy's own pid — which lets the host tell a live-but-wedged socket from a
// dead one, since a full accept queue answers ECONNREFUSED on macOS exactly as
// a dead socket does (measured 2026-11-23) — and, on TCP, the per-run header
// token. A test pins the shape: a renamed or missing pid would quietly turn
// the host's sweep into "keep everything", which is safe but never cleans.
// writeReady publishes data at path: written beside it and renamed, so a
// reader polling the path cannot open a half-written file (2026-11-29 review).
//
// The side file is created with O_EXCL rather than os.WriteFile, which opens
// with O_TRUNC and follows a symlink: a `.part` planted by another step of the
// same user received the nonce/pid/token JSON, and rename then published the
// symlink itself as the ready file, leaving that JSON in the planted target
// after the proxy exited (measured 2026-12-12). A stale `.part` of our own is
// the case that must still work, so EEXIST unlinks the name once and retries —
// removing a planted link, never the file it names.
// readyMu serialises the side-file write. publishReady (below) holds publishMu
// around its snapshot-and-write, but writeReady is the primitive that owns
// `<ready>.part`, and two concurrent calls — from publish's two paths, or from
// a caller of this function — share that one name: the first rename takes it
// away, and the second's rename answers ENOENT. The test
// TestWriteReadySerialisesConcurrentPublishes fires sixteen at once.
var readyMu sync.Mutex

// publishReady is one publish of the ready file: the nonce snapshot and the
// write are a single critical section. The late-stdin goroutine and the first
// publish at the end of startup both come through here, and a publish that
// started before a nonce arrived must not land after the one that carries it —
// the ready would lose its nonce and the parent would read its own child as
// "another start" (2026-12-19 review). The mutex lived in a closure in main()
// with no test that went red when it was removed; the parameters are what let
// TestPublishReadySerialisesSnapshotAndWrite interleave the two calls, and
// TestPublishReadySnapshotsInsideTheCriticalSection pin the snapshot to the
// section as well (a snapshot taken outside the lock could still read a nonce
// another publish had already superseded).
var publishMu sync.Mutex

func publishReady(path string, snapshot func() string, encode func(nonce string) []byte, write func(string, []byte) error) error {
	publishMu.Lock()
	defer publishMu.Unlock()
	return write(path, encode(snapshot()))
}

func writeReady(path string, data []byte) error {
	readyMu.Lock()
	defer readyMu.Unlock()
	tmp := path + ".part"
	open := func() (*os.File, error) {
		return os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o600)
	}
	f, err := open()
	if errors.Is(err, fs.ErrExist) {
		if rmErr := os.Remove(tmp); rmErr != nil {
			return rmErr
		}
		f, err = open()
	}
	if err != nil {
		return err
	}
	_, werr := f.Write(data)
	cerr := f.Close()
	if werr != nil || cerr != nil {
		_ = os.Remove(tmp)
		if werr != nil {
			return werr
		}
		return cerr
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

// nonceOf is which secret this start publishes: the line its parent wrote,
// and only when there is none, the environment. Split out from main so the
// rule can be asked directly — the test that "the environment is not a second
// way in" used to assert on readyInfo, which takes the nonce as a parameter and
// therefore passed whatever main did (2026-12-15 review).
func nonceOf(line string, getenv func(string) string) string {
	if line != "" {
		return line
	}
	return getenv("CODAR_PROXY_NONCE")
}

// lateNonce is the rule for a stdin line that arrives after the grace period
// has already published a ready: it replaces whatever the start held, the
// environment fallback included, and says whether the value changed so the
// caller republishes. The first cut wrote only when the slot was empty, so a
// stale inherited CODAR_PROXY_NONCE survived the line and the ready named a
// nonce this spawn could not recognise (2026-12-20 review). Split out so the
// rule is asked directly rather than only through a timed main().
func lateNonce(line, current string) (string, bool) {
	if line == "" {
		return current, false
	}
	return line, current != line
}

func readyInfo(network, addr string, pid int, token, nonce string) map[string]string {
	info := map[string]string{"transport": network, "address": addr, "pid": strconv.Itoa(pid)}
	// nonce echoes the handle the parent made for this spawn. A ready file
	// written by another process — a same-user one that watched the directory
	// appear — cannot know it, so the parent can tell its own child's answer
	// from a planted one (2026-11-28 review). Empty when a re-run of this
	// program was started by hand.
	if nonce != "" {
		info["nonce"] = nonce
	}
	// nsid marks the PID namespace the pid is numbered in. kill(pid, 0)
	// answers ESRCH only for the caller's own namespace, so a temp root
	// shared across containers (one uid) would let one host's sweep call
	// another namespace's live proxy dead. Where /proc shows the namespace
	// (Linux), the mark travels with the pid; where it does not (macOS,
	// Windows — no PID namespaces), there is nothing to mark and the pid
	// stands alone. A host that cannot match a mark keeps the directory.
	if ns := pidNamespaceID(); ns != "" {
		info["nsid"] = ns
	}
	if network == "tcp" {
		info["token"] = token
	}
	return info
}

// pidNamespaceID names this process's PID namespace the way the host reads it
// back ("pid:[4026531836]"), or "" where the OS shows no namespace files
// (everything but Linux). /proc/self/ns/pid is a magic symlink: its target is
// the name, and resolving the link itself would fail. The check is on the
// build's target OS, not a probe: a linux binary run where /proc is hidden
// answers "" too, and an unmarked ready is the ordinary case elsewhere.
func pidNamespaceID() string {
	if runtime.GOOS != "linux" {
		return ""
	}
	name, err := os.Readlink("/proc/self/ns/pid")
	if err != nil {
		return ""
	}
	return name
}

// proxyErrorText is the sentence a failed forward hands the plugin. A *url.Error
// opens with the whole address — scheme, host, path and query — and that
// sentence travels into the card, where the plugin's own query has no business
// (2026-12-05 review). The inner error says the same thing without it.
func proxyErrorText(err error) string {
	var uerr *url.Error
	text := err.Error()
	if errors.As(err, &uerr) && uerr.Err != nil {
		text = uerr.Err.Error()
	}
	// A quoted span in one of these sentences is whatever the wire said: the
	// Location header net/url could not parse, an address, a one-time code inside
	// a query. The rule that refused is the useful half; what it quoted belongs to
	// the vendor's wire and would land on a card in words the person cannot act on.
	// 2026-11-29 made the same call about a refused redirect's URL, and this is the
	// same text reaching the same place by another arm (2026-12-31 review).
	if i := strings.Index(text, "\""); i >= 0 {
		text = text[:i] + "…"
	}
	return text
}

// maxInFlight bounds the handlers running at once. The transport's own
// MaxConnsPerHost caps what leaves this process; nothing capped what arrives,
// and in unix mode the socket carries no token — so one local process that
// never reads its answer could hold a handler and an upstream slot until the
// deadline, and the plugin's own requests would queue behind it
// (2026-12-05 review). Over the bound the proxy refuses rather than queues.
const maxInFlight = 32

var inFlight = make(chan struct{}, maxInFlight)

func (f *forwarder) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	select {
	case inFlight <- struct{}{}:
		defer func() { <-inFlight }()
	default:
		http.Error(w, "codar-proxy: too many requests in flight", http.StatusServiceUnavailable)
		return
	}
	// Constant time: the token is the only thing between another local process
	// and the vendor's API on a shared machine, and a byte-by-byte comparison
	// would say how much of a guess was right.
	if f.token != "" && subtle.ConstantTimeCompare([]byte(r.Header.Get(tokenHeader)), []byte(f.token)) != 1 {
		http.Error(w, "codar-proxy: bad token", http.StatusForbidden)
		return
	}
	host := strings.TrimSuffix(strings.ToLower(requestHost(r)), ".")
	if !officialHosts[host] {
		http.Error(w, "codar-proxy: host not allowed", http.StatusForbidden)
		return
	}

	// The request lives as long as the plugin's connection does. A chat answer
	// is an event stream and may keep arriving for as long as the model keeps
	// talking, so a deadline on the whole exchange would cut a long answer in
	// half; what is bounded is silence. requestTimeout covers the wait for a
	// response head, and every byte after it pushes the same bound forward.
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	idle := time.AfterFunc(headTimeout, cancel)
	defer idle.Stop()

	// The URL is the sidecar's own shape: its provider client joins a request
	// path onto the base it was configured with (https://<host>), so net/http
	// writes Host as the name alone. Spelling the default port out here — as
	// https://<host>:443 — put `:443` in the Host header on every request,
	// which no official request carries. https already means 443.
	// The path is joined onto the base, so it has to be one. The asterisk
	// request-target (`GET *`, legal HTTP) parses to Path "*", and joining it
	// dialled `https://api.kuaipaper.com*` — a name that is not the host just
	// allow-listed, and one a resolver is free to answer differently
	// (2026-12-05 review, reproduced against the shipped binary: the request
	// reached a connection to a name outside officialHosts and surfaced as a
	// 502). Nothing the plugin sends looks like this, so it is refused rather
	// than repaired.
	path := r.URL.EscapedPath()
	if !strings.HasPrefix(path, "/") {
		http.Error(w, "codar-proxy: bad request target", http.StatusBadRequest)
		return
	}
	target := "https://" + host + path
	if r.URL.RawQuery != "" {
		target += "?" + r.URL.RawQuery
	}
	// Only the four verbs the plugin's own calls use. Everything else would be
	// forwarded with the user's Authorization attached, and this proxy is not a
	// general client for whoever reaches its socket (2026-11-29 review).
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodPost:
	default:
		http.Error(w, "codar-proxy: method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if r.Body != nil && r.Body != http.NoBody {
		// A body larger than any vendor call this plugin makes is not forwarded
		// in full: without a cap the relay runs until the watchdog or the client
		// gives up. 32 MiB is far above the largest answer the plugin reads.
		//
		// An empty body stays http.NoBody, and is handed to the outgoing request
		// as nil: wrapping NoBody in MaxBytesReader made Go's transport see a
		// non-nil zero-length body it could not measure and chunk-encode the
		// POST, where the desktop client sends Content-Length: 0 — the sidecar's
		// framing is the thing this proxy exists to reproduce (2026-12-20
		// review). A body that is absent is not a body to cap.
		r.Body = http.MaxBytesReader(w, r.Body, 32<<20)
	}
	var outBody io.Reader
	if r.Body != nil && r.Body != http.NoBody {
		outBody = r.Body
	}
	req, err := http.NewRequestWithContext(ctx, r.Method, target, outBody)
	if err != nil {
		http.Error(w, "codar-proxy: bad request", http.StatusBadGateway)
		return
	}
	if r.ContentLength >= 0 {
		req.ContentLength = r.ContentLength
	}
	// A Connection header on the request names further hop-by-hop fields
	// (RFC 7230 §6.1): they belong to this hop, whatever their names are, and
	// are not forwarded even when the name is on the list. The response side
	// is read the same way below.
	local := map[string]bool{}
	for _, line := range r.Header.Values("Connection") {
		for _, name := range strings.Split(line, ",") {
			if name = strings.TrimSpace(name); name != "" {
				local[http.CanonicalHeaderKey(name)] = true
			}
		}
	}
	for _, k := range forwarded {
		if local[http.CanonicalHeaderKey(k)] {
			continue
		}
		for _, v := range r.Header.Values(k) {
			req.Header.Add(k, v)
		}
	}

	resp, err := f.clientFor(host).Do(req)
	if err != nil {
		// Two ways this context can be done. The plugin's own connection may
		// be gone: nothing is listening, and the handler has nothing to say.
		// Or the head watchdog fired, and the plugin is still waiting — a
		// handler that returns without writing a head makes net/http answer
		// 200 with an empty body, which reads as an answered request rather
		// than the silence it was.
		if r.Context().Err() != nil {
			return
		}
		if ctx.Err() != nil {
			http.Error(w, "codar-proxy: no answer in time", http.StatusGatewayTimeout)
			return
		}
		// A rejected redirect comes back as (resp, err) with the body already
		// closed: its URL would carry the redirect target — and its query — into
		// the plugin's error text. The refusal is the answer, and the address
		// inside this proxy is not the plugin's to read (2026-11-29 review).
		if resp != nil {
			resp.Body.Close()
			http.Error(w, "codar-proxy: the vendor's redirect was refused", http.StatusBadGateway)
			return
		}
		// A body over the cap is this proxy refusing its own caller, not an
		// upstream failure: 502 with Go's internal text named the proxy's
		// reader instead of answering 413 (2026-12-20 review).
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			http.Error(w, "codar-proxy: request body too large", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "codar-proxy: "+proxyErrorText(err), http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	// The head is in hand, so the watchdog's job is done — here, not after
	// WriteHeader: a timer expiring between Do returning and that later Stop
	// cancelled the context under a body the vendor had already sent, turning
	// a complete answer into an aborted connection (2026-12-12 review).
	idle.Stop()

	// A Connection header names further hop-by-hop fields (RFC 7230 §6.1):
	// those travel with this hop only, whatever their names are.
	drop := map[string]bool{}
	for _, line := range resp.Header.Values("Connection") {
		for _, name := range strings.Split(line, ",") {
			if name = strings.TrimSpace(name); name != "" {
				drop[http.CanonicalHeaderKey(name)] = true
			}
		}
	}
	for k, vs := range resp.Header {
		if isHop(k) || drop[http.CanonicalHeaderKey(k)] {
			continue
		}
		for _, v := range vs {
			w.Header().Add(k, v)
		}
	}
	w.WriteHeader(resp.StatusCode)

	// A chat answer is an event stream: the host shows each piece as it
	// arrives, and a buffered copy would turn token-by-token into all at
	// once after the model finishes. Flush the head before the body, then
	// after every write, so each read leaves the moment it was read.
	flush := func() {
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
	}
	flush()
	// The head is here, so the wait is over. The plugin has its own silence
	// bound on the body (STREAM_IDLE_MS) and destroys the socket when it
	// passes, which cancels this request through r.Context; a second timer
	// here would have to guess the same number, and the one it had measured
	// the client's write instead (a slow reader looked like a dead vendor).
	if _, err := io.Copy(&flushingWriter{w: w, flush: flush}, resp.Body); err != nil {
		// The vendor stopped before it said it was done. Go's server would
		// still close a chunked body with its terminal chunk on the way out,
		// and the reader would take a cut answer for a complete one — a chat
		// stream would end mid-sentence with no error. Aborting the handler
		// closes the connection without that ending, which is the only way
		// left to say "this was truncated".
		panic(http.ErrAbortHandler)
	}
}

// flushingWriter flushes after each write, so a rewritten stream keeps the
// cadence the vendor sent it with.
type flushingWriter struct {
	w     io.Writer
	flush func()
}

func (f *flushingWriter) Write(p []byte) (int, error) {
	n, err := f.w.Write(p)
	f.flush()
	return n, err
}

// requestHost returns the host r names, without a port.
func requestHost(r *http.Request) string {
	host := r.Host
	if h, _, err := net.SplitHostPort(host); err == nil {
		return h
	}
	return strings.TrimSuffix(strings.TrimPrefix(host, "["), "]")
}

// hopHeaders are what a proxy must not forward (RFC 7230 §6.1).
var hopHeaders = []string{
	"Connection", "Proxy-Connection", "Keep-Alive", "Proxy-Authenticate",
	"Proxy-Authorization", "Te", "Trailer", "Transfer-Encoding", "Upgrade",
}

func isHop(k string) bool {
	for _, h := range hopHeaders {
		if strings.EqualFold(k, h) {
			return true
		}
	}
	return false
}
