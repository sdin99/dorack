package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const (
	updateSocket = "/run/dorack-agent-update.sock"
	updateFolder = "/var/lib/dorack-agent-update"
	attemptsFile = updateFolder + "/attempts.json"
	arrivedFile  = "/run/dorack-agent/version"
	// The last program that is known to work. It is the one that updates, so a
	// new one that does not even start can always be taken back.
	proven = home + "/bin/dorack-agent-proven"
)

// Root, without a network. It starts when the agent connects to its socket,
// which nobody else can, reads one release from it, and ends. The agent
// fetches the release, because that needs a network and no rights.
//
// To start the agent again it must reach systemd, and whoever can do that as
// root can do anything. So what it reads before it has checked the signature
// is one short line.
var updater = service{name: account + "-update", unit: `[Unit]
Description=Dorack agent, installs a newer official release
Documentation=https://github.com/sdin99/dorack
Requires=` + account + `-update.socket
After=` + account + `-update.socket
StartLimitIntervalSec=0

[Service]
ExecStart=` + proven + ` apply-update
StateDirectory=` + account + `-update
ReadWritePaths=` + home + `
RestrictAddressFamilies=AF_UNIX
IPAddressDeny=any
PrivateNetwork=yes
MemoryMax=300M
RuntimeMaxSec=5min
UMask=0022
` + confined + `
[Install]
# In case the power went out in the middle of an update.
WantedBy=multi-user.target
`}

const socketUnit = `[Unit]
Description=Dorack agent, takes requests to update %s
Documentation=https://github.com/sdin99/dorack

[Socket]
ListenStream=%s
SocketUser=` + account + `
SocketMode=0600
RemoveOnStop=yes
TriggerLimitBurst=0

[Install]
WantedBy=sockets.target
`

func (s service) socket() string { return "/etc/systemd/system/" + s.name + ".socket" }

func allowUpdates() error {
	if err := prove(); err != nil {
		return err
	}
	return onRequest(updater, updater.sandbox(), "it", updateSocket)
}

// onRequest sets a service up that runs when the agent asks for it. It is run
// once to see whether it can start here. Without a request it ends soon.
func onRequest(s service, sandbox, what, socket string) error {
	for _, sandbox := range []string{sandbox, ""} {
		unit := s.unit
		if sandbox == "" {
			unit = strings.Replace(unit, "PrivateNetwork=yes\n", "", 1) // it needs a namespace too
		}
		if err := errors.Join(replace(s.file(), fmt.Appendf(nil, unit, sandbox), 0o644), replace(s.socket(), fmt.Appendf(nil, socketUnit, what, socket), 0o644)); err != nil {
			return err
		}
		for _, args := range [][]string{{"daemon-reload"}, {"enable", "--quiet", s.name + ".service", s.name + ".socket"},
			{"restart", s.name + ".socket"}, {"restart", s.name + ".service"}} {
			if err := command("systemctl", args...); err != nil {
				return err
			}
		}
		status := ended(s.name)
		if status == "0" {
			return nil
		}
		if status != namespaceFailed {
			break
		}
	}
	return errors.New("the service for updates does not start; see: journalctl -u " + s.name)
}

func ended(name string) (status string) {
	for range 60 {
		time.Sleep(500 * time.Millisecond)
		out, _ := exec.Command("systemctl", "show", "--property=ActiveState,ExecMainStatus", name).Output()
		if strings.Contains(string(out), "ActiveState=inactive\n") || strings.Contains(string(out), "ActiveState=failed\n") {
			_, rest, _ := strings.Cut(string(out), "ExecMainStatus=")
			status, _, _ = strings.Cut(rest, "\n")
			return status
		}
	}
	return "still running"
}

func forbidUpdates() error {
	err := noLonger(updater, updateFolder)
	if e := os.Remove(proven); !errors.Is(e, os.ErrNotExist) {
		err = errors.Join(err, e)
	}
	return err
}

// noLonger removes what onRequest set up, and the folder of the service.
func noLonger(s service, folder string) error {
	if exists(s.socket()) {
		if err := command("systemctl", "disable", "--now", "--quiet", s.name+".socket"); err != nil {
			return err
		}
	}
	err := remove(s)
	if e := os.Remove(s.socket()); !errors.Is(e, os.ErrNotExist) {
		err = errors.Join(err, e)
	}
	return errors.Join(err, os.RemoveAll(folder), command("systemctl", "daemon-reload"))
}

// pass fetches the release and hands it to the other service. An empty result
// means that it was taken.
func pass(ctx context.Context, wanted string) (string, error) {
	line, content, result, err := fetch(ctx, wanted)
	if err != nil {
		return result, err
	}
	return handOver(updateSocket, line, content)
}

func handOver(socket, line string, content []byte) (string, error) {
	connection, err := net.DialTimeout("unix", socket, 5*time.Second)
	if err != nil {
		return otherTrouble, err
	}
	defer connection.Close()
	connection.SetDeadline(time.Now().Add(time.Minute))
	// It hangs up on what it does not want, and says why in its file.
	if _, err := io.WriteString(connection, line+"\n"); err == nil {
		connection.Write(content)
	}
	return "", nil
}

// arrived tells the other service that this version reaches Dorack.
func arrived() {
	os.WriteFile(arrivedFile, []byte(version), 0o644)
	os.Chmod(arrivedFile, 0o644)
}

