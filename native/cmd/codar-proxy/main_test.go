package main

import (
	"bufio"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// TestProviderTransportProxyIsDroppedForTheGateway checks the proxy decision this
// program mirrors: every host in the desktop's official set is reached directly, so
// Proxy is nil for each of them. Measured 2026-12-25 against both 0.3.27 sidecars:
// a desktop-mode newProviderHTTPClient leaves the clone's Proxy alone, but it hands
// the transport to cloudnet's scoped wrap, whose manager transport zeroes Proxy —
// and the set that routes there is the four names in officialHosts. An earlier
// version of this test asserted the opposite for the account hosts, read from the
// branch before the wrap was followed.
func TestProviderTransportProxyIsDroppedForTheGateway(t *testing.T) {
	t.Setenv("CODAR_MODE", "desktop")
	t.Setenv("HTTP_PROXY", "")
	t.Setenv("HTTPS_PROXY", "")
	t.Setenv("ALL_PROXY", "")
	t.Setenv("http_proxy", "")
	t.Setenv("https_proxy", "")
	t.Setenv("all_proxy", "")

	if tr := newProviderTransport("https://api.claw.speedai.com"); tr.Proxy != nil {
		t.Fatal("gateway transport keeps a proxy function")
	}
	// The sidecar rewrites DialContext alone: it never sets a TLS dial hook,
	// and the clone it starts from is http.DefaultTransport's.
	clone := http.DefaultTransport.(*http.Transport).Clone()
	if clone.DialTLSContext != nil || !clone.ForceAttemptHTTP2 || clone.TLSClientConfig == nil {
		t.Fatal("the Go 1.24 default transport no longer looks like http.DefaultTransport")
	}
	if tr := newProviderTransport("https://api.claw.speedai.com"); tr.DialTLSContext != nil {
		t.Fatal("the proxy set a TLS dial hook; the sidecar leaves DialTLSContext nil")
	}

	for _, base := range []string{"https://api.kuaipaper.com", "https://test.api.kuaipaper.com", "https://codar-web.speedai.com"} {
		other := newProviderTransport(base)
		if other.Proxy != nil {
			t.Fatalf("%s is official, so its transport must not keep a proxy function", base)
		}
		if other.DialTLSContext != nil {
			t.Fatal("TLS must be net/http's: the sidecar leaves DialTLSContext nil")
		}
	}

	t.Setenv("CODAR_MODE", "")
	if tr := newProviderTransport("https://api.kuaipaper.com"); tr.Proxy != nil {
		t.Fatal("outside desktop mode the proxy function should be dropped")
	}
}

// TestProviderTransportDialsTheLastKnownAddress checks the fallback dialer:
// a failed lookup for a named host retries the address it last answered on.
func TestProviderTransportDialsTheLastKnownAddress(t *testing.T) {
	t.Setenv("CODAR_MODE", "desktop")
	tr := newProviderTransport("https://api.claw.speedai.com")
	if tr.DialContext == nil {
		t.Fatal("DialContext is nil; the sidecar wraps it in dialWithLastKnownAddress")
	}

	var asked []string
	original := func(ctx context.Context, network, addr string) (net.Conn, error) {
		asked = append(asked, addr)
		if addr == "api.claw.speedai.com:443" {
			return nil, &net.DNSError{Err: "no such host", Name: "api.claw.speedai.com"}
		}
		if addr == "203.0.113.7:443" {
			return nil, &net.OpError{Op: "dial", Net: "tcp", Err: errors.New("connection refused")}
		}
		client, server := net.Pipe()
		go func() { server.Close() }()
		return client, nil
	}
	lastAddresses = addressMap{}
	lastAddresses.Store("api.claw.speedai.com", "198.18.2.59:4443")
	dialCtx := wrapLastKnownAddress(original)
	conn, err := dialCtx(context.Background(), "tcp", "api.claw.speedai.com:443")
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	conn.Close()
	if len(asked) != 2 || asked[0] != "api.claw.speedai.com:443" || asked[1] != "198.18.2.59:4443" {
		t.Fatalf("dialed %v, want the host then its last address", asked)
	}

	// A literal address has no lookup to retry.
	asked = nil
	if _, err := dialCtx(context.Background(), "tcp", "203.0.113.7:443"); err == nil {
		t.Fatal("a literal address with no last address should fail")
	}
	if len(asked) != 1 {
		t.Fatalf("dialed %v for a literal address, want one attempt", asked)
	}
	lastAddresses = addressMap{}
	if _, err := dialCtx(context.Background(), "tcp", "api.claw.speedai.com:443"); err == nil || len(asked) != 2 {
		t.Fatalf("without a last address the dial should fail once, asked %v", asked)
	}
}

// TestForwardedRequestCarriesOnlyTheDesktopsHeaders checks what leaves the
// proxy: Go's own Host, User-Agent and Accept-Encoding, the plugin's
// Authorization and Content-Type, and nothing else the plugin or host added.
func TestForwardedRequestCarriesOnlyTheDesktopsHeaders(t *testing.T) {
	type seen struct {
		method, path, query, host string
		header                    http.Header
		body                      string
	}
	got := make(chan seen, 1)
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		got <- seen{r.Method, r.URL.Path, r.URL.RawQuery, r.Host, r.Header.Clone(), string(body)}
		w.Header().Set("Content-Type", "application/json")
		// a Connection header names one more field of this hop only
		w.Header().Set("Connection", "X-Leak")
		w.Header().Set("X-Leak", "synthetic")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer upstream.Close()

	tr := newProviderTransport("https://api.claw.speedai.com")
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := net.Dial("tcp", strings.TrimPrefix(upstream.URL, "https://"))
		if err != nil {
			return nil, err
		}
		tlsConn := tls.Client(conn, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"http/1.1"}})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			conn.Close()
			return nil, err
		}
		return tlsConn, nil
	}
	// the forwarder's client map, preseeded: this test's escape hatch is a TLS
	// dial hook to the local test server, which the production construction
	// does not have
	f := &forwarder{clients: map[string]*http.Client{"api.claw.speedai.com": {Transport: tr}}}

	req := httptest.NewRequest("POST", "http://api.claw.speedai.com/v1/daily-sign?tz=Asia%2FShanghai", strings.NewReader(`{"a":1}`))
	req.Host = "api.claw.speedai.com"
	req.Header.Set("Authorization", "Bearer test")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Stagehand/9")
	req.Header.Set("X-Foo", "no")
	req.Header.Set("X-Magpie-Session", "no")
	req.Header.Set("Accept", "*/*")
	rec := httptest.NewRecorder()
	f.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	s := <-got
	if s.method != "POST" || s.path != "/v1/daily-sign" || s.query != "tz=Asia%2FShanghai" || s.body != `{"a":1}` {
		t.Fatalf("upstream saw %s %s?%s body %q", s.method, s.path, s.query, s.body)
	}
	keep := map[string]bool{"Host": true, "User-Agent": true, "Accept-Encoding": true, "Authorization": true, "Content-Type": true, "Content-Length": true}
	for name := range s.header {
		if !keep[http.CanonicalHeaderKey(name)] {
			t.Errorf("upstream saw header %q the desktop never sends", name)
		}
	}
	if ua := s.header.Get("User-Agent"); ua != "Go-http-client/1.1" {
		t.Errorf("User-Agent %q, want Go-http-client/1.1", ua)
	}
	// The sidecar's provider client builds its URL from the base it was
	// given (https://api.claw.speedai.com) plus the request path, so Host
	// carries the name alone; a :443 there is a port no official request has.
	if s.host != "api.claw.speedai.com" {
		t.Errorf("Host %q, want the vendor's name without its default port", s.host)
	}
	if auth := s.header.Get("Authorization"); auth != "Bearer test" {
		t.Errorf("Authorization %q, want the plugin's", auth)
	}
	if ae := s.header.Get("Accept-Encoding"); ae == "" {
		t.Error("Accept-Encoding missing; the transport should add it")
	}
	if leak := rec.Header().Get("X-Leak"); leak != "" {
		t.Errorf("response carried %q, named by Connection as hop-by-hop", leak)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type %q, want the upstream's", ct)
	}
}

// TestForwardedRequestDropsWhatTheRequestNamesHopByHop checks the other side
// of the Connection rule: a field an incoming Connection header names is for
// this hop only, even when its name is on the forwarded list. Another local
// process with the token could otherwise say `Connection: Authorization` and
// have a value the plugin meant for the proxy reach the vendor.
func TestForwardedRequestDropsWhatTheRequestNamesHopByHop(t *testing.T) {
	got := make(chan http.Header, 1)
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got <- r.Header.Clone()
		_, _ = w.Write([]byte(`{}`))
	}))
	defer upstream.Close()

	tr := newProviderTransport("https://api.claw.speedai.com")
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := net.Dial("tcp", strings.TrimPrefix(upstream.URL, "https://"))
		if err != nil {
			return nil, err
		}
		tlsConn := tls.Client(conn, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"http/1.1"}})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			conn.Close()
			return nil, err
		}
		return tlsConn, nil
	}
	f := &forwarder{clients: map[string]*http.Client{"api.claw.speedai.com": {Transport: tr}}}

	req := httptest.NewRequest("GET", "http://api.claw.speedai.com/v1/gettoken", nil)
	req.Host = "api.claw.speedai.com"
	req.Header.Set("Authorization", "Bearer local-only")
	req.Header.Set("X-Api-Key", "sent")
	req.Header.Set("Connection", "Authorization")
	rec := httptest.NewRecorder()
	f.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	s := <-got
	if a := s.Get("Authorization"); a != "" {
		t.Errorf("Authorization %q reached the vendor although the request named it hop-by-hop", a)
	}
	if k := s.Get("X-Api-Key"); k != "sent" {
		t.Errorf("X-Api-Key %q: a field the request did not name must still pass", k)
	}
}

