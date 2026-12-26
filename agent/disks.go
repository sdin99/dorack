package main

import (
	"cmp"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	disksEvery = time.Minute
	disksMost  = 32
	diskWait   = 2 * time.Second
)

// disk is a place where files are kept, such as a partition. Its path and how
// full it is, never what is on it.
type disk struct {
	Path   string `json:"path"` // /srv/photo, D:
	Label  string `json:"label,omitempty"`
	System bool   `json:"system,omitempty"` // the one the system itself is on
	Used   uint64 `json:"used,omitempty"`
	Total  uint64 `json:"total,omitempty"`
	// Why nothing is known. hidden: this service may not look there, see
	// "home on", denied: its account may not, silent: it does not answer
	State string `json:"state,omitempty"`

	pool string // of ZFS
	free uint64
}

// disks remembers which of them has not answered yet. A drive that is failing
// can take minutes, and would hold up every report. So nobody waits for it, and
// it is not asked again before it has answered.
type disks struct {
	lock    sync.Mutex
	waiting map[string]bool
}

func (d *disks) read() []disk { return d.ask(findDisks(), measure, diskWait) }

func (d *disks) ask(found []disk, measure func(disk) disk, wait time.Duration) []disk {
	type answer struct {
		i int
		disk
	}
	answers := make(chan answer, len(found))
	asked := 0
	d.lock.Lock()
	if d.waiting == nil {
		d.waiting = map[string]bool{}
	}
	for i, one := range found {
		if one.State != "" {
			continue
		}
		found[i].State = "silent" // until it answers
		if d.waiting[one.Path] {
			continue
		}
		d.waiting[one.Path] = true
		asked++
		go func() {
			said := measure(one)
			d.lock.Lock()
			delete(d.waiting, one.Path)
			d.lock.Unlock()
			answers <- answer{i, said}
		}()
	}
	d.lock.Unlock()
	late := time.After(wait)
	for asked > 0 {
		select {
		case a := <-answers:
			found[a.i] = a.disk
			asked--
		case <-late:
			asked = 0
		}
	}
	return most(pooled(found))
}

// pooled makes one of the file systems that share the space of a ZFS pool. Each
// of them says that all of what is left is its own. One with a quota has less.
func pooled(all []disk) []disk {
	var list []disk
	for _, one := range all {
		i := slices.IndexFunc(list, func(other disk) bool {
			return one.pool != "" && one.pool == other.pool && one.State == "" && other.State == "" && near(one.free, other.free)
		})
		if i < 0 {
			list = append(list, one)
			continue
		}
		used := list[i].Used + one.Used
		if one.System || !list[i].System && len(one.Path) < len(list[i].Path) {
			list[i] = one
		}
		list[i].Used, list[i].Total = used, used+list[i].free
	}
	return list
}

// near allows for what was written between two questions.
func near(a, b uint64) bool { return max(a, b)-min(a, b) <= max(64<<20, max(a, b)/100) }

// most keeps the largest if there are too many, and the one of the system.
func most(list []disk) []disk {
	if len(list) > disksMost {
		slices.SortStableFunc(list, func(a, b disk) int { return cmp.Or(first(a, b), cmp.Compare(b.Total, a.Total)) })
		list = list[:disksMost]
	}
	slices.SortFunc(list, func(a, b disk) int { return cmp.Or(first(a, b), strings.Compare(a.Path, b.Path)) })
	for i := range list {
		list[i].Path, list[i].Label = clip(list[i].Path, 128), clip(list[i].Label, 128)
	}
	return list
}

// withoutHome says what the service sees. Whoever runs "show" sees more.
func withoutHome(list []disk) []disk {
	for i, one := range list {
		if one.Path == "/home" || one.Path == "/root" || strings.HasPrefix(one.Path, "/home/") || strings.HasPrefix(one.Path, "/root/") {
			list[i] = disk{Path: one.Path, State: "hidden"}
		}
	}
	return list
}

func first(a, b disk) int {
	switch {
	case a.System == b.System:
		return 0
	case a.System:
		return -1
	}
	return 1
}
