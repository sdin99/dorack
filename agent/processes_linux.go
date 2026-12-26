package main

import (
	"bytes"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// listProcesses reads three files of each. The kernel's own have no memory and
// are left out.
func listProcesses() (list []running, hidden bool) { return processesIn("/proc") }

func processesIn(proc string) (list []running, hidden bool) {
	// Mounted with hidepid, not even the first one can be read.
	if _, err := os.ReadFile(filepath.Join(proc, "1", "stat")); err != nil {
		return nil, true
	}
	folders, _ := os.ReadDir(proc)
	for _, folder := range folders {
		if _, err := strconv.Atoi(folder.Name()); err != nil {
			continue
		}
		read := func(name string) []byte {
			raw, _ := os.ReadFile(filepath.Join(proc, folder.Name(), name))
			return raw // empty if it has ended by now
		}
		p, ok := readProcess(folder.Name(), read("stat"), read("status"), read("cgroup"))
		if ok {
			list = append(list, p)
		}
	}
	return list, false
}

// Clock ticks per second, the same on every system Linux runs on.
const tick = time.Second / 100

func readProcess(number string, stat, status, cgroup []byte) (running, bool) {
	// A program chooses its own name, brackets included. The last one ends it.
	open, end := bytes.IndexByte(stat, '('), bytes.LastIndexByte(stat, ')')
	if open < 0 || end < open {
		return running{}, false
	}
	f := strings.Fields(string(stat[end+1:]))
	if len(f) < 20 {
		return running{}, false
	}
	user, _ := strconv.ParseInt(f[11], 10, 64)
	system, _ := strconv.ParseInt(f[12], 10, 64)
	p := running{id: number + "/" + f[19], name: string(stat[open+1 : end]), cpu: time.Duration(user+system) * tick}
	for line := range strings.Lines(string(status)) {
		field, value, _ := strings.Cut(line, ":")
		if field != "RssAnon" && field != "RssFile" && field != "RssShmem" {
			continue
		}
		kilobytes, _ := strconv.ParseUint(strings.TrimSuffix(strings.TrimSpace(value), " kB"), 10, 64)
		if field == "RssAnon" {
			p.private = kilobytes << 10
		} else {
			p.shared += kilobytes << 10
		}
	}
	if p.private+p.shared == 0 {
		return running{}, false
	}
	if found := unitOf.FindAllSubmatch(cgroup, -1); found != nil {
		p.service = string(found[len(found)-1][1])
	} else if containerIn.Match(cgroup) {
		p.container = true
	}
	return p, true
}

var (
	unitOf      = regexp.MustCompile(`/([^/\n]+)\.service`)
	containerIn = regexp.MustCompile(`[0-9a-f]{64}`)
)