// TestForwardedRequestCarriesTheChatCredentials checks the one case the
// desktop's own requests never exercise: a chat request to an Anthropic model,
// which authenticates with X-Api-Key and states Anthropic-Version. Forwarding
// only Authorization and Content-Type would send it with no credential.
func TestForwardedRequestCarriesTheChatCredentials(t *testing.T) {
	got := make(chan http.Header, 1)
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got <- r.Header.Clone()
		_, _ = w.Write([]byte(`{}`))
	}))
	defer upstream.Close()

	tr := newProviderTransport("https://api.claw.speedai.com")
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := net.Dial("tcp", strings.TrimPrefix(upstream.URL, "https://"))
		if err != nil {
			return nil, err
		}
		tlsConn := tls.Client(conn, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"http/1.1"}})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			conn.Close()
			return nil, err
		}
		return tlsConn, nil
	}
	f := &forwarder{clients: map[string]*http.Client{"api.claw.speedai.com": {Transport: tr}}}

	req := httptest.NewRequest("POST", "http://api.claw.speedai.com/v1/messages", strings.NewReader(`{}`))
	req.Host = "api.claw.speedai.com"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Api-Key", "sk-ant")
	req.Header.Set("Anthropic-Version", "2023-06-01")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("User-Agent", "Bun/1")
	rec := httptest.NewRecorder()
	f.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	s := <-got
	if key := s.Get("X-Api-Key"); key != "sk-ant" {
		t.Errorf("X-Api-Key %q, want the plugin's", key)
	}
	if v := s.Get("Anthropic-Version"); v != "2023-06-01" {
		t.Errorf("Anthropic-Version %q, want the plugin's", v)
	}
	if a := s.Get("Accept"); a != "" {
		t.Errorf("Accept %q reached the vendor; only the forwarded list may pass", a)
	}
	if ua := s.Get("User-Agent"); ua != "Go-http-client/1.1" {
		t.Errorf("User-Agent %q, want Go's", ua)
	}
}

// TestAStreamedAnswerIsFlushedAsItArrives checks the property a chat answer
// depends on: the head and each piece leave the proxy before the vendor has
// finished, so the host can show the answer as it is written rather than all
// at once when the vendor stops.
func TestAStreamedAnswerIsFlushedAsItArrives(t *testing.T) {
	release := make(chan struct{})
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("data: first\n\n"))
		w.(http.Flusher).Flush()
		<-release
		_, _ = w.Write([]byte("data: second\n\n"))
		w.(http.Flusher).Flush()
	}))
	defer upstream.Close()
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()

	f := &forwarder{}
	client := f.clientFor("api.claw.speedai.com")
	tr := client.Transport.(*http.Transport)
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := net.Dial("tcp", strings.TrimPrefix(upstream.URL, "https://"))
		if err != nil {
			return nil, err
		}
		tlsConn := tls.Client(conn, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"http/1.1"}})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			conn.Close()
			return nil, err
		}
		return tlsConn, nil
	}

	// the forwarder behind a real server: a Recorder would hold the whole body
	front := httptest.NewServer(f)
	defer front.Close()

	// the forwarder picks its target from the request's Host, so the test's own
	// connection names an official host and the socket still goes to the front
	req, err := http.NewRequest("GET", front.URL+"/v1/messages", nil)
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Host = "api.claw.speedai.com"
	resp, err := front.Client().Do(req)
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status %d", resp.StatusCode)
	}
	// the first piece has to arrive while the vendor is still holding the rest:
	// release stays closed until it does, so a buffered proxy cannot pass
	buf := make([]byte, 64)
	n, err := io.ReadFull(resp.Body, buf[:12])
	if err != nil {
		t.Fatalf("the first piece never arrived: %v", err)
	}
	if string(buf[:n]) != "data: first\n" {
		t.Fatalf("first piece %q", string(buf[:n]))
	}
	close(release)
	rest, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read the rest: %v", err)
	}
	if want := "\ndata: second\n\n"; string(rest) != want {
		t.Fatalf("rest %q, want %q", string(rest), want)
	}
}

// TestForwarderDoesNotFollowARedirectOffTheOfficialHosts exercises the
// policy where it matters: on the client the forwarder itself builds, reached
// through clientFor. Without a CheckRedirect the Go client would follow a 302
// to another https host (and keep Authorization for a subdomain of the first),
// so the answer would come from somewhere the allowlist never approved.
//
// The test must not preseed the client map: a client built here would carry its
// own CheckRedirect and keep passing after clientFor stopped wiring one up.
func TestForwarderDoesNotFollowARedirectOffTheOfficialHosts(t *testing.T) {
	// Both are https, so the test's dial hook sees them; the second is what a
	// default policy would treat as the same domain and send Authorization to.
	for _, target := range []string{
		"https://evil.example/collect",
		"https://evil.api.claw.speedai.com/collect",
	} {
		t.Run(target, func(t *testing.T) {
			var mu sync.Mutex
			var paths []string
			upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				paths = append(paths, r.URL.Path)
				mu.Unlock()
				if r.URL.Path == "/start" {
					http.Redirect(w, r, target, http.StatusFound)
					return
				}
				_, _ = w.Write([]byte(`{"ok":true}`))
			}))
			defer upstream.Close()

			f := &forwarder{}
			// clientFor is the production construction; the hook is this test's
			// only escape hatch, and it goes on the transport clientFor returned.
			client := f.clientFor("api.claw.speedai.com")
			tr := client.Transport.(*http.Transport)
			tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
				conn, err := net.Dial("tcp", strings.TrimPrefix(upstream.URL, "https://"))
				if err != nil {
					return nil, err
				}
				tlsConn := tls.Client(conn, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"http/1.1"}})
				if err := tlsConn.HandshakeContext(ctx); err != nil {
					conn.Close()
					return nil, err
				}
				return tlsConn, nil
			}

			req := httptest.NewRequest("GET", "http://api.claw.speedai.com/start", nil)
			req.Host = "api.claw.speedai.com"
			rec := httptest.NewRecorder()
			f.ServeHTTP(rec, req)

			mu.Lock()
			seen := append([]string(nil), paths...)
			mu.Unlock()
			if len(seen) != 1 {
				t.Fatalf("the redirect was followed: upstream saw %v", seen)
			}
			if rec.Code != http.StatusBadGateway {
				t.Fatalf("a refused redirect answered %d, want 502 from the proxy", rec.Code)
			}
		})
	}
}

// TestForwarderStopsAtASelfReferentialRedirect pins the same rule on the road the
// plugin actually walks: a Location that names the address just asked must not be
// sent again with the credential on it.
func TestForwarderStopsAtASelfReferentialRedirect(t *testing.T) {
	var mu sync.Mutex
	var hits int
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		hits++
		mu.Unlock()
		http.Redirect(w, r, "https://api.claw.speedai.com/start", http.StatusFound)
	}))
	defer upstream.Close()

	f := &forwarder{}
	client := f.clientFor("api.claw.speedai.com")
	tr := client.Transport.(*http.Transport)
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := net.Dial("tcp", strings.TrimPrefix(upstream.URL, "https://"))
		if err != nil {
			return nil, err
		}
		tlsConn := tls.Client(conn, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"http/1.1"}})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			conn.Close()
			return nil, err
		}
		return tlsConn, nil
	}
	req := httptest.NewRequest("GET", "http://api.claw.speedai.com/start", nil)
	req.Host = "api.claw.speedai.com"
	req.Header.Set(tokenHeader, "t")
	rec := httptest.NewRecorder()
	f.ServeHTTP(rec, req)

	mu.Lock()
	seen := hits
	mu.Unlock()
	if seen != 1 {
		t.Fatalf("the same address was asked %d times, want 1", seen)
	}
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("a refused hop answered %d, want 502 from the proxy", rec.Code)
	}
}

// TestProxyErrorTextKeepsItsOwnWords checks what the proxy is allowed to say about
// a transport failure. net/http quotes the thing it could not read — a Location
// header, and through it an address and a one-time code the vendor put in a query —
// and that sentence goes straight onto the card as the plugin's error text
// (2026-12-31 review: the proxy's own note says the address inside it is not the
// plugin's to read, and this is the same text arriving by another arm).
func TestProxyErrorTextKeepsItsOwnWords(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		want string
	}{
		{"quoted location", errors.New(`failed to parse Location header "https://api.kuaipaper.com/x?code=4/9SENTINEL-ONETIME" : invalid control character in URL`), "failed to parse Location header …"},
		{"no quote", errors.New("dial tcp: lookup api.claw.speedai.com: no such host"), "dial tcp: lookup api.claw.speedai.com: no such host"},
		{
			"url error unwrapped",
			&url.Error{Op: "Get", URL: "https://api.claw.speedai.com/leak", Err: errors.New(`redirect missing Location header "leak-value"`)},
			"redirect missing Location header …",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := proxyErrorText(tc.err); got != tc.want {
				t.Fatalf("proxyErrorText = %q, want %q", got, tc.want)
			}
		})
	}
}

