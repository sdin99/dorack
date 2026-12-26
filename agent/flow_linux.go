package main

import (
	"os"
	"strconv"
	"strings"
)

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// Inside a container the kernel counts for the whole host.
func inContainer() bool { return exists("/run/systemd/container") }

func readCounters() counters {
	var c counters
	raw, _ := os.ReadFile("/proc/net/dev")
	c.netIn, c.netOut = cardBytes(string(raw), func(card string) bool { return exists("/sys/class/net/" + card + "/device") })
	if !inContainer() {
		raw, _ = os.ReadFile("/proc/diskstats")
		c.diskRead, c.diskWrite = diskBytes(string(raw), func(disk string) bool { return exists("/sys/block/" + disk + "/device") })
	}
	return c
}

// cardBytes adds up the real cards. What goes through a bridge or a VPN goes
// through one of them too. A container has none, so there every card counts.
func cardBytes(table string, real func(card string) bool) (*uint64, *uint64) {
	var in, out [2]uint64
	var found [2]bool
	for line := range strings.Lines(table) {
		card, rest, ok := strings.Cut(line, ":")
		card = strings.TrimSpace(card)
		f := strings.Fields(rest)
		if !ok || card == "lo" || len(f) < 9 {
			continue
		}
		kind := 0
		if !real(card) {
			if kind = 1; guests.MatchString(card) {
				continue
			}
		}
		received, _ := strconv.ParseUint(f[0], 10, 64)
		sent, _ := strconv.ParseUint(f[8], 10, 64)
		in[kind], out[kind], found[kind] = in[kind]+received, out[kind]+sent, true
	}
	if found[0] {
		return total(in[0], out[0], true)
	}
	return total(in[1], out[1], found[1])
}

// diskBytes adds up whole disks. Partitions, RAID and LVM lie on top of them.
func diskBytes(table string, real func(disk string) bool) (*uint64, *uint64) {
	var read, written uint64
	found := false
	for line := range strings.Lines(table) {
		f := strings.Fields(line)
		if len(f) < 10 || !real(f[2]) {
			continue
		}
		from, _ := strconv.ParseUint(f[5], 10, 64)
		to, _ := strconv.ParseUint(f[9], 10, 64)
		read, written, found = read+from*512, written+to*512, true // a sector here is always 512 bytes
	}
	return total(read, written, found)
}

func readOOMKills() *uint64 {
	if inContainer() {
		return nil
	}
	raw, _ := os.ReadFile("/proc/vmstat")
	for line := range strings.Lines(string(raw)) {
		if value, found := strings.CutPrefix(line, "oom_kill "); found {
			if count, err := strconv.ParseUint(strings.TrimSpace(value), 10, 64); err == nil {
				return &count
			}
		}
	}
	return nil
}
