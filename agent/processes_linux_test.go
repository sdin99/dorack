package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestProcessFiles(t *testing.T) {
	stat := func(name string) []byte {
		return []byte("42 (" + name + ") S 1 42 42 0 -1 4194560 100 0 0 0 250 50 0 0 20 0 1 0 777 1000 5 18446744073709551615\n")
	}
	status := []byte("Name:\tx\nVmRSS:\t  300 kB\nRssAnon:\t     100 kB\nRssFile:\t     150 kB\nRssShmem:\t      50 kB\n")
	for cgroup, want := range map[string]running{
		"0::/system.slice/nginx.service\n":                                                                 {service: "nginx"},
		"0::/user.slice/user-1000.slice/user@1000.service/app.slice/pipewire.service\n":                    {service: "pipewire"},
		"0::/system.slice/docker-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.scope\n": {container: true},
		"0::/init.scope\n": {},
		"":                 {},
	} {
		want.id, want.name, want.cpu, want.private, want.shared = "42/777", "a) R 1 (b", 3*time.Second, 100<<10, 200<<10
		if got, ok := readProcess("42", stat("a) R 1 (b"), status, []byte(cgroup)); !ok || got != want {
			t.Errorf("%q: %+v, want %+v", cgroup, got, want)
		}
	}
	if _, ok := readProcess("42", stat("kworker/0:1"), []byte("Name:\tkworker/0:1\n"), nil); ok {
		t.Error("a part of the kernel counts as a program")
	}
	if _, ok := readProcess("42", nil, nil, nil); ok {
		t.Error("a process that has ended counts")
	}
	// Mounted with hidepid=2, only the account's own processes are there.
	proc := t.TempDir()
	os.MkdirAll(filepath.Join(proc, "42"), 0o755)
	os.WriteFile(filepath.Join(proc, "42", "stat"), stat("self"), 0o644)
	if _, hidden := processesIn(proc); !hidden {
		t.Error("a partial list passes for the whole one")
	}
}

func TestCountersOfCardsAndDisks(t *testing.T) {
	table := `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 9 1 0 0 0 0 0 0 9 1 0 0 0 0 0 0
  eth0: 1000 1 0 0 0 0 0 0 200 1 0 0 0 0 0 0
docker0: 50 1 0 0 0 0 0 0 60 1 0 0 0 0 0 0
tailscale0:300 1 0 0 0 0 0 0 40 1 0 0 0 0 0 0
`
	check := func(what string, real func(string) bool, wantIn, wantOut uint64) {
		t.Helper()
		in, out := cardBytes(table, real)
		if in == nil || *in != wantIn || *out != wantOut {
			t.Error(what, in, out)
		}
	}
	check("real cards only", func(card string) bool { return card == "eth0" }, 1000, 200)
	check("in a container", func(string) bool { return false }, 1300, 240)
	disks := " 259 0 nvme0n1 10 0 8 1 20 0 16 1 0 1 1\n 259 1 nvme0n1p1 10 0 8 1 20 0 16 1 0 1 1\n 253 0 dm-0 10 0 8 1 20 0 16 1 0 1 1\n"
	read, written := diskBytes(disks, func(disk string) bool { return disk == "nvme0n1" })
	if read == nil || *read != 4096 || *written != 8192 {
		t.Error("disk", read, written)
	}
	if read, _ := diskBytes(disks, func(string) bool { return false }); read != nil {
		t.Error("a disk that is not there")
	}
}