func reaches(wanted string) bool {
	// The agent's account owns this file, so it could be anything.
	file, err := os.OpenFile(arrivedFile, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return false
	}
	defer file.Close()
	raw, _ := io.ReadAll(io.LimitReader(file, 32))
	return string(raw) == wanted
}

// applyUpdate is all the other service does.
func applyUpdate() error {
	listener, err := listening()
	if err != nil {
		return err
	}
	last := readAttempts()
	if last.Result == trying { // interrupted, perhaps by a power cut
		if !same(program, proven) {
			return conclude(&last, last.Version)
		}
		if err := last.save(last.Version, otherTrouble); err != nil {
			return err
		}
	}
	connection, err := requested(listener)
	if connection == nil {
		return err
	}
	r, content, result, err := receive(connection)
	connection.Close()
	if err != nil {
		if r.version == "" { // nothing that somebody signed
			log.Println("refused a request:", err)
			return nil
		}
		log.Printf("refused %s: %v", r.version, err)
		return last.save(r.version, result)
	}
	log.Printf("updating from %s to %s", version, r.version)
	if err := last.save(r.version, trying); err != nil {
		return err
	}
	if err := replace(program, content, 0o755); err != nil {
		return errors.Join(err, last.save(r.version, otherTrouble))
	}
	return conclude(&last, r.version)
}

// listening is the socket that systemd passes on.
func listening() (*net.UnixListener, error) {
	if os.Getenv("LISTEN_FDS") != "1" {
		return nil, errors.New("this is started by systemd when Dorack asks for an update")
	}
	syscall.CloseOnExec(3)
	listener, err := net.FileListener(os.NewFile(3, "socket"))
	if err != nil {
		return nil, err
	}
	return listener.(*net.UnixListener), nil
}

// requested is nil if nobody asks for anything.
func requested(listener *net.UnixListener) (net.Conn, error) {
	listener.SetDeadline(time.Now().Add(time.Second))
	connection, err := listener.Accept()
	if errors.Is(err, os.ErrDeadlineExceeded) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return connection, nil
}

// named reads the one line that is taken from anybody.
func named(connection net.Conn) (string, *bufio.Reader, error) {
	connection.SetDeadline(time.Now().Add(10 * time.Second))
	reader := bufio.NewReaderSize(connection, releaseBytes+1)
	line, err := reader.ReadSlice('\n')
	if err != nil {
		return "", nil, fmt.Errorf("no release was named: %w", err)
	}
	return strings.TrimSuffix(string(line), "\n"), reader, nil
}

func receive(connection net.Conn) (r release, content []byte, result string, err error) {
	line, reader, err := named(connection)
	if err != nil {
		return r, nil, "", err
	}
	if r, err = readRelease(line); err != nil {
		return r, nil, "", err
	}
	if !newer(r.version, version) {
		return r, nil, notNewer, errors.New("it is not newer than " + version)
	}
	if readAttempts().failed(r.version) {
		return r, nil, failedBefore, errors.New("it did not work here less than a day ago")
	}
	connection.SetDeadline(time.Now().Add(time.Minute))
	content, err = io.ReadAll(io.LimitReader(reader, programBytes+1))
	if err == nil && !r.matches(content) {
		err = errors.New("the program is not the one that was signed")
	}
	return r, content, badSignature, err
}

// conclude keeps the new program if it works, and puts the old one back if not.
func conclude(last *attempts, wanted string) error {
	result := updated
	if !again() {
		result = doesNotRun
	}
	for end := time.Now().Add(proofWait); result == updated && !reaches(wanted); time.Sleep(time.Second) {
		if time.Now().After(end) {
			result = doesNotReach
		} else if !up() {
			result = doesNotRun
		}
	}
	if result == updated {
		log.Println("the new version works")
		return errors.Join(prove(), last.save(wanted, updated))
	}
	log.Printf("%s does not work (%s); putting %s back", wanted, result, version)
	// The old one reads this when it starts.
	if err := errors.Join(last.save(wanted, result), link(proven, program)); err != nil {
		return err
	}
	if !again() {
		return errors.New("the previous version does not stay up either")
	}
	return nil
}

func again() bool {
	// A program that ended too often must not count against the next one.
	exec.Command("systemctl", "reset-failed", account).Run()
	if err := command("systemctl", "restart", account); err != nil {
		log.Println(err)
		return false
	}
	running, _ := settle(account)
	return running
}

func up() bool { return exec.Command("systemctl", "is-active", "--quiet", account).Run() == nil }

func prove() error { return link(program, proven) }

// link gives a file a second name, in place of what had it before.
func link(from, to string) error {
	next := filepath.Join(filepath.Dir(to), ".next")
	os.Remove(next)
	defer os.Remove(next) // it stays when both were the same file already
	return errors.Join(os.Link(from, next), os.Rename(next, to))
}

func same(a, b string) bool {
	x, err := os.Stat(a)
	y, other := os.Stat(b)
	return err == nil && other == nil && os.SameFile(x, y)
}

// whatStops tells a service that is stopped from a host that is. In the second
// case systemd is stopping too, or no longer answers.
func whatStops(context.Context) string {
	out, _ := exec.Command("systemctl", "is-system-running").Output()
	switch strings.TrimSpace(string(out)) {
	case "running", "degraded", "starting", "initializing", "maintenance":
		return "agent"
	}
	return "host"
}