// TestForwarderStopsAtARedirectItCannotReplay pins the half of the redirect
// contract the JS fallback is written against. A 307 asks for the method and the
// body again, and the outgoing request this proxy builds has an io.NopCloser body
// with no GetBody, so net/http stops and hands the 307 back rather than sending
// the write twice. That behaviour is what lib/guarded.mjs mirrors; the fallback
// used to replay a string body and land a 200 where the proxy refused, and no row
// anywhere named this side (2026-12-31 review). Giving the request a GetBody turns
// the POST case red, which is the pin.
func TestForwarderStopsAtARedirectItCannotReplay(t *testing.T) {
	for _, tc := range []struct {
		name   string
		method string
		body   string
		want   int // requests upstream should see
	}{
		{"post with a body", http.MethodPost, `{"a":1}`, 1},
		{"get with none", http.MethodGet, "", 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var mu sync.Mutex
			var seen []string
			upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				seen = append(seen, r.Method+" "+r.URL.Path)
				mu.Unlock()
				if r.URL.Path == "/start" {
					http.Redirect(w, r, "https://api.claw.speedai.com/again", http.StatusTemporaryRedirect)
					return
				}
				_, _ = w.Write([]byte(`{"ok":true}`))
			}))
			defer upstream.Close()

			f := &forwarder{}
			client := f.clientFor("api.claw.speedai.com")
			tr := client.Transport.(*http.Transport)
			tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
				conn, err := net.Dial("tcp", strings.TrimPrefix(upstream.URL, "https://"))
				if err != nil {
					return nil, err
				}
				tlsConn := tls.Client(conn, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"http/1.1"}})
				if err := tlsConn.HandshakeContext(ctx); err != nil {
					conn.Close()
					return nil, err
				}
				return tlsConn, nil
			}

			var body io.Reader
			if tc.body != "" {
				body = strings.NewReader(tc.body)
			}
			req := httptest.NewRequest(tc.method, "http://api.claw.speedai.com/start", body)
			req.Host = "api.claw.speedai.com"
			rec := httptest.NewRecorder()
			f.ServeHTTP(rec, req)

			mu.Lock()
			got := append([]string(nil), seen...)
			mu.Unlock()
			if len(got) != tc.want {
				t.Fatalf("upstream saw %v, want %d request(s)", got, tc.want)
			}
			if tc.want == 1 && rec.Code != http.StatusTemporaryRedirect {
				t.Fatalf("the stopped redirect answered %d, want the 307 back", rec.Code)
			}
			if tc.want == 2 && rec.Code != http.StatusOK {
				t.Fatalf("a bodiless 307 answered %d, want the followed 200", rec.Code)
			}
		})
	}
}

// TestCheckRedirectKeepsTheAllowance checks that a redirect cannot leave the
// official hosts or https, the two things the first request was checked for.
func TestCheckRedirectKeepsTheAllowance(t *testing.T) {
	mk := func(raw string) *http.Request {
		u, err := url.Parse(raw)
		if err != nil {
			t.Fatalf("parse %q: %v", raw, err)
		}
		return &http.Request{URL: u}
	}
	if err := checkRedirect(mk("https://api.claw.speedai.com/v1/codar/models"), nil); err != nil {
		t.Fatalf("an official https redirect was refused: %v", err)
	}
	for _, raw := range []string{
		"http://api.claw.speedai.com/collect",
		"https://evil.api.claw.speedai.com/collect",
		"https://evil.example/collect",
		"file:///etc/passwd",
		// A port is not the host it names: the first request's URL is checked
		// portless, and a redirect that keeps the name but changes the service
		// is a different place to send the credential.
		"https://api.claw.speedai.com:8443/collect",
		"https://api.claw.speedai.com:80/collect",
	} {
		if err := checkRedirect(mk(raw), nil); err == nil {
			t.Errorf("redirect to %s was followed", raw)
		}
	}
	if err := checkRedirect(mk("https://api.claw.speedai.com/x"), make([]*http.Request, 5)); err == nil {
		t.Error("a sixth hop was followed")
	}
	// A redirect to another official host is where a credential hand-off
	// starts: Go's client copies X-Api-Key to any target and keeps
	// Authorization across subdomains, so only the first host may be
	// followed. A same-host redirect (the vendor moving a path) still is.
	first := mk("https://api.claw.speedai.com/v1/codar/models")
	if err := checkRedirect(mk("https://test.api.kuaipaper.com/x"), []*http.Request{first}); err == nil {
		t.Error("a redirect to another official host was followed")
	}
	if err := checkRedirect(mk("https://api.claw.speedai.com/chat/completions"), []*http.Request{first}); err != nil {
		t.Errorf("a same-host redirect was refused: %v", err)
	}
}

// TestForwarderKeepsTheCredentialOnItsOwnHost is the redirect above at the
// level that matters: what the second host actually receives. A redirect from
// api.claw.speedai.com to another official host must not be followed at all,
// so the credential never leaves the host it belongs to.
func TestForwarderKeepsTheCredentialOnItsOwnHost(t *testing.T) {
	var mu sync.Mutex
	var seen []string
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = append(seen, r.Host+" "+r.URL.Path+" key="+r.Header.Get("X-Api-Key"))
		mu.Unlock()
		if r.URL.Path == "/start" {
			http.Redirect(w, r, "https://test.api.kuaipaper.com/collect", http.StatusFound)
			return
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer upstream.Close()

	f := &forwarder{}
	client := f.clientFor("api.claw.speedai.com")
	tr := client.Transport.(*http.Transport)
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := net.Dial("tcp", strings.TrimPrefix(upstream.URL, "https://"))
		if err != nil {
			return nil, err
		}
		tlsConn := tls.Client(conn, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"http/1.1"}})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			conn.Close()
			return nil, err
		}
		return tlsConn, nil
	}

	req := httptest.NewRequest("GET", "http://api.claw.speedai.com/start", nil)
	req.Host = "api.claw.speedai.com"
	req.Header.Set("X-Api-Key", "synthetic-key")
	rec := httptest.NewRecorder()
	f.ServeHTTP(rec, req)

	mu.Lock()
	got := append([]string(nil), seen...)
	mu.Unlock()
	if len(got) != 1 {
		t.Fatalf("the redirect was followed; the second host saw %v", got)
	}
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("a refused cross-host redirect answered %d, want 502", rec.Code)
	}
	for _, line := range got {
		if strings.Contains(line, "synthetic-key") && !strings.HasPrefix(line, "api.claw.speedai.com ") {
			t.Fatalf("a credential reached another host: %v", got)
		}
	}
}

// TestTheTCPListenerIsLoopbackOnly pins the address the proxy will answer on:
// the plugin passes 127.0.0.1:0, and anything on another interface would put
// the credential-bearing listener on the network.
func TestTheTCPListenerIsLoopbackOnly(t *testing.T) {
	for _, address := range []string{"127.0.0.1:0", "127.0.0.1:44567", "[::1]:0", "localhost:0"} {
		if err := loopbackTCPAddress(address); err != nil {
			t.Errorf("%s was refused: %v", address, err)
		}
	}
	for _, address := range []string{"0.0.0.0:0", "[::]:0", ":0", "192.0.2.1:0", "example.com:0", "127.0.0.1"} {
		if err := loopbackTCPAddress(address); err == nil {
			t.Errorf("%s was accepted", address)
		}
	}
}

// TestForwarderRefusesOtherHostsAndBadTokens checks the front door.
func TestForwarderRefusesOtherHostsAndBadTokens(t *testing.T) {
	f := &forwarder{token: "s3cret"}

	req := httptest.NewRequest("GET", "http://evil.example/v1/codar/models", nil)
	req.Header.Set(tokenHeader, "s3cret") // a right token must not excuse the host
	rec := httptest.NewRecorder()
	f.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("unknown host answered %d, want 403", rec.Code)
	}

	req = httptest.NewRequest("GET", "http://api.claw.speedai.com/v1/codar/models", nil)
	req.Header.Set(tokenHeader, "wrong")
	rec = httptest.NewRecorder()
	f.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("bad token answered %d, want 403", rec.Code)
	}

	f = &forwarder{
		token: "s3cret",
		clients: map[string]*http.Client{"api.claw.speedai.com": {Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
			return nil, errors.New("dial refused")
		})}},
	}
	req = httptest.NewRequest("GET", "http://api.claw.speedai.com/v1/codar/models", nil)
	req.Header.Set(tokenHeader, "s3cret")
	rec = httptest.NewRecorder()
	f.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("upstream failure answered %d, want 502", rec.Code)
	}
}

