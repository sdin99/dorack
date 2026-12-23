package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// engine answers like Docker, and fails the test when it is asked anything else.
func engine(t *testing.T, containers string) (*docker, *[]string) {
	t.Helper()
	socket := filepath.Join(t.TempDir(), "docker.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	asked := &[]string{}
	server := &httptest.Server{Listener: listener, Config: &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*asked = append(*asked, r.Method+" "+r.URL.String())
		switch r.Method + " " + r.URL.String() {
		case "GET /version":
			fmt.Fprint(w, `{"Version":"28.4.0+dfsg1","KernelVersion":"6.1.0"}`)
		case "GET /containers/json?all=1":
			fmt.Fprint(w, containers)
		case "GET /images/sha256:" + strings.Repeat("a", 64) + "/json":
			fmt.Fprint(w, `{"RepoTags":[],"RepoDigests":["grafana/grafana@sha256:1"],"Config":{"Env":["PASSWORD=hidden"]}}`)
		default:
			t.Errorf("asked for %s %s", r.Method, r.URL)
			w.WriteHeader(http.StatusTeapot)
		}
	})}}
	server.Start()
	t.Cleanup(server.Close)
	return newDocker(socket), asked
}

func TestContainersAreListedWithoutTheirSettings(t *testing.T) {
	d, asked := engine(t, `[
	 {"Names":["/web/db","/db"],"Image":"postgres:17.2@sha256:12","State":"exited","Status":"Exited (137) 2 hours ago","Command":"postgres --password hidden",
	  "Labels":{"com.docker.compose.project":"shop","token":"hidden"}},
	 {"Names":["/app"],"Image":"example/app:stable","State":"running","Status":"Up 2 hours (unhealthy)",
	  "Labels":{"org.opencontainers.image.version":"24.04","org.opencontainers.image.ref.name":"ubuntu"}},
	 {"Names":["/graphs"],"Image":"sha256:`+strings.Repeat("a", 64)+`","ImageID":"sha256:`+strings.Repeat("a", 64)+`","State":"running",
	  "Status":"Up 5 seconds (health: starting)","Labels":{"org.opencontainers.image.version":"11.2.0"}},
	 {"Names":["/loop"],"Image":"localhost:5000/loop","State":"restarting","Status":"Restarting (1) 3 seconds ago","Labels":null}]`)
	for range 2 {
		info, err := d.read(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		killed, failed := 137, 1
		want := dockerInfo{State: "on", Engine: "28.4.0", Total: 4, Containers: []container{
			{Name: "app", Image: "example/app:stable", State: "running", Health: "unhealthy"},
			{Name: "db", Project: "shop", Image: "postgres:17.2", State: "exited", ExitCode: &killed},
			{Name: "graphs", Image: "grafana/grafana", Label: "11.2.0", State: "running", Health: "starting"},
			{Name: "loop", Image: "localhost:5000/loop", State: "restarting", ExitCode: &failed},
		}}
		if !reflect.DeepEqual(info, want) {
			t.Errorf("%+v", info)
		}
		if raw, _ := json.Marshal(info); strings.Contains(string(raw), "hidden") {
			t.Errorf("settings were kept: %s", raw)
		}
	}
	if len(*asked) != 5 {
		t.Errorf("an image was asked for more than once: %v", *asked)
	}
}

func TestALongListStillFitsAReport(t *testing.T) {
	var many []string
	for i := range 400 {
		many = append(many, fmt.Sprintf(`{"Names":["/c%03d"],"Image":"%s:1","State":"running","Status":"Up"}`, i, strings.Repeat("이미지", 100)))
	}
	d, _ := engine(t, "["+strings.Join(many, ",")+"]")
	info, err := d.read(context.Background())
	raw, _ := json.Marshal(info)
	if err != nil || info.Total != 400 || len(info.Containers) == 0 || len(raw) > containersBytes+1024 {
		t.Errorf("%v: %d of %d in %d bytes", err, len(info.Containers), info.Total, len(raw))
	}
}

func TestDockerThatDoesNotAnswer(t *testing.T) {
	d := newDocker(filepath.Join(t.TempDir(), "none.sock"))
	if info, err := d.read(context.Background()); err == nil || info.State != "down" {
		t.Errorf("%+v %v", info, err)
	}
}

func TestWhatTheSecondServiceLeft(t *testing.T) {
	folder := t.TempDir()
	file, unit, socket := filepath.Join(folder, "list"), filepath.Join(folder, "unit"), filepath.Join(folder, "socket")
	expect := func(state string) {
		t.Helper()
		if info, err := dockerFrom(file, unit, socket); err != nil || info.State != state {
			t.Errorf("%+v %v, want %s", info, err, state)
		}
	}
	expect("none")
	os.WriteFile(socket, nil, 0o600)
	expect("off")
	os.WriteFile(unit, nil, 0o600)
	expect("stopped")
	os.WriteFile(file, []byte(`{"state":"on","containers":[{"name":"web","state":"running"}]}`), 0o600)
	expect("on")
	old := time.Now().Add(-2 * dockerStale)
	os.Chtimes(file, old, old)
	expect("stopped")
	os.WriteFile(file, []byte(`{"sta`), 0o600)
	expect("stopped")
}

func TestDockerIsSentWhenItChanged(t *testing.T) {
	status, sent := 200, []bool{}
	a := reporting(t, func(_ *http.Request, body map[string]any) (int, string) {
		_, docker := body["docker"]
		sent = append(sent, docker)
		return status, `{"next":"n"}`
	})
	beat(t, a, reportEvery, true)
	beat(t, a, reportEvery, true)
	a.docker = "something else"
	status = 502
	beat(t, a, reportEvery, true)
	status = 200
	beat(t, a, reportEvery, true)
	beat(t, a, reportEvery, true)
	if want := []bool{true, false, true, true, false}; !equal(sent, want) {
		t.Errorf("sent %v, want %v", sent, want)
	}
}

func TestPackageVersions(t *testing.T) {
	found := dpkgVersions(strings.NewReader(`Package: docker-ce
Status: install ok installed
Version: 5:28.4.0-1~debian.13~trixie
Description: Docker
 Version: 9 is not this one

Package: redis-server
Status: deinstall ok config-files
Version: 5:7.0.15-1

Package: secret-tool
Status: install ok installed
Version: 1.0
`))
	if want := map[string]string{"docker-ce": "5:28.4.0-1~debian.13~trixie"}; !reflect.DeepEqual(found, want) {
		t.Errorf("%v", found)
	}
	for packaged, want := range map[string]string{
		"5:28.4.0-1~debian.13~trixie": "28.4.0", "1.26.3-3+deb13u1": "1.26.3", "v2.1": "2.1", "20.10.24+dfsg1-1": "20.10.24", "": "", "git": "",
	} {
		if got := plainVersion(packaged); got != want {
			t.Errorf("%q: %q, want %q", packaged, got, want)
		}
	}
}

func TestServicesOnlyGetWhatTheyNeed(t *testing.T) {
	lines := func(s service) []string { return strings.Split(fmt.Sprintf(s.unit, fileSystem), "\n") }
	for _, line := range []string{"User=dorack-agent", "CapabilityBoundingSet=", "ProtectSystem=strict"} {
		if !slices.Contains(lines(reporter), line) {
			t.Errorf("the reporting service lacks %s", line)
		}
	}
	for _, line := range []string{"RestrictAddressFamilies=AF_UNIX", "CapabilityBoundingSet=", "NoNewPrivileges=yes", "ProtectSystem=strict"} {
		if !slices.Contains(lines(lister), line) {
			t.Errorf("the listing service lacks %s", line)
		}
	}
}
