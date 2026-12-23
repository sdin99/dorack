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
	account = "dorack-agent"
	program = "/usr/local/bin/dorack-agent"
)

type service struct{ name, unit string }

func (s service) file() string { return "/etc/systemd/system/" + s.name + ".service" }

// The account can read its own key and what everybody can read.
var reporter = service{account, `[Unit]
Description=Dorack agent, reports the state of this host
Documentation=https://github.com/sdin99/sorack
Wants=network-online.target
After=network-online.target

[Service]
ExecStart=` + program + ` run
User=` + account + `
RestrictAddressFamilies=AF_INET AF_INET6 AF_NETLINK AF_UNIX
UMask=0077
` + limits}

// Root, but without what makes root powerful, and without a network. It only
// needs to own the socket. See docker.go.
var lister = service{account + "-docker", `[Unit]
Description=Dorack agent, lists the Docker containers of this host
Documentation=https://github.com/sdin99/sorack
After=docker.service

[Service]
ExecStart=` + program + ` list-containers
Group=` + account + `
RuntimeDirectory=` + account + `-docker
RuntimeDirectoryMode=0750
RestrictAddressFamilies=AF_UNIX
IPAddressDeny=any
UMask=0027
` + limits}

// Takes away what a program that only reads and sends never needs.
const limits = `Restart=on-failure
RestartSec=5
NoNewPrivileges=yes
CapabilityBoundingSet=
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
MemoryDenyWriteExecute=yes
SystemCallArchitectures=native
SystemCallFilter=@system-service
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
	docker := flags.Bool("docker", false, "list this host's Docker containers as well")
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
	if _, err := os.Stat(lister.file()); *docker || err == nil {
		if err := listDocker(); err != nil {
			return fmt.Errorf("%w\nOnly the list of containers is missing. After fixing this, run \"dorack-agent docker on\"", err)
		}
	}
	return nil
}

func switchDocker(args []string) error {
	if len(args) != 1 || (args[0] != "on" && args[0] != "off") {
		return errors.New("say \"docker on\" or \"docker off\"")
	}
	if err := ready(); err != nil {
		return err
	}
	if args[0] == "off" {
		if err := errors.Join(remove(lister), command("systemctl", "daemon-reload")); err != nil {
			return err
		}
		fmt.Println("The containers of this host are no longer listed.")
		return nil
	}
	if _, err := readConfig(configFile); err != nil {
		return err
	}
	return listDocker()
}

func listDocker() error {
	if _, err := os.Stat(lister.file()); err != nil { // not on already
		if _, err := os.Stat(dockerSocket); err != nil {
			return errors.New("Docker was not found on this host; there is no " + dockerSocket)
		}
	}
	if err := start(lister); err != nil {
		return err
	}
	fmt.Println("The containers of this host are listed too.")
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
	return start(reporter)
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

func start(s service) error {
	for _, sandbox := range []string{fileSystem, ""} {
		if err := replace(s.file(), fmt.Appendf(nil, s.unit, sandbox), 0o644); err != nil {
			return err
		}
		for _, args := range [][]string{{"daemon-reload"}, {"enable", "--quiet", s.name}, {"restart", s.name}} {
			if err := command("systemctl", args...); err != nil {
				return err
			}
		}
		up, status := settle(s.name)
		if up {
			return nil
		}
		if status != namespaceFailed {
			break
		}
	}
	return errors.New("the service does not stay up; see: journalctl -u " + s.name)
}

// settle waits until the service has run for a moment. If it has not, the exit
// status says why.
func settle(name string) (up bool, status string) {
	for range 3 {
		time.Sleep(time.Second)
		out, err := exec.Command("systemctl", "show", "--property=ActiveState,ExecMainStatus", name).Output()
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
	for _, s := range []service{lister, reporter} {
		if err := remove(s); err != nil {
			return err
		}
	}
	errs := []error{os.RemoveAll(filepath.Dir(configFile))}
	if err := os.Remove(program); !errors.Is(err, os.ErrNotExist) {
		errs = append(errs, err)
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

func remove(s service) error {
	if _, err := os.Stat(s.file()); err != nil {
		return nil
	}
	if err := command("systemctl", "disable", "--now", "--quiet", s.name); err != nil {
		return err
	}
	return os.Remove(s.file())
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
