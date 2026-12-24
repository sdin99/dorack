package main

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// dorack checks a message the way the server does and lets a test answer it.
func dorack(t *testing.T, key func(body map[string]any) []byte, reply func(r *http.Request, body map[string]any) (int, string)) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Errorf("not JSON: %v", err)
		}
		purpose := "dorack-agent-enroll\n"
		if r.URL.Path == "/api/agent/report" {
			purpose = "dorack-agent-report\n" + r.Header.Get("X-Dorack-Agent") + "\n" + r.Header.Get("X-Dorack-Number") + "\n"
		}
		signature, _ := base64.StdEncoding.DecodeString(r.Header.Get("X-Dorack-Signature"))
		if !ed25519.Verify(key(body), append([]byte(purpose), raw...), signature) {
			t.Errorf("%s: the signature does not match", r.URL.Path)
		}
		status, text := reply(r, body)
		w.WriteHeader(status)
		io.WriteString(w, text)
	}))
	t.Cleanup(server.Close)
	return server.URL
}

func reporting(t *testing.T, reply func(r *http.Request, body map[string]any) (int, string)) *agent {
	seed := make([]byte, ed25519.SeedSize)
	public := ed25519.NewKeyFromSeed(seed).Public().(ed25519.PublicKey)
	url := dorack(t, func(map[string]any) []byte { return public }, reply)
	return newAgent(config{URL: url, AgentID: "an-agent", Key: seed})
}

func beat(t *testing.T, a *agent, wait time.Duration, connected bool) {
	t.Helper()
	if w, c := a.beat(context.Background()); w != wait || c != connected {
		t.Fatalf("beat: %v %v, want %v %v", w, c, wait, connected)
	}
}

func TestReportsCarryTheNumberDorackNames(t *testing.T) {
	number, stale, full := "first", 0, ""
	var withHost []bool
	a := reporting(t, func(r *http.Request, body map[string]any) (int, string) {
		if r.Header.Get("X-Dorack-Number") != number {
			stale++
			return 409, `{"error":"stale","next":"` + number + `"}`
		}
		_, host := body["host"]
		withHost = append(withHost, host)
		number += "+"
		return 200, `{"next":"` + number + `"` + full + `,"command":"reboot"}`
	})
	for range 2 {
		beat(t, a, reportEvery, true)
	}
	number = "after a restart"
	full = `,"full":true` // it lost the host's details as well
	beat(t, a, reportEvery, true)
	full = ""
	beat(t, a, reportEvery, true)
	if stale != 2 {
		t.Errorf("corrected %d times, want 2: at the start and after the restart", stale)
	}
	if want := []bool{true, false, false, true}; !equal(withHost, want) {
		t.Errorf("host details sent %v, want %v", withHost, want)
	}
	a.hostAt = time.Now().Add(-hostEvery)
	beat(t, a, reportEvery, true)
	if !withHost[4] {
		t.Error("host details were not sent again after ten minutes")
	}
}

func equal(a, b []bool) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestTroubleIsRetriedAndOnlyADisconnectStops(t *testing.T) {
	status, text := 502, "<html>bad gateway</html>"
	a := reporting(t, func(*http.Request, map[string]any) (int, string) { return status, text })
	beat(t, a, reportEvery, true)
	// A login page is not Dorack, whatever its status.
	status, text = 200, "<html>sign in</html>"
	beat(t, a, reportEvery, true)
	if !a.hostAt.IsZero() {
		t.Error("a login page counted as a received report")
	}
	status, text = 401, `{"error":"unauthorized"}`
	beat(t, a, refusedEvery, true)

	disconnected := func() { status, text = 410, `{"error":"disconnected"}` }
	disconnected()
	beat(t, a, refusedEvery, true)
	beat(t, a, refusedEvery, true)
	status, text = 200, `{"next":"n"}` // it was not so after all
	beat(t, a, reportEvery, true)
	disconnected()
	beat(t, a, refusedEvery, true)
	beat(t, a, refusedEvery, true)
	beat(t, a, 0, false)
	if refusedEvery*(refusedTimes-1) > 30*time.Second {
		t.Error("refusals are asked again too slowly")
	}

	a.client.url = "http://127.0.0.1:1"
	a.refused = 0
	beat(t, a, reportEvery, true)
	if a.state != "unreachable" {
		t.Errorf("state %q", a.state)
	}
}

func TestReportsSurviveAClosedConnection(t *testing.T) {
	var number atomic.Int64
	a := reporting(t, func(r *http.Request, _ map[string]any) (int, string) {
		if n := number.Add(1); n%3 == 0 {
			panic(http.ErrAbortHandler) // the connection drops before an answer
		}
		return 200, `{"next":"n"}`
	})
	for i := range 6 {
		beat(t, a, reportEvery, true)
		if a.state != "ok" {
			t.Fatalf("report %d: %s", i, a.state)
		}
	}
}

func TestEnroll(t *testing.T) {
	key := func(body map[string]any) []byte {
		public, _ := base64.StdEncoding.DecodeString(body["publicKey"].(string))
		return public
	}
	status, text := 200, `{"agentId":"an-agent","next":"n"}`
	url := dorack(t, key, func(r *http.Request, body map[string]any) (int, string) {
		if r.URL.Path != "/api/agent/enroll" || body["code"] != "K7QF-29MX-T4RD" || body["host"] == nil || body["instance"] == nil {
			t.Errorf("unexpected message to %s", r.URL.Path)
		}
		return status, text
	})
	c, err := enroll(context.Background(), url, "K7QF-29MX-T4RD")
	if err != nil || c.AgentID != "an-agent" || c.URL != url || len(c.Key) != ed25519.SeedSize {
		t.Fatalf("%+v %v", c, err)
	}
	for _, refused := range []struct {
		status int
		text   string
		says   string
	}{
		{410, `{"error":"code_used"}`, "already been used"},
		{410, `{"error":"code_expired"}`, "expired"},
		{410, `{"error":"code_unknown"}`, "does not know this code"},
		{400, `{"error":"invalid_request"}`, "Copy the whole command"},
		{429, `{"error":"rate_limited"}`, "Wait a minute"},
		{401, `{"error":"unauthorized"}`, "status 401"},
		{200, "<html>sign in</html>", "login page"},
	} {
		status, text = refused.status, refused.text
		if _, err := enroll(context.Background(), url, "K7QF-29MX-T4RD"); err == nil || !strings.Contains(err.Error(), refused.says) {
			t.Errorf("%d %s: %v", refused.status, refused.text, err)
		}
	}
}