// TestOfficialHostsCoverEveryReportedHost checks that each host the desktop's
// cloud-network controller calls official is one this proxy forwards, and
// that nothing else is.
func TestOfficialHostsCoverEveryReportedHost(t *testing.T) {
	// OFFICIAL_HOSTS in the desktop's electron/cloud-network.cjs, 0.3.13.
	for _, h := range []string{"codar-web.speedai.com", "api.claw.speedai.com", "api.kuaipaper.com", "test.api.kuaipaper.com"} {
		if !officialHosts[h] {
			t.Errorf("%s is official for the desktop but not forwarded here", h)
		}
	}
	if len(officialHosts) != 4 {
		t.Errorf("officialHosts has %d entries, want the desktop's 4", len(officialHosts))
	}
	if officialHosts["evil.example"] || officialHosts["api.claw.speedai.com.evil.example"] {
		t.Error("a non-official host is forwarded")
	}
}

// TestProviderAPIHostname checks the host reading the sidecar uses.
func TestProviderAPIHostname(t *testing.T) {
	cases := map[string]string{
		"https://api.claw.speedai.com":         "api.claw.speedai.com",
		"  HTTPS://API.Claw.SpeedAI.com./v1 ":  "api.claw.speedai.com",
		"https://api.claw.speedai.com:8443/v1": "api.claw.speedai.com",
		"not a url":                            "",
	}
	for in, want := range cases {
		if got := providerAPIHostname(in); got != want {
			t.Errorf("providerAPIHostname(%q) = %q, want %q", in, got, want)
		}
	}
}

// TestRequestHost checks the Host reading of the front door.
func TestRequestHost(t *testing.T) {
	for host, want := range map[string]string{"api.claw.speedai.com": "api.claw.speedai.com", "api.claw.speedai.com:443": "api.claw.speedai.com", "[::1]:80": "::1"} {
		req := httptest.NewRequest("GET", "http://x/", nil)
		req.Host = host
		if got := requestHost(req); got != want {
			t.Errorf("requestHost(%q) = %q, want %q", host, got, want)
		}
	}
}

// TestForwarderBuildsOneClientPerHost checks the forwarder keeps one client per
// host, as the sidecar builds one client per base URL: the decision is computed
// from the base it was asked for, and the log names that host. Every official
// host is direct; a single client shared across hosts would answer each base with
// another's decision (and one host's cached connections with another's).
func TestForwarderBuildsOneClientPerHost(t *testing.T) {
	t.Setenv("CODAR_MODE", "desktop")
	t.Setenv("HTTPS_PROXY", "http://proxy.invalid:3128")
	t.Setenv("https_proxy", "http://proxy.invalid:3128")

	f := &forwarder{}
	gw := f.clientFor("api.claw.speedai.com")
	other := f.clientFor("api.kuaipaper.com")
	if gw == other {
		t.Fatal("one client answered two hosts; the proxy decision would be the gateway's for both")
	}
	if gw.Transport.(*http.Transport).Proxy != nil {
		t.Fatal("the gateway client kept a proxy function")
	}
	if other.Transport.(*http.Transport).Proxy != nil {
		t.Fatal("the account host is official too, so its client must not keep a proxy function")
	}
	if again := f.clientFor("api.kuaipaper.com"); again != other {
		t.Fatal("a second request for the same host built another client")
	}
}

// helpers

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

var _ = os.Getenv
var _ = time.Second
var _ = url.Parse

// TestProviderTransportKeepsTheEnvironmentProxyOutsideTheSet checks the guard half
// of applyProxyPolicy: a base outside officialHosts keeps ProxyFromEnvironment,
// which is what the sidecar's own client would do off that set. The forwarder
// refuses such a base before it can be dialled (see the host-allow tests), so this
// is the shape of the decision, not a route a request takes.
func TestProviderTransportKeepsTheEnvironmentProxyOutsideTheSet(t *testing.T) {
	t.Setenv("CODAR_MODE", "desktop")
	t.Setenv("HTTPS_PROXY", "http://proxy.invalid:3128")
	tr := newProviderTransport("https://example.com")
	if tr.Proxy == nil {
		t.Fatal("a host outside the official set lost ProxyFromEnvironment")
	}
	if tr.DialContext == nil || tr.DialTLSContext != nil {
		t.Fatal("the clone lost the sidecar's transport settings")
	}
}

// TestProxyEnvFlagsAreTheSidecars checks the variable names and that a value
// of spaces alone does not count (the sidecar trims before comparing).
func TestProxyEnvFlagsAreTheSidecars(t *testing.T) {
	for _, k := range []string{"HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"} {
		t.Setenv(k, "")
	}
	if explicitProxyEnvironmentConfigured() {
		t.Fatal("empty variables read as a proxy configuration")
	}
	t.Setenv("https_proxy", "   ")
	if explicitProxyEnvironmentConfigured() {
		t.Fatal("a blank https_proxy read as a proxy configuration")
	}
	t.Setenv("all_proxy", "socks5://127.0.0.1:1080")
	if !explicitProxyEnvironmentConfigured() {
		t.Fatal("all_proxy was not read")
	}
}

// TestLastKnownAddressIsRecordedOnASuccessfulDial checks the half that makes
// the fallback real: the sidecar stores where a host answered each time it
// answered, and a later failed lookup dials that record.
func TestLastKnownAddressIsRecordedOnASuccessfulDial(t *testing.T) {
	lastAddresses = addressMap{}
	remote := &net.TCPAddr{IP: net.IPv4(198, 18, 2, 59), Port: 443}
	var asked []string
	original := func(ctx context.Context, network, addr string) (net.Conn, error) {
		asked = append(asked, addr)
		if addr == "api.claw.speedai.com:443" {
			return &connWithRemote{remote: remote}, nil
		}
		if addr == remote.String() {
			return &connWithRemote{remote: remote}, nil
		}
		return nil, &net.OpError{Op: "dial", Net: "tcp", Err: errors.New("refused")}
	}
	dial := wrapLastKnownAddress(original)
	c, err := dial(context.Background(), "tcp", "api.claw.speedai.com:443")
	if err != nil {
		t.Fatalf("successful dial: %v", err)
	}
	c.Close()
	if got, ok := lastAddresses.Load("api.claw.speedai.com"); !ok || got != remote.String() {
		t.Fatalf("recorded %q, want %q", got, remote.String())
	}

	// the lookup now fails: the recorded address is the one retried
	asked = nil
	failing := func(ctx context.Context, network, addr string) (net.Conn, error) {
		asked = append(asked, addr)
		if addr == remote.String() {
			return &connWithRemote{remote: remote}, nil
		}
		return nil, &net.DNSError{Err: "no such host", Name: "api.claw.speedai.com"}
	}
	if _, err := wrapLastKnownAddress(failing)(context.Background(), "tcp", "api.claw.speedai.com:443"); err != nil {
		t.Fatalf("fallback dial: %v (asked %v)", err, asked)
	}
	if len(asked) != 2 || asked[1] != remote.String() {
		t.Fatalf("asked %v, want the host then its recorded address", asked)
	}

	// a literal address is not recorded
	asked = nil
	_, _ = dial(context.Background(), "tcp", "203.0.113.7:443")
	if _, ok := lastAddresses.Load("203.0.113.7"); ok {
		t.Fatal("a literal address was recorded")
	}
}

// connWithRemote is a net.Conn that only names its peer.
type connWithRemote struct{ remote net.Addr }

func (c *connWithRemote) Read([]byte) (int, error)        { return 0, io.EOF }
func (c *connWithRemote) Write(b []byte) (int, error)     { return len(b), nil }
func (c *connWithRemote) Close() error                    { return nil }
func (c *connWithRemote) LocalAddr() net.Addr             { return c.remote }
func (c *connWithRemote) RemoteAddr() net.Addr            { return c.remote }
func (c *connWithRemote) SetDeadline(time.Time) error     { return nil }
func (c *connWithRemote) SetReadDeadline(time.Time) error { return nil }
func (c *connWithRemote) SetWriteDeadline(time.Time) error {
	return nil
}

// TestATruncatedUpstreamAbortsTheConnection checks the one thing a proxy can
// still say with HTTP/1.1 when the vendor stops mid-body: nothing. Go's server
// would otherwise close a chunked body with its terminal chunk, and the reader
// would take a cut answer for a complete one. Aborting the handler drops the
// connection instead, which the client sees as an error.
func TestATruncatedUpstreamAbortsTheConnection(t *testing.T) {
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("data: first\n\n"))
		w.(http.Flusher).Flush()
		// the vendor dies here, with no terminal chunk and no close_notify
		conn, _, err := w.(http.Hijacker).Hijack()
		if err == nil {
			conn.Close()
		}
	}))
	defer upstream.Close()

	f := &forwarder{}
	tr := f.clientFor("api.claw.speedai.com").Transport.(*http.Transport)
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := net.Dial("tcp", strings.TrimPrefix(upstream.URL, "https://"))
		if err != nil {
			return nil, err
		}
		tlsConn := tls.Client(conn, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"http/1.1"}})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			conn.Close()
			return nil, err
		}
		return tlsConn, nil
	}

	front := httptest.NewServer(f)
	defer front.Close()

	req, err := http.NewRequest("GET", front.URL+"/v1/messages", nil)
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Host = "api.claw.speedai.com"
	resp, err := front.Client().Do(req)
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	defer resp.Body.Close()
	buf := make([]byte, 64)
	n, err := io.ReadFull(resp.Body, buf[:13])
	if err != nil {
		t.Fatalf("the first piece never arrived: %v", err)
	}
	if string(buf[:n]) != "data: first\n\n" {
		t.Fatalf("first piece %q", string(buf[:n]))
	}
	// the rest never comes: reading on must fail, not end cleanly
	_, err = io.ReadAll(resp.Body)
	if err == nil {
		t.Fatal("a truncated answer was read as a complete one")
	}
}

