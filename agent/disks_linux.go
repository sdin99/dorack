package main

import (
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

// mount is a line of /proc/<process>/mountinfo.
type mount struct {
	device, path, kind, source string
	whole                      bool // not only a folder of it
	readOnly                   bool
}

func mountsOf(table string) []mount {
	var all []mount
	for line := range strings.Lines(table) {
		where, what, ok := strings.Cut(line, " - ")
		w, f := strings.Fields(where), strings.Fields(what)
		if !ok || len(w) < 6 || len(f) < 3 {
			continue
		}
		// The options of the mount itself come earlier. This service sees
		// everything read-only, whatever the file system allows.
		readOnly := slices.Contains(strings.Split(f[2], ","), "ro")
		all = append(all, mount{device: w[2], path: plainPath(w[4]), kind: f[0], source: plainPath(f[1]), whole: w[3] == "/", readOnly: readOnly})
	}
	return all
}

var escaped = regexp.MustCompile(`\\[0-7]{3}`)

// A space in a path is \040 there.
func plainPath(path string) string {
	return escaped.ReplaceAllStringFunc(path, func(code string) string {
		n, _ := strconv.ParseUint(code[1:], 8, 8)
		return string([]byte{byte(n)})
	})
}

// What container engines and Kubernetes mount for themselves, the partition the
// firmware starts from, snapshots, and the disks of the containers of Proxmox,
// which report for themselves.
var notDisks = regexp.MustCompile(`^/(etc|run|snap|proc|sys|dev)/|^/(boot/)?efi$|^/var/lib/(docker|containers|containerd|kubelet)/|/\.zfs/|/(subvol|basevol)-\d+-disk-\d+$`)

// Images of a CD or of an application. They are full by design.
var images = []string{"squashfs", "erofs", "iso9660", "udf", "cramfs", "romfs"}

// onDisk lists the kinds of file systems that need a disk. Those in memory, of
// the kernel, and of the network are marked with nodev.
func onDisk(kinds string) map[string]bool {
	real := map[string]bool{}
	for line := range strings.Lines(kinds) {
		if !strings.HasPrefix(line, "nodev") {
			real[strings.TrimSpace(line)] = true
		}
	}
	real["zfs"] = true // finds its disks itself
	for _, kind := range images {
		delete(real, kind)
	}
	return real
}

// disksOf picks the disks from what this host has mounted. What this service
// sees of it is another list: some of it is hidden from it.
func disksOf(host, own []mount, real map[string]bool, removable func(mount) bool) []disk {
	system := disk{Path: "/", System: true}
	var root mount
	for _, m := range own {
		if m.path == "/" {
			root = m
		}
	}
	if root.kind == "zfs" {
		system.pool = poolOf(root)
	}
	top := map[string]int{} // a later mount covers an earlier one
	for i, m := range host {
		top[m.path] = i
	}
	seen := map[string]string{}
	for _, m := range own {
		seen[m.path] = m.device
	}
	type choice struct {
		disk
		whole bool
	}
	best, order := map[string]choice{}, []string{}
	for i, m := range host {
		if m.path == "/" || top[m.path] != i || m.device == root.device || !real[m.kind] || m.readOnly || notDisks.MatchString(m.path) || removable(m) {
			continue
		}
		one := choice{disk{Path: m.path}, m.whole}
		if m.kind == "zfs" {
			one.pool = poolOf(m)
		}
		if seen[m.path] != m.device {
			one.State = "hidden"
		}
		// The same disk can be in several places. Take one that can be looked
		// into, then the one where all of it is, then the shortest path.
		known, ok := best[m.device]
		if !ok {
			order = append(order, m.device)
		}
		better := len(one.Path) < len(known.Path)
		if known.whole != one.whole {
			better = one.whole
		}
		if (known.State == "") != (one.State == "") {
			better = one.State == ""
		}
		if !ok || better {
			best[m.device] = one
		}
	}
	list := []disk{system}
	for _, device := range order {
		list = append(list, best[device].disk)
	}
	return list
}

func poolOf(m mount) string {
	pool, _, _ := strings.Cut(m.source, "/")
	return pool
}

func findDisks() []disk {
	raw, _ := os.ReadFile("/proc/self/mountinfo")
	own := mountsOf(string(raw))
	host := own
	if raw, err := os.ReadFile("/proc/1/mountinfo"); err == nil && len(raw) > 0 {
		host = mountsOf(string(raw))
	}
	kinds, _ := os.ReadFile("/proc/filesystems")
	return disksOf(host, own, onDisk(string(kinds)), removable)
}

// A USB stick comes and goes. A hard disk on USB does not call itself removable.
func removable(m mount) bool {
	for _, link := range []string{"/sys/dev/block/" + m.device, "/sys/class/block/" + filepath.Base(m.source)} {
		place, err := filepath.EvalSymlinks(link)
		if err != nil {
			continue
		}
		for _, file := range []string{place + "/removable", filepath.Dir(place) + "/removable"} { // a disk, or a part of it
			if raw, err := os.ReadFile(file); err == nil {
				return strings.TrimSpace(string(raw)) == "1"
			}
		}
	}
	return false
}

// The share in use comes out as df shows it. Blocks that are reserved for root
// count neither as used nor as space.
func measure(d disk) disk {
	var s unix.Statfs_t
	err := unix.Statfs(d.Path, &s)
	switch {
	case errors.Is(err, unix.EACCES) || errors.Is(err, unix.EPERM):
		d.State = "denied"
	case err != nil || s.Blocks < s.Bfree:
		d.State = "silent"
	default:
		block := uint64(s.Bsize)
		d.free = s.Bavail * block
		d.Used = (s.Blocks - s.Bfree) * block
		d.Total = d.Used + d.free
	}
	return d
}

// The disk of the system alone goes into every report.
func readDisk() (used, total uint64) {
	d := measure(disk{Path: "/"})
	return d.Used, d.Total
}