func TestRedirectsAreNamedNotFollowed(t *testing.T) {
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("the redirect was followed") }))
	defer other.Close()
	first := httptest.NewServer(http.RedirectHandler(other.URL+"/api/agent/enroll", http.StatusPermanentRedirect))
	defer first.Close()
	if _, err := enroll(context.Background(), first.URL, "K7QF-29MX-T4RD"); err == nil || !strings.Contains(err.Error(), other.URL) {
		t.Errorf("%v", err)
	}
}

func TestAddressOfDorack(t *testing.T) {
	for raw, want := range map[string]string{
		"https://dorack.example.com": "https://dorack.example.com", " http://192.0.2.7:3001/ ": "http://192.0.2.7:3001",
	} {
		if got, err := checkURL(raw); err != nil || got != want {
			t.Errorf("%q: %q %v", raw, got, err)
		}
	}
	for _, raw := range []string{"", "dorack.example.com", "ftp://example.com", "https://", "https://a:b@example.com", "https://example.com/?x=1"} {
		if _, err := checkURL(raw); err == nil {
			t.Errorf("%q was accepted", raw)
		}
	}
}

func TestSavedConnection(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agent.json")
	if _, err := readConfig(path); err == nil || !strings.Contains(err.Error(), "not connected") {
		t.Error(err)
	}
	raw, _ := json.Marshal(config{URL: "https://dorack.example.com", AgentID: "an-agent", Key: make([]byte, ed25519.SeedSize)})
	if err := replace(path, raw, 0o640); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(path); err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0o640 {
		t.Errorf("%v %v", info, err)
	}
	if left, _ := filepath.Glob(path + ".*"); len(left) > 0 {
		t.Errorf("left behind: %v", left)
	}
	if c, err := readConfig(path); err != nil || c.AgentID != "an-agent" {
		t.Errorf("%+v %v", c, err)
	}
	os.WriteFile(path, raw[:20], 0o640)
	if _, err := readConfig(path); err == nil || !strings.Contains(err.Error(), "damaged") {
		t.Error(err)
	}
}

func TestReadings(t *testing.T) {
	readMetrics(false)
	time.Sleep(50 * time.Millisecond)
	m, h := readMetrics(true), readHost()
	if m.CPUPercent == nil || *m.CPUPercent < 0 || *m.CPUPercent > 100 || m.UptimeSeconds <= 0 ||
		m.MemoryTotal == 0 || m.MemoryUsed > m.MemoryTotal || m.DiskTotal == 0 || m.DiskUsed > m.DiskTotal {
		t.Errorf("%+v", m)
	}
	if h.Name == "" || h.OS == "" || h.Kernel == "" || h.Arch == "" || h.CPUs == 0 {
		t.Errorf("%+v", h)
	}
	if len(h.Addresses) == 0 {
		t.Log("this machine has no network")
	}
}

func TestOneVersionOrNone(t *testing.T) {
	got := oneVersion(map[string][]string{
		"grafana": {"13.4.1"}, "postgresql": {"17.11-1.pgdg13+1", "16.14-1"}, "redis": {"5:8.2.1-1", "8.2.1"}, "nginx": {"unknown", "1.29"},
	})
	if want := map[string]string{"grafana": "13.4.1", "redis": "8.2.1"}; !reflect.DeepEqual(got, want) {
		t.Errorf("%v", got)
	}
	for packaged, want := range map[string]string{
		"5:28.4.0-1~debian.13~trixie": "28.4.0", "1.26.3-3+deb13u1": "1.26.3", "v2.1": "2.1", "20.10.24+dfsg1-1": "20.10.24", "": "", "git": "",
	} {
		if got := plainVersion(packaged); got != want {
			t.Errorf("%q: %q, want %q", packaged, got, want)
		}
	}
}

func TestProgramsThatAnswerOnlyHere(t *testing.T) {
	asked := ""
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked += r.Method
		switch r.URL.Path {
		case "/api/version":
			fmt.Fprint(w, `{"version":"0.40.18"}`)
		case "/page":
			fmt.Fprint(w, "<html>")
		case "/moved":
			http.Redirect(w, r, "/api/version", http.StatusFound)
		default:
			w.WriteHeader(http.StatusUnauthorized)
			fmt.Fprint(w, `{"version":"1.0"}`)
		}
	}))
	defer server.Close()
	got := runningHere(map[string]string{"ollama": server.URL + "/api/version", "page": server.URL + "/page", "moved": server.URL + "/moved",
		"locked": server.URL + "/health", "nobody": "http://127.0.0.1:1/"})
	if want := map[string]string{"ollama": "0.40.18"}; !reflect.DeepEqual(got, want) {
		t.Errorf("%v", got)
	}
	if strings.ReplaceAll(asked, "GET", "") != "" {
		t.Errorf("asked with %s", asked)
	}
	for program, place := range local {
		if !strings.HasPrefix(place, "http://127.0.0.1:") {
			t.Errorf("%s is asked at %s", program, place)
		}
	}
}
