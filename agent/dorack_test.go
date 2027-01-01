package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestFetchTakesOnlyADorackThatWasSigned(t *testing.T) {
	key, sign := signer('k')
	knowKeys(t, key)
	script := "a script"
	sum := sha256.Sum256([]byte(script))
	good := sign("dorack 0.23.0 update.sh=" + hex.EncodeToString(sum[:]))
	line, content, status := good, script, 200
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		switch r.URL.Path {
		case "/v0.23.0/" + appReleaseFile, "/v0.24.0/" + appReleaseFile:
			io.WriteString(w, line+"\n")
		default:
			io.WriteString(w, content)
		}
	}))
	defer server.Close()
	before := releases
	releases = server.URL
	defer func() { releases = before }()
	try := func(wanted, want string) {
		t.Helper()
		_, got, result, err := fetchApp(context.Background(), wanted)
		if result != want || (err == nil) != (want == "") || want == "" && string(got) != script {
			t.Errorf("%s: %q %v, want %q", wanted, result, err, want)
		}
	}
	try("0.23.0", "")
	try("0.24.0", badSignature) // an old release in the place of a new one
	content = "another script"
	try("0.23.0", badSignature)
	content = script
	// A release of the agent is no release of Dorack, nor the other way round.
	line = sign("dorack-agent 0.23.0 linux-amd64=" + hex.EncodeToString(sum[:]))
	try("0.23.0", badSignature)
	if _, err := readRelease(good); err == nil {
		t.Error("a release of Dorack was taken for one of the agent")
	}
	for _, bad := range []string{"", good + "\n", good + " ", strings.Replace(good, "0.23.0", "0.23.1", 1), strings.Replace(good, "update.sh=", "install.sh=", 1)} {
		if _, err := readAppRelease(bad); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
	line, status = good, 404
	try("0.23.0", badDownload)
}

func TestAnAddressOfThisHostIsPrivate(t *testing.T) {
	addresses, err := net.InterfaceAddrs()
	if err != nil {
		t.Skip(err)
	}
	for _, one := range addresses {
		if network, ok := one.(*net.IPNet); ok && network.IP.To4() != nil && !private("http://"+network.IP.String()+":18301") {
			t.Errorf("%s is an address of this host", network.IP)
		}
	}
	for _, address := range []string{"http://192.0.2.7", "http://dorack.example.com", "http://"} {
		if private(address) {
			t.Errorf("%s is not", address)
		}
	}
}

func TestDorackIsUpdatedOnlyWhereItWasAllowed(t *testing.T) {
	knowKeys(t, sshKey)
	attemptsBefore := dorackAttempts
	dorackAttempts = filepath.Join(t.TempDir(), "attempts.json")
	defer func() { dorackAttempts = attemptsBefore }()
	for want, c := range map[string]config{
		"off":  {URL: "https://dorack.example.com"},
		"http": {URL: "http://dorack.example.com", Dorack: "/srv/dorack"},
		"on":   {URL: "https://dorack.example.com", Dorack: "/srv/dorack"},
	} {
		u := newDorackUpdate(c)
		if u.State != want || u.asked("0.23.0") != (want == "on") {
			t.Errorf("%v: %+v", c, u.dorackInfo)
		}
	}
	// This host may get its address only after the agent has started.
	late := newDorackUpdate(config{URL: "https://dorack.example.com", Dorack: "/srv/dorack"})
	late.State = "http"
	if late.look(); late.State != "on" {
		t.Error("it stays off until the next start")
	}
	late.config.URL = "http://dorack.example.com"
	if late.look(); late.State != "http" {
		t.Error("it stays on where others can write now")
	}
	for _, wanted := range []string{"", "0.23", "../0.23.0", "0.23.0;reboot"} {
		u := dorackUpdate{dorackInfo: dorackInfo{State: "on"}}
		if u.asked(wanted) {
			t.Error("taken:", wanted)
		}
	}
}

func TestHowFarTheUpdateOfDorackIs(t *testing.T) {
	attemptsBefore := dorackAttempts
	dorackAttempts = filepath.Join(t.TempDir(), "attempts.json")
	defer func() { dorackAttempts = attemptsBefore }()
	other := attemptsIn(dorackAttempts) // what the other service writes
	other.save("0.23.0", doesNotRun)    // on another day

	u := dorackUpdate{dorackInfo: dorackInfo{State: "on"}}
	expect := func(result string, step int) {
		t.Helper()
		u.look()
		if u.Result != result || u.Step != step {
			t.Errorf("%s %d, want %s %d", u.Result, u.Step, result, step)
		}
	}
	if !u.asked("0.23.0") || u.asked("0.24.0") {
		t.Fatal("not taken, or two at a time")
	}
	expect(trying, 0)
	u.outcome <- ""
	expect(trying, 0) // passed on, and not begun
	other.Step = 2
	other.save("0.23.0", trying)
	expect(trying, 2)
	other.save("0.23.0", updated)
	expect(updated, 0)

	u.began = time.Time{}
	u.asked("0.24.0")
	u.outcome <- badDownload
	expect(badDownload, 0)

	u.began = time.Time{}
	u.asked("0.24.0")
	u.outcome <- ""
	expect(trying, 0)
	u.given = time.Now().Add(-takenWithin - time.Second)
	expect(otherTrouble, 0) // nobody took it
}
