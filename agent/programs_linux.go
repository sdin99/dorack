package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"slices"
	"strings"
)

// The programs Dorack has a version field for, and the packages they come in.
// Nothing else that is installed here is looked up or sent.
var packages = map[string][]string{
	"containerd": {"containerd.io", "containerd"},
	"docker":     {"docker-ce", "docker.io", "moby-engine"},
	"grafana":    {"grafana", "grafana-enterprise"},
	"jellyfin":   {"jellyfin-server", "jellyfin"},
	"kubelet":    {"kubelet"},
	"nginx":      {"nginx"},
	"prometheus": {"prometheus"},
	"redis":      {"redis-server", "redis"},
}

// PostgreSQL packages carry their major version in the name: postgresql-17 on
// Debian, postgresql17-server from postgresql.org for Red Hat.
func init() {
	names := []string{"postgresql-server"}
	for major := 10; major < 30; major++ {
		names = append(names, fmt.Sprintf("postgresql-%d", major), fmt.Sprintf("postgresql%d-server", major))
	}
	packages["postgresql"] = names
}

func installed() map[string][]string {
	versions := map[string]string{}
	if file, err := os.Open("/var/lib/dpkg/status"); err == nil {
		defer file.Close()
		versions = dpkgVersions(file)
	} else if _, err := os.Stat("/usr/bin/rpm"); err == nil {
		args := []string{"-q", "--qf", "%{NAME} %{VERSION}\n"}
		for _, names := range packages {
			args = append(args, names...)
		}
		// It fails for every name that is not installed, and prints the others.
		out, _ := exec.Command("/usr/bin/rpm", args...).Output()
		for line := range strings.Lines(string(out)) {
			if parts := strings.Fields(line); len(parts) == 2 {
				versions[parts[0]] = parts[1]
			}
		}
	}
	found := map[string][]string{}
	for program, names := range packages {
		for _, name := range names {
			if v := versions[name]; v != "" {
				found[program] = append(found[program], v)
			}
		}
	}
	return found
}

// dpkgVersions reads the versions of the packages above from dpkg's own list.
func dpkgVersions(list io.Reader) map[string]string {
	wanted := map[string]bool{}
	for _, names := range packages {
		for _, name := range names {
			wanted[name] = true
		}
	}
	found := map[string]string{}
	var name string
	var installed bool
	lines := bufio.NewScanner(list)
	lines.Buffer(nil, 1<<20)
	for lines.Scan() {
		key, value, _ := strings.Cut(lines.Text(), ": ")
		switch key {
		case "Package":
			name, installed = value, false
		case "Status": // a removed package can leave its entry behind
			installed = slices.Contains(strings.Fields(value), "installed")
		case "Version":
			if installed && wanted[name] {
				found[name] = value
			}
		}
	}
	return found
}
