package main

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Made with ssh-keygen -Y sign, by a key that is gone.
const (
	sshKey  = "MxpK0c+silJQz1yHN9Mu7VzMsnEkPhxNq4H2R3GzOnY="
	sshLine = "dorack-agent 0.5.0 linux-amd64=e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" +
		" windows-amd64=e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
	sshSignature = "bP80GWIaIoguIs+2dJCiZUPdracoS4ROYRWpJ84CXU4Vxafa3A/pGzdhsQDWijDSqP1JXXGaiyjG/nrpbGosDA=="
)

func knowKeys(t *testing.T, keys ...string) {
	before := releaseKeys
	releaseKeys = strings.Join(keys, ",")
	t.Cleanup(func() { releaseKeys = before })
}

func signer(seed byte) (key string, sign func(message string) string) {
	private := ed25519.NewKeyFromSeed([]byte(strings.Repeat(string(rune(seed)), ed25519.SeedSize)))
	return base64.StdEncoding.EncodeToString(private.Public().(ed25519.PublicKey)), func(message string) string {
		return message + " " + base64.StdEncoding.EncodeToString(ed25519.Sign(private, sshSigned(message)))
	}
}

func TestReleasesAreSigned(t *testing.T) {
	spare, _ := signer('s')
	knowKeys(t, spare, sshKey)
	r, err := readRelease(sshLine + " " + sshSignature)
	if err != nil || r.version != "0.5.0" || len(r.sums) != 2 {
		t.Fatalf("%v %v", r, err)
	}
	_, stranger := signer('x')
	for what, line := range map[string]string{
		"another version": strings.Replace(sshLine, "0.5.0", "0.6.0", 1) + " " + sshSignature,
		"another file":    strings.Replace(sshLine, "=e3", "=e4", 1) + " " + sshSignature,
		"another key":     stranger(sshLine),
		"no signature":    sshLine,
		"no files":        stranger("dorack-agent 0.5.0"),
		"a command":       stranger("dorack-agent $(reboot) linux-amd64=" + strings.Repeat("0", 64)),
		"a longer line":   sshLine + strings.Repeat(" linux-riscv=e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", 4) + " " + sshSignature,
		"two lines":       sshLine + " " + sshSignature + "\n",
	} {
		if _, err := readRelease(line); err == nil {
			t.Error("accepted:", what)
		}
	}
	knowKeys(t, "")
	if _, err := readRelease(sshLine + " " + sshSignature); err == nil {
		t.Error("a build without keys accepted a release")
	}
}

func TestNewer(t *testing.T) {
	for pair, want := range map[[2]string]bool{
		{"0.5.0", "0.4.9"}: true, {"0.10.0", "0.9.0"}: true, {"1.0.0", "0.9.9"}: true,
		{"0.4.0", "0.4.0"}: false, {"0.4.0", "0.10.0"}: false, {"0.5.0", "dev"}: false, {"dev", "0.4.0"}: false, {"0.5", "0.4.0"}: false, {"0.5.0-rc1", "0.4.0"}: false,
	} {
		if newer(pair[0], pair[1]) != want {
			t.Errorf("newer%v is not %v", pair, want)
		}
	}
}

func TestFetchTakesOnlyWhatWasSigned(t *testing.T) {
	key, sign := signer('k')
	knowKeys(t, key)
	program := "a program"
	sum := sha256.Sum256([]byte(program))
	good := sign("dorack-agent 0.5.0 " + platform + "=" + hex.EncodeToString(sum[:]))
	line, content, status := good, program, 200
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		if strings.HasSuffix(r.URL.Path, "/"+releaseFile) {
			io.WriteString(w, line+"\n")
		} else {
			io.WriteString(w, content)
		}
	}))
	defer server.Close()
	before := releases
	releases = server.URL
	defer func() { releases = before }()
	try := func(wanted, want string) {
		t.Helper()
		_, got, result, err := fetch(context.Background(), wanted)
		if result != want || (err == nil) != (want == "") || want == "" && string(got) != program {
			t.Errorf("%s: %q %v, want %q", wanted, result, err, want)
		}
	}
	try("0.5.0", "")
	try("0.6.0", badSignature) // an old release in the place of a new one
	content = "another program"
	try("0.5.0", badSignature)
	content, line = program, sign("dorack-agent 0.5.0 other-system="+hex.EncodeToString(sum[:]))
	try("0.5.0", badSignature)
	line, status = good, 404
	try("0.5.0", badDownload)
}