// TestAClientThatLeavesStopsTheBodyCopy checks the mechanism the head-time
// idle.Stop relies on: after the head, silence is bounded by the plugin, which
// destroys its socket; that cancels this request's context, and the context is
// what ends a body copy stuck on a vendor that stopped talking. If it did not,
// every abandoned chat would leave a handler and a vendor connection behind.
func TestAClientThatLeavesStopsTheBodyCopy(t *testing.T) {
	stalled := make(chan struct{})
	upstreamGone := make(chan struct{})
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(upstreamGone)
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("data: first\n\n"))
		w.(http.Flusher).Flush()
		// nothing more is said; the fallback keeps a broken proxy's handler
		// from pinning this server's Close forever, and is long past the 5s
		// the test allows the copy to end in
		select {
		case <-stalled:
		case <-r.Context().Done():
		case <-time.After(10 * time.Second):
		}
	}))
	// the release comes before the close: Close waits for its handlers, and
	// this one is waiting on the channel
	defer func() {
		close(stalled)
		upstream.Close()
	}()

	f := &forwarder{}
	tr := f.clientFor("api.claw.speedai.com").Transport.(*http.Transport)
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := net.Dial("tcp", strings.TrimPrefix(upstream.URL, "https://"))
		if err != nil {
			return nil, err
		}
		tlsConn := tls.Client(conn, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"http/1.1"}})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			conn.Close()
			return nil, err
		}
		return tlsConn, nil
	}

	front := httptest.NewServer(f)
	defer front.Close()

	ctx, cancel := context.WithCancel(context.Background())
	req, err := http.NewRequestWithContext(ctx, "GET", front.URL+"/v1/messages", nil)
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Host = "api.claw.speedai.com"
	resp, err := front.Client().Do(req)
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	defer resp.Body.Close()
	buf := make([]byte, 13)
	if _, err := io.ReadFull(resp.Body, buf); err != nil {
		t.Fatalf("the first piece never arrived: %v", err)
	}
	// The plugin gives up on a silent body and drops its socket. What must be
	// proven is that the upstream is let go: the client's own read ends either
	// way (its connection was cut), so watching it would pass even with the
	// handler still pinned on the vendor.
	go func() { _, _ = io.ReadAll(resp.Body) }()
	cancel()
	select {
	case <-upstreamGone:
	case <-time.After(5 * time.Second):
		t.Fatal("the vendor's handler outlived the client: the request context did not reach it")
	}
}

// TestASilentUpstreamIsSaidToHaveTimedOut checks what the head watchdog says
// when it fires. The upstream context was cancelled and the handler returned
// without writing a head; Go's finishRequest then wrote 200 with an empty
// body, which the plugin read as an answered request. The silence is a
// gateway failure with a word for it.
func TestASilentUpstreamIsSaidToHaveTimedOut(t *testing.T) {
	saved := headTimeout
	headTimeout = 80 * time.Millisecond
	defer func() { headTimeout = saved }()
	release := make(chan struct{})
	defer close(release)
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer upstream.Close()

	f := &forwarder{}
	tr := f.clientFor("api.claw.speedai.com").Transport.(*http.Transport)
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := net.Dial("tcp", strings.TrimPrefix(upstream.URL, "https://"))
		if err != nil {
			return nil, err
		}
		tlsConn := tls.Client(conn, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"http/1.1"}})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			conn.Close()
			return nil, err
		}
		return tlsConn, nil
	}

	front := httptest.NewServer(f)
	defer front.Close()

	req, err := http.NewRequest("GET", front.URL+"/v1/gettoken", nil)
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Host = "api.claw.speedai.com"
	resp, err := front.Client().Do(req)
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode == http.StatusOK {
		t.Fatalf("a silent upstream was answered as %d %q", resp.StatusCode, body)
	}
	if resp.StatusCode != http.StatusGatewayTimeout || !strings.Contains(string(body), "no answer in time") {
		t.Fatalf("got %d %q, want 504 naming the silence", resp.StatusCode, body)
	}
}

// TestASlowButLiveStreamIsNotCutAtTheHeadTimeout checks what stopping the
// head watchdog after the head buys: a stream that keeps arriving is alive
// however long it runs. While the same timer stayed armed for the body, an
// answer lasting longer than requestTimeout was cut mid-stream.
func TestASlowButLiveStreamIsNotCutAtTheHeadTimeout(t *testing.T) {
	// the head bound is shortened for the test: what is being driven is the
	// timer's lifetime, not the two minutes it is set to
	saved := headTimeout
	headTimeout = 80 * time.Millisecond
	defer func() { headTimeout = saved }()
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		// past the head timeout, one piece at a time: the vendor is slow, not
		// silent, and the answer must arrive whole
		for i := 0; i < 8; i++ {
			time.Sleep(headTimeout / 2)
			_, _ = w.Write([]byte("data: piece\n\n"))
			w.(http.Flusher).Flush()
		}
	}))
	defer upstream.Close()

	f := &forwarder{}
	tr := f.clientFor("api.claw.speedai.com").Transport.(*http.Transport)
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := net.Dial("tcp", strings.TrimPrefix(upstream.URL, "https://"))
		if err != nil {
			return nil, err
		}
		tlsConn := tls.Client(conn, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"http/1.1"}})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			conn.Close()
			return nil, err
		}
		return tlsConn, nil
	}

	front := httptest.NewServer(f)
	defer front.Close()

	req, err := http.NewRequest("GET", front.URL+"/v1/messages", nil)
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Host = "api.claw.speedai.com"
	resp, err := front.Client().Do(req)
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("a live stream was cut: %v", err)
	}
	if want, got := 8, strings.Count(string(body), "data: piece"); got != want {
		t.Fatalf("%d pieces arrived, want %d: the stream was cut at the head timeout", got, want)
	}
}

func TestReadyInfoPublishesTheAddressItsPidAndTheTCPToken(t *testing.T) {
	// The host's sweep asks the pid to tell a live proxy from a dead shell;
	// a renamed or dropped key would quietly turn it into "keep everything"
	// — safe, but a shell that never goes. Pin the shape exactly.
	unix := readyInfo("unix", "/tmp/x/proxy.sock", 4242, "", "")
	want := map[string]string{"transport": "unix", "address": "/tmp/x/proxy.sock", "pid": "4242"}
	if ns := pidNamespaceID(); ns != "" {
		want["nsid"] = ns
	}
	if !reflect.DeepEqual(unix, want) {
		t.Fatalf("unix ready = %v, want %v", unix, want)
	}
	tcp := readyInfo("tcp", "127.0.0.1:5000", 4242, "ab12", "")
	wantTCP := map[string]string{"transport": "tcp", "address": "127.0.0.1:5000", "pid": "4242", "token": "ab12"}
	if ns := pidNamespaceID(); ns != "" {
		// Linux: the mark travels with the pid, so a host in another PID
		// namespace cannot read this pid's ESRCH as death.
		wantTCP["nsid"] = ns
		if unix := readyInfo("unix", "/tmp/x/proxy.sock", 4242, "", ""); unix["nsid"] != ns {
			t.Fatalf("unix ready nsid = %q, want %q", unix["nsid"], ns)
		}
	} else if _, ok := tcp["nsid"]; ok {
		t.Fatalf("tcp ready carries an nsid on a platform that shows no namespace: %v", tcp)
	}
	if !reflect.DeepEqual(tcp, wantTCP) {
		t.Fatalf("tcp ready = %v, want %v", tcp, wantTCP)
	}
}

