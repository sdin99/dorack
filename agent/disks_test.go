package main

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestADiskThatHangsHoldsNothingUp(t *testing.T) {
	var d disks
	asked := make(chan string, 9)
	stuck := make(chan struct{})
	measure := func(one disk) disk {
		asked <- one.Path
		if one.Path == "/slow" {
			<-stuck
		}
		one.Used, one.Total = 1, 2
		return one
	}
	look := func() string {
		text := ""
		for _, one := range d.ask([]disk{{Path: "/", System: true}, {Path: "/home", State: "hidden"}, {Path: "/slow"}}, measure, 50*time.Millisecond) {
			text += fmt.Sprintf("%s %s %d;", one.Path, one.State, one.Total)
		}
		return text
	}
	const without = "/  2;/home hidden 0;/slow silent 0;"
	if got := look(); got != without {
		t.Error(got)
	}
	// It has not answered yet, so it is not asked a second time.
	if got := look(); got != without || len(asked) != 3 {
		t.Error(got, len(asked))
	}
	close(stuck)
	for range 100 {
		if d.lock.Lock(); len(d.waiting) == 0 {
			d.lock.Unlock()
			break
		}
		d.lock.Unlock()
		time.Sleep(10 * time.Millisecond)
	}
	if got := look(); got != "/  2;/home hidden 0;/slow  2;" {
		t.Error(got)
	}
}

func TestDatasetsOfAPoolShareItsSpace(t *testing.T) {
	const gib = 1 << 30
	of := func(path, pool string, used, free uint64) disk {
		return disk{Path: path, pool: pool, Used: used * gib, free: free * gib, Total: (used + free) * gib}
	}
	system := of("/", "rpool", 10, 90)
	system.System = true
	list := pooled([]disk{system, of("/rpool", "rpool", 1, 90), of("/tank/photo", "tank", 300, 500), of("/tank", "tank", 0, 500),
		of("/tank/mail", "tank", 5, 20), of("/srv", "", 1, 500)}) // mail has a quota
	got := ""
	for _, one := range list {
		got += fmt.Sprintf("%s %d/%d;", one.Path, one.Used/gib, one.Total/gib)
	}
	if want := "/ 11/101;/tank 300/800;/tank/mail 5/25;/srv 1/501;"; got != want {
		t.Errorf("%s, want %s", got, want)
	}
	if !list[0].System {
		t.Error("the system lost its disk")
	}
}

func TestNoMoreDisksThanDorackTakes(t *testing.T) {
	var all []disk
	for i := range 40 {
		all = append(all, disk{Path: fmt.Sprintf("/d%02d%s", i, strings.Repeat("x", 200)), Total: uint64(i + 1)})
	}
	all = append(all, disk{Path: "/", System: true})
	list := most(all)
	if len(list) != disksMost || list[0].Path != "/" || !strings.HasPrefix(list[1].Path, "/d09") || len(list[1].Path) != 128 {
		t.Error(len(list), list[0], list[1])
	}
}

func TestHomeIsShownAsTheServiceSeesIt(t *testing.T) {
	list := withoutHome([]disk{{Path: "/", Total: 9}, {Path: "/home", Total: 9}, {Path: "/homes", Total: 9}, {Path: "/home/a/b", Total: 9}, {Path: "C:", Total: 9}})
	for i, hidden := range []bool{false, true, false, true, false} {
		if (list[i].State == "hidden") != hidden || (list[i].Total == 0) != hidden {
			t.Error(list[i])
		}
	}
}
