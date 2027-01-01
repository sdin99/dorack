package main

import (
	"errors"
	"os"
	"strings"
	"testing"
)

func TestTheServiceSeesOnlyTheFolderOfDorack(t *testing.T) {
	for folder, home := range map[string]bool{"/srv/dorack": false, "/homes/dorack": false, "/home/somebody/dorack": true, "/root": true} {
		s, sandbox := dorackUpdater.in(folder)
		if !strings.Contains(s.unit, "\nWorkingDirectory="+folder+"\n") || strings.Contains(s.unit, "@FOLDER@") || !strings.Contains(sandbox, "\nReadWritePaths="+folder+"\n") {
			t.Errorf("%s: %s%s", folder, s.unit, sandbox)
		}
		if strings.Contains(sandbox, "ProtectHome=tmpfs\nBindPaths="+folder+"\n") != home || strings.Contains(sandbox, "ProtectHome=yes") == home {
			t.Errorf("%s: %s", folder, sandbox)
		}
	}
	for _, folder := range []string{"/srv/my dorack", "/srv/a:b", "/srv/%h", `/srv/a"b`} {
		if !awkward.MatchString(folder) {
			t.Error("not refused:", folder)
		}
	}
}

func TestWhoCouldUseAnUpdate(t *testing.T) {
	folder := t.TempDir()
	if os.Getuid() != 0 {
		t.Skip("only root can give a folder away")
	}
	for _, c := range []struct {
		owner int
		mode  os.FileMode
		want  string
	}{{0, 0o755, ""}, {0, 0o775, ""}, {0, 0o777, "everybody on this host"}, {54321, 0o755, "the user 54321"}, {54321, 0o770, "the group 54321"}} {
		if err := errors.Join(os.Chown(folder, c.owner, c.owner), os.Chmod(folder, c.mode)); err != nil {
			t.Fatal(err)
		}
		if got := writersOf(folder); got != c.want {
			t.Errorf("%+v: %q", c, got)
		}
	}
}