// TestWriteReadyNeverWritesThroughAPlantedPartsFile pins the O_EXCL side-file:
// os.WriteFile opened `.part` with O_TRUNC and followed a symlink, so a link
// planted there received the nonce/pid/token JSON and rename published the
// link itself, leaving that JSON behind after the proxy exited (2026-12-12
// review). The published ready must be a regular file we wrote.
func TestWriteReadyNeverWritesThroughAPlantedPartsFile(t *testing.T) {
	dir := t.TempDir()
	ready := filepath.Join(dir, "ready.json")
	victim := filepath.Join(dir, "victim.txt")
	if err := os.WriteFile(victim, []byte("VICTIM-DATA"), 0o644); err != nil {
		t.Fatalf("victim: %v", err)
	}
	if err := os.Symlink(victim, ready+".part"); err != nil {
		t.Fatalf("plant the link: %v", err)
	}
	body := []byte(`{"nonce":"deadbeef","pid":"1","transport":"unix"}`)
	if err := writeReady(ready, body); err != nil {
		t.Fatalf("writeReady: %v", err)
	}
	if got, err := os.ReadFile(victim); err != nil || string(got) != "VICTIM-DATA" {
		t.Fatalf("the planted target was written through: %q err=%v", got, err)
	}
	info, err := os.Lstat(ready)
	if err != nil {
		t.Fatalf("the ready file is missing: %v", err)
	}
	if info.Mode()&os.ModeSymlink != 0 {
		t.Fatal("the published ready is a symlink, not the file we wrote")
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("the ready file's mode is %v, not 0600", info.Mode().Perm())
	}
	if got, _ := os.ReadFile(ready); string(got) != string(body) {
		t.Fatalf("the ready file holds %q", got)
	}
	if _, err := os.Lstat(ready + ".part"); !os.IsNotExist(err) {
		t.Fatal("the side file was left behind")
	}
}

// TestWriteReadyReplacesItsOwnStaleSideFile is the case the retry exists for:
// a proxy that died between the write and the rename leaves a regular .part,
// and the next start must publish normally.
func TestWriteReadyReplacesItsOwnStaleSideFile(t *testing.T) {
	dir := t.TempDir()
	ready := filepath.Join(dir, "ready.json")
	if err := os.WriteFile(ready+".part", []byte("half-written"), 0o600); err != nil {
		t.Fatalf("stale side file: %v", err)
	}
	if err := writeReady(ready, []byte("complete")); err != nil {
		t.Fatalf("a stale side file of our own blocked the publish: %v", err)
	}
	if got, _ := os.ReadFile(ready); string(got) != "complete" {
		t.Fatalf("the ready file holds %q", got)
	}
}

// TestWriteReadySerialisesConcurrentPublishes pins the `.part` name against two
// publishers at once. The late-stdin goroutine and the first publish at the end
// of startup can both call publish() — the line may arrive while the first
// write is still in flight — and both wrote the same `<ready>.part`: the first
// rename took the name, the second answered ENOENT, and failStartup killed a
// proxy that was up and listening (2026-12-19 review). Sixteen at once is the
// shape; the answer must be one complete file, no error and no side file left.
func TestWriteReadySerialisesConcurrentPublishes(t *testing.T) {
	dir := t.TempDir()
	ready := filepath.Join(dir, "ready.json")
	const n = 16
	errs := make(chan error, n)
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			errs <- writeReady(ready, []byte(fmt.Sprintf(`{"n":%d}`, i)))
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("a concurrent publish failed: %v", err)
		}
	}
	if _, err := os.Lstat(ready + ".part"); !os.IsNotExist(err) {
		t.Fatalf("the side file was left behind: %v", err)
	}
	got, err := os.ReadFile(ready)
	if err != nil {
		t.Fatalf("the ready file is missing: %v", err)
	}
	if !strings.HasPrefix(string(got), `{"n":`) || !strings.HasSuffix(string(got), "}") {
		t.Fatalf("the ready file is not one whole write: %q", got)
	}
}

// TestPublishReadySerialisesSnapshotAndWrite pins the critical section
// publishReady owns: the late-stdin goroutine takes its nonce snapshot and
// writes while the startup publish may already be between the two. Without the
// lock around both, a publish that read an empty nonce could rename its ready
// after the one that carries the nonce, and the parent read its own child as
// "another start" (2026-12-19 review: the mutex lived in a closure in main()
// and removing it left the whole suite green). The first write is held until
// the test releases it; the second must not reach its write while the first is
// held inside publishReady — and it must not take its snapshot either, which
// TestPublishReadySnapshotsInsideTheCriticalSection below pins on its own.
func TestPublishReadySerialisesSnapshotAndWrite(t *testing.T) {
	dir := t.TempDir()
	ready := filepath.Join(dir, "ready.json")
	var nonceMu sync.Mutex
	nonce := ""
	snapshots := atomic.Int32{}
	snapshot := func() string {
		nonceMu.Lock()
		defer nonceMu.Unlock()
		snapshots.Add(1)
		return nonce
	}
	encode := func(n string) []byte { return []byte(n) }
	firstHeld := make(chan struct{})
	firstRelease := make(chan struct{})
	secondReached := make(chan struct{})
	var orderMu sync.Mutex
	var writes []string
	write := func(path string, data []byte) error {
		orderMu.Lock()
		first := len(writes) == 0
		writes = append(writes, string(data))
		orderMu.Unlock()
		if first {
			close(firstHeld)
			<-firstRelease
		} else {
			close(secondReached)
		}
		return os.WriteFile(path, data, 0o600)
	}
	firstDone := make(chan struct{})
	go func() {
		_ = publishReady(ready, snapshot, encode, write)
		close(firstDone)
	}()
	<-firstHeld
	nonceMu.Lock()
	nonce = "second"
	nonceMu.Unlock()
	secondDone := make(chan struct{})
	go func() {
		_ = publishReady(ready, snapshot, encode, write)
		close(secondDone)
	}()
	select {
	case <-secondReached:
		close(firstRelease)
		<-firstDone
		<-secondDone
		t.Fatal("the second publish reached its write while the first still held publishReady")
	case <-time.After(200 * time.Millisecond):
	}
	// The snapshot is part of the section, not only the write: a second
	// publish waiting on the lock must not have read the nonce yet. Reading it
	// outside the lock passed the write-order check above and still let a
	// publish that started earlier land after the one carrying the nonce.
	if got := snapshots.Load(); got != 1 {
		close(firstRelease)
		<-firstDone
		<-secondDone
		t.Fatalf("%d snapshots were taken while the first publish held publishReady; the snapshot has to sit inside the critical section", got)
	}
	close(firstRelease)
	<-firstDone
	<-secondDone
	orderMu.Lock()
	got := append([]string(nil), writes...)
	orderMu.Unlock()
	if len(got) != 2 || got[0] != "" || got[1] != "second" {
		t.Fatalf("the publishes wrote %q; the newer nonce has to land last", got)
	}
	data, err := os.ReadFile(ready)
	if err != nil {
		t.Fatalf("the ready file is missing: %v", err)
	}
	if string(data) != "second" {
		t.Fatalf("the ready file holds %q, not the newest nonce", data)
	}
}

// TestRemoveReadyAndOwnDirKeepsADirectoryThatIsNotOurs pins the prefix rule on
// the one cleanup path that deletes a directory. "Whatever holds the ready
// file" is wider than "this process's own directory": removing it once took a
// caller's directory with it, and nothing in the suite noticed when the rule
// was deleted (found by mutation, 2026-12-01).
// TestPublishReadySnapshotsInsideTheCriticalSection pins the snapshot to the
// critical section directly: the publish that holds publishReady is blocked in
// its write, and a second publish starting then must not have read the nonce
// yet. Moving snapshot() above publishMu.Lock() left the interleaving test
// above green (the writes still serialised) while a publish could read a nonce
// another publish had already superseded (2026-12-19 review).
func TestPublishReadySnapshotsInsideTheCriticalSection(t *testing.T) {
	dir := t.TempDir()
	ready := filepath.Join(dir, "ready.json")
	var nonceMu sync.Mutex
	nonce := ""
	var reads atomic.Int32
	snapshot := func() string {
		nonceMu.Lock()
		defer nonceMu.Unlock()
		reads.Add(1)
		return nonce
	}
	encode := func(n string) []byte { return []byte(n) }
	held := make(chan struct{})
	release := make(chan struct{})
	firstWrite := true
	write := func(path string, data []byte) error {
		if firstWrite {
			firstWrite = false
			close(held)
			<-release
		}
		return os.WriteFile(path, data, 0o600)
	}
	firstDone := make(chan struct{})
	go func() {
		_ = publishReady(ready, snapshot, encode, write)
		close(firstDone)
	}()
	<-held
	nonceMu.Lock()
	nonce = "newer"
	nonceMu.Unlock()
	secondDone := make(chan struct{})
	go func() {
		_ = publishReady(ready, snapshot, encode, write)
		close(secondDone)
	}()
	time.Sleep(200 * time.Millisecond)
	readWhileHeld := reads.Load()
	close(release)
	<-firstDone
	<-secondDone
	if readWhileHeld != 1 {
		t.Fatalf("%d nonce snapshots were taken while the first publish held the section; the snapshot must wait with the write", readWhileHeld)
	}
	if got := reads.Load(); got != 2 {
		t.Fatalf("want two snapshots (one per publish), got %d", got)
	}
	data, err := os.ReadFile(ready)
	if err != nil {
		t.Fatalf("reading the ready file: %v", err)
	}
	if string(data) != "newer" {
		t.Fatalf("the ready file holds %q; the newer nonce has to land last", data)
	}
}

