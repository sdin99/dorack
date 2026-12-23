package main

import (
	"bufio"
	"io"
	"os"
	"os/exec"
	"regexp"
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

func readPrograms() map[string]string {
	installed := map[string]string{}
	if file, err := os.Open("/var/lib/dpkg/status"); err == nil {
		defer file.Close()
		installed = dpkgVersions(file)
	} else if _, err := os.Stat("/usr/bin/rpm"); err == nil {
		args := []string{"-q", "--qf", "%{NAME} %{VERSION}\n"}
		for _, names := range packages {
			args = append(args, names...)
		}
		// It fails for every name that is not installed, and prints the others.
		out, _ := exec.Command("/usr/bin/rpm", args...).Output()
		for line := range strings.Lines(string(out)) {
			if parts := strings.Fields(line); len(parts) == 2 {
				installed[parts[0]] = parts[1]
			}
		}
	}
	found := map[string]string{}
	for program, names := range packages {
		for _, name := range names {
			if v := plainVersion(installed[name]); v != "" {
				found[program] = v
				break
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

// 5:28.4.0-1~debian.13~trixie is version 28.4.0, packaged for Debian.
var upstream = regexp.MustCompile(`^(?:\d+:)?v?(\d+(?:\.\d+)*)`)

func plainVersion(packaged string) string {
	if m := upstream.FindStringSubmatch(packaged); m != nil {
		return m[1]
	}
	return ""
}