func TestWhoMayAskForAnUpdate(t *testing.T) {
	knowKeys(t, sshKey)
	for address, want := range map[string]string{
		"https://dorack.example.com": "on", "http://127.0.0.1:18301": "on", "http://localhost": "on", "http://[::1]:80": "on",
		"http://dorack.example.com": "http", "http://192.0.2.7:18301": "http", "http://localhost.example.com": "http", "http://127.example.com": "http",
	} {
		if got := (config{URL: address, Updates: true}).updates(); got != want {
			t.Errorf("%s: %s, want %s", address, got, want)
		}
	}
	if (config{URL: "https://dorack.example.com"}).updates() != "off" {
		t.Error("on although nobody allowed it")
	}

	before := version
	version = "0.4.0"
	defer func() { version = before }()
	ask := func(state, wanted string) bool {
		u := updating{updateInfo: updateInfo{State: state}}
		return u.asked(wanted)
	}
	if !ask("on", "0.5.0") {
		t.Error("a good request was not taken")
	}
	for _, r := range [][2]string{{"off", "0.5.0"}, {"http", "0.5.0"}, {"on", "0.4.0"}, {"on", "0.3.0"}, {"on", ""}, {"on", "0.5.0;reboot"}, {"on", "../0.5.0"}} {
		if ask(r[0], r[1]) {
			t.Error("taken:", r)
		}
	}
	u := updating{updateInfo: updateInfo{State: "on"}}
	if !u.asked("0.5.0") || u.asked("0.6.0") {
		t.Error("two at a time")
	}
	u.outcome <- badDownload
	u.look()
	if u.Result != badDownload || u.asked("0.6.0") {
		t.Error("asked again within a minute:", u.updateInfo)
	}
	u.began = time.Now().Add(-updateEvery)
	if !u.asked("0.6.0") {
		t.Error("not asked again after a minute")
	}
}

func TestDorackLearnsAboutAnUpdate(t *testing.T) {
	knowKeys(t, sshKey)
	before := version
	version = "0.4.0"
	defer func() { version = before }()
	releasesBefore := releases
	releases = "http://127.0.0.1:1" // nothing answers there
	defer func() { releases = releasesBefore }()
	var said []string
	a := reporting(t, func(_ *http.Request, body map[string]any) (int, string) {
		if update, ok := body["update"].(map[string]any); ok {
			text := update["state"].(string)
			if update["result"] != nil {
				text += " " + update["version"].(string) + " " + update["result"].(string)
			}
			said = append(said, text)
		} else {
			said = append(said, "")
		}
		return 200, `{"next":"n","update":"0.5.0"}`
	})
	a.update.State = "on"
	beat(t, a, 0, true) // answered at once, so that Dorack knows it was understood
	beat(t, a, reportEvery, true)
	for range 100 {
		if len(a.update.outcome) > 0 {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	beat(t, a, reportEvery, true)
	beat(t, a, reportEvery, true)
	end := badDownload
	if runtime.GOOS == "windows" {
		end = otherTrouble // there the other service fetches it, and there is none
	}
	if got, want := strings.Join(said, "|"), "on|on 0.5.0 trying|on 0.5.0 "+end+"|"; got != want {
		t.Errorf("said %s, want %s", got, want)
	}
}

func TestTheLastReportSaysThatItWasMeant(t *testing.T) {
	var last map[string]any
	number := "n"
	a := reporting(t, func(r *http.Request, body map[string]any) (int, string) {
		if r.Header.Get("X-Dorack-Number") != number {
			return 409, `{"error":"stale","next":"` + number + `"}`
		}
		last = body
		return 200, `{"next":"` + number + `"}`
	})
	stopped, stop := context.WithCancel(context.Background())
	stop()
	a.leave(stopped)
	if last != nil {
		t.Error("it had nobody to tell")
	}
	beat(t, a, reportEvery, true)
	number = "another" // the answer to the last one was not waited for
	a.leave(stopped)
	if s := last["stopping"]; s != "agent" && s != "host" {
		t.Error("the last report says", last)
	}
}

func TestFailedVersionsAreRemembered(t *testing.T) {
	a := attempts{Failed: map[string]time.Time{"0.5.0": time.Now().Add(-banned - time.Minute), "0.6.0": time.Now().Add(-time.Hour)}}
	if a.failed("0.5.0") || !a.failed("0.6.0") || a.failed("0.7.0") {
		t.Error("remembered wrongly")
	}
}