func TestRemoveReadyAndOwnDirKeepsADirectoryThatIsNotOurs(t *testing.T) {
	root := t.TempDir()

	// a directory the plugin made: file and directory both go
	own := filepath.Join(root, "codar-plugin-abc123")
	if err := os.Mkdir(own, 0o700); err != nil {
		t.Fatal(err)
	}
	ownReady := filepath.Join(own, "ready.json")
	if err := os.WriteFile(ownReady, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	removeReadyAndOwnDir(ownReady)
	if _, err := os.Stat(ownReady); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the ready file was kept: %v", err)
	}
	if _, err := os.Stat(own); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the proxy's own directory was kept: %v", err)
	}

	// a directory named by someone else: the file goes, the directory stays
	theirs := filepath.Join(root, "ptest")
	if err := os.Mkdir(theirs, 0o700); err != nil {
		t.Fatal(err)
	}
	theirReady := filepath.Join(theirs, "ready.json")
	if err := os.WriteFile(theirReady, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	removeReadyAndOwnDir(theirReady)
	if _, err := os.Stat(theirReady); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the ready file was kept: %v", err)
	}
	if _, err := os.Stat(theirs); err != nil {
		t.Fatalf("a caller's own directory was removed: %v", err)
	}

	// a name that merely starts the same way is not the prefix: the rule is
	// `codar-plugin-` followed by anything, not "contains"
	nearly := filepath.Join(root, "my-codar-plugin-x")
	if err := os.Mkdir(nearly, 0o700); err != nil {
		t.Fatal(err)
	}
	nearlyReady := filepath.Join(nearly, "ready.json")
	if err := os.WriteFile(nearlyReady, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	removeReadyAndOwnDir(nearlyReady)
	if _, err := os.Stat(nearly); err != nil {
		t.Fatalf("a directory that only contains the prefix was removed: %v", err)
	}

	// a plugin directory that still holds something is left alone: os.Remove
	// refuses a non-empty one, and that refusal is the second guard
	busy := filepath.Join(root, "codar-plugin-busy")
	if err := os.Mkdir(busy, 0o700); err != nil {
		t.Fatal(err)
	}
	busyReady := filepath.Join(busy, "ready.json")
	if err := os.WriteFile(busyReady, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(busy, "keep.txt"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	removeReadyAndOwnDir(busyReady)
	if _, err := os.Stat(busy); err != nil {
		t.Fatalf("a non-empty directory was removed: %v", err)
	}
}

// TestProviderTransportRefusesAHandshakeBelowTLS12 checks the floor this
// program chose, not the one the toolchain happened to pick. The proxy's own
// listener is what the other TLS tests drive, so a floor removed from the
// provider transport — the hop that actually carries the credential — left
// every test green while a TLS 1.0 server stayed reachable (found by
// mutation, 2026-12-02).
func TestProviderTransportRefusesAHandshakeBelowTLS12(t *testing.T) {
	old := os.Getenv("CODAR_MODE")
	os.Unsetenv("CODAR_MODE")
	defer os.Setenv("CODAR_MODE", old)

	tr := newProviderTransport("https://api.kuaipaper.com")
	if tr.TLSClientConfig == nil || tr.TLSClientConfig.MinVersion != tls.VersionTLS12 {
		t.Fatalf("the provider transport's TLS floor is %v, not TLS 1.2", tr.TLSClientConfig)
	}

	// and the floor is what the handshake does, not only what the config says:
	// a server that speaks TLS 1.0 alone must not be reachable through it.
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	srv.TLS = &tls.Config{MinVersion: tls.VersionTLS10, MaxVersion: tls.VersionTLS10}
	srv.StartTLS()
	defer srv.Close()

	client := &http.Client{Transport: tr, Timeout: 5 * time.Second}
	res, err := client.Get(srv.URL)
	if err == nil {
		if res != nil {
			res.Body.Close()
		}
		t.Fatal("a TLS 1.0 handshake was accepted by the provider transport")
	}
	if !strings.Contains(strings.ToLower(err.Error()), "version") && !strings.Contains(strings.ToLower(err.Error()), "tls") {
		t.Fatalf("the handshake failed for a reason other than the floor: %v", err)
	}
}

// TestTheHostCheckedIsTheHostDialled pins the join the forwarder builds. The
// allow-list is a string test; the target used to be string concatenation, so
// an asterisk request-target (`GET *`, legal HTTP, parsed to Path "*") became
// `https://api.kuaipaper.com*` — a name outside officialHosts that a resolver
// may answer differently. Reproduced against the shipped binary before this
// test existed (2026-12-05 review).
func TestTheHostCheckedIsTheHostDialled(t *testing.T) {
	var dialled atomic.Value
	f := &forwarder{}
	client := f.clientFor("api.kuaipaper.com")
	tr := client.Transport.(*http.Transport)
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		dialled.Store(addr)
		return nil, errors.New("the test stops before any socket exists")
	}
	front := httptest.NewServer(f)
	defer front.Close()

	// the asterisk form cannot go through http.Client (a client request needs
	// an absolute URL), so it is written to the socket the way a peer would
	conn, err := net.Dial("tcp", strings.TrimPrefix(front.URL, "http://"))
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	if _, err := fmt.Fprintf(conn, "GET * HTTP/1.1\r\nHost: api.kuaipaper.com\r\nConnection: close\r\n\r\n"); err != nil {
		t.Fatalf("write: %v", err)
	}
	resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatalf("read answer: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("an asterisk target was forwarded (%d), not refused", resp.StatusCode)
	}
	if got, _ := dialled.Load().(string); got != "" {
		t.Fatalf("a dialect happened for a target that was refused: %q", got)
	}
}

// TestTheReadyCarriesTheParentsNonce pins the handshake both sides rely on:
// the child echoes the nonce its parent wrote to stdin, and says nothing when
// it was given none. A deleted echo passes every other test — the parent then
// reads every real start as a planted one, waits out the deadline and silently
// drops to plain fetch (2026-12-05 review).
//
// The nonce is a parameter, not an environment read: on Linux a same-user
// process can read /proc/<pid>/environ, so a secret in there is one the process
// this defends against could read too (2026-12-14 review). The environment is
// still honoured for a hand-run, but only in main, never here.
func TestLateStdinWinsOverTheEnvironmentFallback(t *testing.T) {
	// After the grace, the start may hold an env-derived nonce. A line from
	// this spawn must replace it, and the caller must republish; an empty line
	// changes nothing. This is the rule, not a timed main(): the goroutine
	// reads it through here.
	if got, changed := lateNonce("from-stdin", "planted"); got != "from-stdin" || !changed {
		t.Fatalf("lateNonce(from-stdin, planted) = %q, %v; want from-stdin, true", got, changed)
	}
	if got, changed := lateNonce("same", "same"); got != "same" || changed {
		t.Fatalf("lateNonce(same, same) = %q, %v; want same, false", got, changed)
	}
	if got, changed := lateNonce("", "planted"); got != "planted" || changed {
		t.Fatalf("lateNonce(, planted) = %q, %v; want planted, false", got, changed)
	}
}

func TestTheReadyCarriesTheParentsNonce(t *testing.T) {
	got := readyInfo("unix", "/tmp/x/proxy.sock", 4242, "", "0123456789abcdef")
	if got["nonce"] != "0123456789abcdef" {
		t.Fatalf("the parent's nonce was not echoed: %v", got)
	}
	if got["transport"] != "unix" || got["address"] != "/tmp/x/proxy.sock" || got["pid"] != "4242" {
		t.Fatalf("the rest of the ready moved: %v", got)
	}

	if _, there := readyInfo("unix", "/tmp/x/proxy.sock", 4242, "", "")["nonce"]; there {
		t.Fatal("a hand-run proxy claimed a nonce it was never given")
	}
	// and the environment is not a second way in. Asked of the function main
	// actually uses: asserting on readyInfo (which takes the nonce as a
	// parameter) was true by construction and could not fail (2026-12-15).
	planted := func(k string) string {
		if k == "CODAR_PROXY_NONCE" {
			return "planted"
		}
		return ""
	}
	if got := nonceOf("", planted); got != "planted" {
		t.Fatalf("a hand-run with no line lost its environment fallback: %q", got)
	}
	if got := nonceOf("from-stdin", planted); got != "from-stdin" {
		t.Fatalf("the environment overruled the parent's line: %q", got)
	}
	if got := nonceOf("", func(string) string { return "" }); got != "" {
		t.Fatalf("a start with neither claimed a nonce: %q", got)
	}
}

// TestOnlyThePluginsOwnVerbsAreForwarded pins the method allow-list: anything
// else would be forwarded with the user's Authorization attached (2026-11-29
// review), and nothing tested it.
func TestOnlyThePluginsOwnVerbsAreForwarded(t *testing.T) {
	var dialled atomic.Bool
	f := &forwarder{}
	client := f.clientFor("api.kuaipaper.com")
	tr := client.Transport.(*http.Transport)
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		dialled.Store(true)
		return nil, errors.New("no socket in this test")
	}
	front := httptest.NewServer(f)
	defer front.Close()

	for _, method := range []string{"GET", "HEAD", "POST"} {
		req, err := http.NewRequest(method, front.URL+"/v1/x", nil)
		if err != nil {
			t.Fatalf("build %s: %v", method, err)
		}
		req.Host = "api.kuaipaper.com"
		resp, err := front.Client().Do(req)
		if err != nil {
			t.Fatalf("%s: %v", method, err)
		}
		resp.Body.Close()
		if resp.StatusCode == http.StatusMethodNotAllowed {
			t.Fatalf("%s was refused; it is one of the plugin's own verbs", method)
		}
	}

	for _, method := range []string{"DELETE", "PUT", "PATCH", "OPTIONS", "TRACE"} {
		req, err := http.NewRequest(method, front.URL+"/v1/x", nil)
		if err != nil {
			t.Fatalf("build %s: %v", method, err)
		}
		req.Host = "api.kuaipaper.com"
		resp, err := front.Client().Do(req)
		if err != nil {
			t.Fatalf("%s: %v", method, err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusMethodNotAllowed {
			t.Fatalf("%s was not refused (%d): the proxy is a general client for whoever reaches its socket", method, resp.StatusCode)
		}
	}
	// the allowed verbs above dialled on purpose; what matters is that no
	// refused one did
	dialled.Store(false)
	for _, method := range []string{"DELETE", "PUT"} {
		req, err := http.NewRequest(method, front.URL+"/v1/x", nil)
		if err != nil {
			t.Fatalf("build %s: %v", method, err)
		}
		req.Host = "api.kuaipaper.com"
		resp, err := front.Client().Do(req)
		if err != nil {
			t.Fatalf("%s: %v", method, err)
		}
		resp.Body.Close()
		if dialled.Load() {
			t.Fatalf("%s reached the transport before it was refused", method)
		}
	}
}

// TestAFailedForwardKeepsTheAddressOutOfItsSentence pins the 502 text through
// the handler, not just the helper: a *url.Error opens with the whole URL,
// query included, and that sentence travels into the card (2026-12-05 review).
func TestAFailedForwardKeepsTheAddressOutOfItsSentence(t *testing.T) {
	secret := "SECRET-QUERY-VALUE"
	f := &forwarder{}
	client := f.clientFor("api.kuaipaper.com")
	tr := client.Transport.(*http.Transport)
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		return nil, errors.New("EOF")
	}
	front := httptest.NewServer(f)
	defer front.Close()

	req, err := http.NewRequest("GET", front.URL+"/v1/x?key="+secret, nil)
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Host = "api.kuaipaper.com"
	resp, err := front.Client().Do(req)
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	said := string(body)
	if resp.StatusCode != http.StatusBadGateway {
		t.Fatalf("a failed forward answered %d, not 502", resp.StatusCode)
	}
	if strings.Contains(said, secret) {
		t.Fatalf("the address reached the sentence: %q", said)
	}
	if !strings.Contains(said, "EOF") {
		t.Fatalf("the reason was lost: %q", said)
	}
}

// TestFanInIsBounded pins the inbound bound: the socket carries no token in
// unix mode, so without it one local process could hold every handler and the
// plugin's own requests would queue behind it.
func TestFanInIsBounded(t *testing.T) {
	for i := 0; i < maxInFlight; i++ {
		inFlight <- struct{}{}
	}
	defer func() {
		for i := 0; i < maxInFlight; i++ {
			<-inFlight
		}
	}()
	front := httptest.NewServer(&forwarder{})
	defer front.Close()
	req, err := http.NewRequest("GET", front.URL+"/v1/x", nil)
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Host = "api.kuaipaper.com"
	resp, err := front.Client().Do(req)
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("a full proxy answered %d, not 503", resp.StatusCode)
	}
}

