package main

import (
	"strings"
	"testing"
)

func TestDisksOfThisComputer(t *testing.T) {
	list := new(disks).read()
	if len(list) == 0 || !list[0].System || !strings.HasSuffix(list[0].Path, ":") || list[0].Total == 0 || list[0].Used > list[0].Total {
		t.Fatal(list)
	}
	for i, one := range list {
		t.Log(one.Path, one.Label, one.State, one.Used>>30, one.Total>>30)
		if i > 0 && (one.System || strings.HasSuffix(one.Path, `\`)) {
			t.Error(one)
		}
	}
	if d := measure(disk{Path: `C:\not\here`}); d.State != "silent" {
		t.Error(d)
	}
}
