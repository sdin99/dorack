package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	account  = "dorack-agent"
	program  = "/usr/local/bin/dorack-agent"
	unitFile = "/etc/systemd/system/dorack-agent.service"
)

// The account can read its own key and what everybody can read. The rest takes
// away what a program that only reads and sends never needs.
const unit = `[Unit]
Description=Dorack agent, reports the state of this host
Documentation=https://github.com/sdin99/sorack
Wants=network-online.target
After=network-online.target

[Service]
ExecStart=` + program + ` run
User=` + account + `
Restart=on-failure
RestartSec=5
NoNewPrivileges=yes
CapabilityBoundingSet=
RestrictAddressFamilies=AF_INET AF_INET6 AF_NETLINK AF_UNIX
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
MemoryDenyWriteExecute=yes
SystemCallArchitectures=native
SystemCallFilter=@system-service
UMask=0077
%s
[Install]
WantedBy=multi-user.target
`

// These need a private view of the file system, which some LXC containers do
// not allow. There the service cannot start with them.
const fileSystem = `ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectControlGroups=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
`

const namespaceFailed = "226" // systemd's exit status for that

func install(args []string) error {
	flags := flag.NewFlagSet("install", flag.ContinueOnError)
	address := flags.String("url", "", "address of Dorack")
	code := flags.String("code", "", "one-time code from the node's monitoring settings")
	if err := flags.Parse(args); err != nil {
		return errors.New("nothing was changed")
	}
	if err := ready(); err != nil {
		return err
	}
	if *address != "" {
		clean, err := checkURL(*address)
		if err != nil {
			return err
		}
		*address = clean
	}

	// Connect first. If that fails, this host stays exactly as it was.
	var saved config
	var err error
	if *code != "" {
		if *address == "" {
			return errors.New("--code needs --url as well")
		}
		saved, err = enroll(context.Background(), *address, *code)
	} else if saved, err = readConfig(configFile); err == nil && *address != "" {
		saved.URL = *address // Dorack moved
	}
	if err != nil {
		return err
	}
	if err := place(saved); err != nil {
		return fmt.Errorf("%w\nThe connection is saved. After fixing this, run \"dorack-agent install\" again without a code", err)
	}
	fmt.Println("This host now reports to", saved.URL)
	if strings.HasPrefix(saved.URL, "http://") {
		fmt.Println("Note: over http others on the network can read the reports, though not forge them.")
	}
	return nil
}

func ready() error {
	if os.Geteuid() != 0 {
		return errors.New("run this as root, for example with sudo")
	}
	if _, err := os.Stat("/run/systemd/system"); err != nil {
		return errors.New("this host does not run systemd, which the agent needs")
	}
	for _, tool := range []string{"systemctl", "useradd", "userdel"} {
		if _, err := exec.LookPath(tool); err != nil {
			return fmt.Errorf("%s is missing on this host", tool)
		}
	}
	return nil
}

func place(saved config) error {
	// Save the connection before anything else can fail. The code is spent.
	folder := filepath.Dir(configFile)
	if err := os.MkdirAll(folder, 0o750); err != nil {
		return err
	}
	raw, err := json.Marshal(saved)
	if err != nil {
		return err
	}
	if err := replace(configFile, raw, 0o600); err != nil {
		return err
	}
	if _, err := user.Lookup(account); err != nil {
		if err := command("useradd", "--system", "--user-group", "--no-create-home", "--home-dir", "/nonexistent",
			"--shell", "/usr/sbin/nologin", "--comment", "Dorack agent", account); err != nil {
			return err
		}
	}
	group, err := user.LookupGroup(account)
	if err != nil {
		return err
	}
	gid, err := strconv.Atoi(group.Gid)
	if err != nil {
		return err
	}
	// Root writes, the service only reads.
	for path, mode := range map[string]os.FileMode{folder: 0o750, configFile: 0o640} {
		if err := errors.Join(os.Chown(path, 0, gid), os.Chmod(path, mode)); err != nil {
			return err
		}
	}
	if err := placeProgram(); err != nil {
		return err
	}
	return start()
}

func placeProgram() error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if self == program {
		return nil
	}
	raw, err := os.ReadFile(self)
	if err != nil {
		return err
	}
	return replace(program, raw, 0o755)
}

func start() error {
	for _, sandbox := range []string{fileSystem, ""} {
		if err := replace(unitFile, fmt.Appendf(nil, unit, sandbox), 0o644); err != nil {
			return err
		}
		for _, args := range [][]string{{"daemon-reload"}, {"enable", "--quiet", account}, {"restart", account}} {
			if err := command("systemctl", args...); err != nil {
				return err
			}
		}
		up, status := settle()
		if up {
			return nil
		}
		if status != namespaceFailed {
			break
		}
	}
	return errors.New("the service does not stay up; see: journalctl -u dorack-agent")
}

// settle waits until the service has run for a moment. If it has not, the exit
// status says why.
func settle() (up bool, status string) {
	for range 3 {
		time.Sleep(time.Second)
		out, err := exec.Command("systemctl", "show", "--property=ActiveState,ExecMainStatus", account).Output()
		if err != nil || !strings.Contains(string(out), "ActiveState=active\n") {
			_, rest, _ := strings.Cut(string(out), "ExecMainStatus=")
			status, _, _ = strings.Cut(rest, "\n")
			return false, status
		}
	}
	return true, ""
}

func uninstall() error {
	if err := ready(); err != nil {
		return err
	}
	// Carry on past what is already gone, so a second try can finish the first.
	if _, err := os.Stat(unitFile); err == nil {
		if err := command("systemctl", "disable", "--now", "--quiet", account); err != nil {
			return err
		}
	}
	errs := []error{os.RemoveAll(filepath.Dir(configFile))}
	for _, path := range []string{unitFile, program} {
		if err := os.Remove(path); !errors.Is(err, os.ErrNotExist) {
			errs = append(errs, err)
		}
	}
	errs = append(errs, command("systemctl", "daemon-reload"))
	if _, err := user.Lookup(account); err == nil {
		errs = append(errs, command("userdel", account))
	}
	if err := errors.Join(errs...); err != nil {
		return err
	}
	fmt.Println("The agent is removed. Disconnect this host in Dorack too, or it will be reported as lost.")
	return nil
}

// replace writes a file completely or not at all.
func replace(path string, content []byte, mode os.FileMode) error {
	next := path + ".next"
	defer os.Remove(next)
	if err := errors.Join(os.WriteFile(next, content, mode), os.Chmod(next, mode)); err != nil {
		return err
	}
	return os.Rename(next, path)
}

func command(name string, args ...string) error {
	out, err := exec.Command(name, args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s %s: %w %s", name, args[0], err, strings.TrimSpace(string(out)))
	}
	return nil
}