// dialTestUpstream points a provider transport at a local TLS test server, the
// same escape hatch the forwarding tests use.
func dialTestUpstream(upstream *httptest.Server) *http.Transport {
	tr := newProviderTransport("https://api.claw.speedai.com")
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := net.Dial("tcp", strings.TrimPrefix(upstream.URL, "https://"))
		if err != nil {
			return nil, err
		}
		tlsConn := tls.Client(conn, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{"http/1.1"}})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			conn.Close()
			return nil, err
		}
		return tlsConn, nil
	}
	return tr
}

// TestBodylessPostKeepsTheSidecarsFraming pins the wire shape of a POST with
// no body: the sidecar sends Content-Length: 0. Wrapping http.NoBody in the
// size cap made Go's transport chunk-encode it instead (2026-12-20 review).
func TestBodylessPostKeepsTheSidecarsFraming(t *testing.T) {
	type seen struct {
		method        string
		contentLength int64
		transfer      []string
		header        http.Header
	}
	got := make(chan seen, 1)
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got <- seen{r.Method, r.ContentLength, r.TransferEncoding, r.Header.Clone()}
		_, _ = w.Write([]byte(`{}`))
	}))
	defer upstream.Close()
	f := &forwarder{clients: map[string]*http.Client{"api.claw.speedai.com": {Transport: dialTestUpstream(upstream)}}}
	for _, setLength := range []bool{false, true} {
		req := httptest.NewRequest("POST", "http://api.claw.speedai.com/v1/token/refresh", nil)
		req.Host = "api.claw.speedai.com"
		if setLength {
			req.Header.Set("Content-Length", "0")
		}
		req.Header.Set("Authorization", "Bearer t")
		rec := httptest.NewRecorder()
		f.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("bodyless POST (Content-Length header %v) answered %d: %s", setLength, rec.Code, rec.Body.String())
		}
		s := <-got
		if s.method != "POST" || s.contentLength != 0 {
			t.Errorf("bodyless POST arrived as %s cl=%d, want POST cl=0", s.method, s.contentLength)
		}
		if len(s.transfer) != 0 {
			t.Errorf("bodyless POST was forwarded with Transfer-Encoding %v, want none", s.transfer)
		}
		if got := s.header.Get("Content-Length"); got != "0" {
			t.Errorf("bodyless POST carried Content-Length %q, want 0", got)
		}
	}
}

// TestOversizedRequestBodyAnswers413 pins the status of a body over the cap:
// it is this proxy refusing its own caller, not an upstream failure.
func TestOversizedRequestBodyAnswers413(t *testing.T) {
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		_, _ = w.Write([]byte(`{}`))
	}))
	defer upstream.Close()
	f := &forwarder{clients: map[string]*http.Client{"api.claw.speedai.com": {Transport: dialTestUpstream(upstream)}}}
	big := strings.Repeat("a", 33<<20)
	req := httptest.NewRequest("POST", "http://api.claw.speedai.com/v1/daily-sign", strings.NewReader(big))
	req.Host = "api.claw.speedai.com"
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	f.ServeHTTP(rec, req)
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("a 33 MiB body answered %d, want 413: %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "http: request body too large") {
		t.Errorf("the 413 carried Go's internal text: %q", rec.Body.String())
	}
}

// TestOversizedRequestBodyOverRealSocketAnswers413 drives the cap through a
// real listener and a caller that writes the whole 33 MiB header and body:
// the 413 has to reach the caller rather than a reset or a lost answer while
// the proxy is still reading the body (2026-12-21 review).
func TestOversizedRequestBodyOverRealSocketAnswers413(t *testing.T) {
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		_, _ = w.Write([]byte(`{}`))
	}))
	defer upstream.Close()
	f := &forwarder{clients: map[string]*http.Client{"api.claw.speedai.com": {Transport: dialTestUpstream(upstream)}}}
	front := httptest.NewServer(f)
	defer front.Close()

	conn, err := net.Dial("tcp", strings.TrimPrefix(front.URL, "http://"))
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	const n = 33 << 20
	go func() {
		// Write the head and the whole body the way a client that sends
		// before waiting does; the proxy may close the connection once it
		// has answered, so a write error here is expected.
		fmt.Fprintf(conn, "POST /v1/daily-sign HTTP/1.1\r\nHost: api.claw.speedai.com\r\nContent-Type: application/json\r\nContent-Length: %d\r\nConnection: close\r\n\r\n", n)
		_, _ = io.CopyN(conn, strings.NewReader(strings.Repeat("a", n)), n)
	}()
	_ = conn.SetReadDeadline(time.Now().Add(15 * time.Second))
	resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatalf("reading the answer over a real socket: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("a 33 MiB body over a real socket answered %d, want 413", resp.StatusCode)
	}
}

// TestLocalhostMustResolveToLoopback pins the resolved-address rule: a hosts
// entry that points localhost somewhere else is not a loopback listener.
func TestLocalhostMustResolveToLoopback(t *testing.T) {
	old := lookupIP
	defer func() { lookupIP = old }()
	lookupIP = func(host string) ([]net.IP, error) { return []net.IP{net.ParseIP("192.0.2.1")}, nil }
	if err := loopbackTCPAddress("localhost:0"); err == nil {
		t.Fatal("localhost resolving to 192.0.2.1 was accepted")
	}
	lookupIP = func(host string) ([]net.IP, error) { return nil, errors.New("no such host") }
	if err := loopbackTCPAddress("localhost:0"); err == nil {
		t.Fatal("localhost that does not resolve was accepted")
	}
	lookupIP = func(host string) ([]net.IP, error) {
		return []net.IP{net.ParseIP("127.0.0.1"), net.ParseIP("::1")}, nil
	}
	if err := loopbackTCPAddress("localhost:0"); err != nil {
		t.Fatalf("localhost resolving to loopback was refused: %v", err)
	}
}
