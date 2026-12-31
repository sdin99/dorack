package main

import (
	"encoding/json"
	"errors"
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
	// A folder of its own, so that the service that updates the program can
	// write there and nowhere else. "bin" gives it the right SELinux label.
	home        = "/usr/local/lib/dorack-agent"
	program     = home + "/bin/dorack-agent"
	shortcut    = "/usr/local/bin/dorack-agent"
	configFile  = "/etc/dorack-agent/agent.json"
	listsDocker = true
	retry       = `run "dorack-agent install" again without a code`
)

const usage = `dorack-agent reports the state of this host to Dorack.

  dorack-agent install --url https://dorack.example.com --code XXXX-XXXX-XXXX
                          connect this host and start the service
                          add --docker to list this host's containers as well,
                          --processes for the programs that use it the most,
                          --updates to let Dorack update this agent
  dorack-agent install    start the service again after an update
                          add --gpu off to leave the GPUs of this host out
  dorack-agent docker on  list this host's containers; "docker off" stops that
                          "processes on" and "updates on" work alike
  dorack-agent dorack on  if Dorack itself runs on this host, let it be updated
                          with the button on its page; "dorack off" stops that
  dorack-agent home on    tell how full a /home of its own is, which the service
                          cannot see otherwise; "home off" stops that
  dorack-agent uninstall  stop the service and remove everything
  dorack-agent show       print what would be sent
  dorack-agent version
`

var more = map[string]func(args []string) error{
	"docker": switchDocker,
	"home":   change("home", func(saved *config, on bool) { saved.Home = on }, sayHome),
	"dorack": switchDorack,
	// the second service
	"list-containers": func([]string) error { return untilStopped(listContainers) },
	// the third
	"apply-update": func([]string) error { return applyUpdate() },
	// the fourth, see dorack_linux.go
	"apply-dorack-update": func([]string) error { return applyDorackUpdate() },
}

func run() error { return untilStopped(serve) }

type service struct {
	name, unit string
	nvidia     bool // may use NVIDIA cards
	home       bool // may look into /home
}

func (s service) file() string { return "/etc/systemd/system/" + s.name + ".service" }

// The account can read its own key and what everybody can read.
var reporter = service{name: account, unit: `[Unit]
Description=Dorack agent, reports the state of this host
Documentation=https://github.com/sdin99/dorack
Wants=network-online.target
After=network-online.target nvidia-persistenced.service

[Service]
ExecStart=` + program + ` run
User=` + account + `
RuntimeDirectory=` + account + `
RestrictAddressFamilies=AF_INET AF_INET6 AF_NETLINK AF_UNIX
UMask=0077
` + limits}

// Root, but without what makes root powerful, and without a network. It only
// needs to own the socket. See docker_linux.go.
var lister = service{name: account + "-docker", unit: `[Unit]
Description=Dorack agent, lists the Docker containers of this host
Documentation=https://github.com/sdin99/dorack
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
` + confined + `
[Install]
WantedBy=multi-user.target
`

const confined = `NoNewPrivileges=yes
CapabilityBoundingSet=
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
MemoryDenyWriteExecute=yes
SystemCallArchitectures=native
SystemCallFilter=@system-service
%s`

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

// Where there is an NVIDIA driver, its devices are the only ones left to use.
func (s service) sandbox() string {
	limits := fileSystem
	if s.home {
		limits = strings.Replace(limits, "ProtectHome=yes\n", "ProtectHome=read-only\n", 1)
	}
	if !s.nvidia {
		return limits
	}
	devices := "DevicePolicy=closed\nDeviceAllow=char-nvidia* rw\n"
	if _, err := os.Stat("/dev/dxg"); err == nil { // under WSL
		devices += "DeviceAllow=/dev/dxg rw\n"
	}
	return strings.Replace(limits, "PrivateDevices=yes\n", devices, 1)
}

const namespaceFailed = "226" // systemd's exit status for that

// finish adds the second service where it was asked for or was there before.
func finish(docker bool) error {
	if _, err := os.Stat(lister.file()); docker || err == nil {
		if err := listDocker(); err != nil {
			return fmt.Errorf("%w\nOnly the list of containers is missing. After fixing this, run \"dorack-agent docker on\"", err)
		}
	}
	return nil
}

func sayHome(_ config, on bool) error {
	if on {
		fmt.Println("The agent now sees /home and reports how full it is. It opens no files there, but it could read those that everybody on this host may read.")
	} else {
		fmt.Println("The agent no longer sees /home.")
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
	s := reporter
	s.nvidia, s.home = !saved.NoGPU && nvidiaSMI() != "", saved.Home
	return start(s)
}

func placeProgram() error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if self != program {
		raw, err := os.ReadFile(self)
		if err != nil {
			return err
		}
		if err := errors.Join(os.MkdirAll(filepath.Dir(program), 0o755), replace(program, raw, 0o755)); err != nil {
			return err
		}
	}
	if label, err := exec.LookPath("restorecon"); err == nil {
		exec.Command(label, "-RF", home).Run() // without SELinux there is nothing to do
	}
	// Before 0.4.0 the program itself was here.
	next := shortcut + ".next"
	os.Remove(next)
	return errors.Join(os.Symlink(program, next), os.Rename(next, shortcut))
}

func start(s service) error {
	for _, sandbox := range []string{s.sandbox(), ""} {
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
	if err := errors.Join(ready(), dorackBusy()); err != nil {
		return err
	}
	// Carry on past what is already gone, so a second try can finish the first.
	for _, s := range []service{lister, reporter} {
		if err := remove(s); err != nil {
			return err
		}
	}
	errs := []error{forbidUpdates(), forbidDorack(), os.RemoveAll(filepath.Dir(configFile)), os.RemoveAll(home)}
	if err := os.Remove(shortcut); !errors.Is(err, os.ErrNotExist) {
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

func command(name string, args ...string) error {
	out, err := exec.Command(name, args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s %s: %w %s", name, args[0], err, strings.TrimSpace(string(out)))
	}
	return nil
}
