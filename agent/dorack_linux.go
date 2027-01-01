package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"os/user"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	updatesDorack = true
	dorackSocket  = "/run/dorack-agent-update-dorack.sock"
	dorackFolder  = "/var/lib/dorack-agent-update-dorack"
	dorackFound   = dorackFolder + "/installation.json"
	dorackScript  = dorackFolder + "/" + appScript
	dorackImage   = "ghcr.io/sdin99/dorack"
)

var dorackAttempts = dorackFolder + "/attempts.json"

// Root, with Docker, and so with everything Docker can do. That is why it is a
// service of its own: it has no network, it runs only while Dorack is updated,
// and it does one thing, which is to run the script of a release that is signed.
// Of the files here it can change those in the folder of Dorack.
//
// A reboot waits for it for a while. If the power goes out it finishes at the
// next start, or puts the version from before back.
var dorackUpdater = service{name: account + "-update-dorack", unit: `[Unit]
Description=Dorack agent, updates Dorack on this host to a newer official release
Documentation=https://github.com/sdin99/dorack
Requires=` + account + `-update-dorack.socket
After=` + account + `-update-dorack.socket docker.service
StartLimitIntervalSec=0

[Service]
ExecStart=` + program + ` apply-dorack-update
WorkingDirectory=@FOLDER@
Environment=HOME=` + dorackFolder + `
StateDirectory=` + account + `-update-dorack
RestrictAddressFamilies=AF_UNIX
IPAddressDeny=any
PrivateNetwork=yes
RuntimeMaxSec=2h
KillMode=mixed
TimeoutStopSec=3min
Restart=on-failure
RestartSec=10
UMask=0022
` + strings.Replace(confined, "CapabilityBoundingSet=\n", "CapabilityBoundingSet=CAP_DAC_OVERRIDE CAP_CHOWN CAP_FOWNER\n", 1) + `
[Install]
WantedBy=multi-user.target
`}

// These would mean something else in the file of a service.
var awkward = regexp.MustCompile(`[\s"'\\%:]`)

func (s service) in(folder string) (service, string) {
	s.unit = strings.Replace(s.unit, "@FOLDER@", folder, 1)
	sandbox := s.sandbox() + "ReadWritePaths=" + folder + "\n"
	for _, hidden := range []string{"/home/", "/root/", "/run/user/"} {
		if strings.HasPrefix(folder+"/", hidden) {
			sandbox = strings.Replace(sandbox, "ProtectHome=yes\n", "ProtectHome=tmpfs\nBindPaths="+folder+"\n", 1)
		}
	}
	return s, sandbox
}

func switchDorack(args []string) error {
	if len(args) == 0 || args[0] != "on" && args[0] != "off" || len(args) > 2 || args[0] == "off" && len(args) > 1 {
		return errors.New("say \"dorack on\" or \"dorack off\"")
	}
	if err := errors.Join(ready(), dorackBusy()); err != nil {
		return err
	}
	saved, err := readConfig(configFile)
	if err != nil {
		return err
	}
	saved.Dorack = ""
	if args[0] == "on" {
		if releaseKeys == "" {
			return errors.New("this build knows no key of a release, so it cannot update Dorack")
		}
		if saved.Dorack, err = findDorack(append(args, "")[1]); err != nil {
			return err
		}
	}
	// First the service, so that the agent finds what it says about the installation.
	if err := settleDorack(saved); err != nil {
		return err
	}
	if err := place(saved); err != nil {
		return err
	}
	if saved.Dorack == "" {
		fmt.Println("Dorack can no longer be updated from its page.")
	}
	return nil
}

// dorackBusy keeps an update from being ended halfway, with Dorack stopped.
func dorackBusy() error {
	if attemptsIn(dorackAttempts).Result != trying {
		return nil
	}
	out, _ := exec.Command("systemctl", "show", "--property=ActiveState", dorackUpdater.name).Output()
	if state := strings.TrimSpace(string(out)); state != "ActiveState=active" && state != "ActiveState=activating" {
		return nil
	}
	return errors.New("Dorack is being updated now. Run this again when that is finished")
}

// settleDorack adds or removes the service.
func settleDorack(saved config) error {
	if err := dorackBusy(); err != nil {
		return err
	}
	if saved.Dorack == "" {
		if !exists(dorackUpdater.file()) && !exists(dorackUpdater.socket()) {
			return nil
		}
		return forbidDorack()
	}
	s, sandbox := dorackUpdater.in(saved.Dorack)
	os.Remove(dorackFound)
	if err := onRequest(s, sandbox, "Dorack", dorackSocket); err != nil {
		return err
	}
	if found := readFound(); found.Error != "" || found.ID == "" {
		return errors.Join(fmt.Errorf("Dorack in %s cannot be updated from its page: %s", saved.Dorack, found.Error), forbidDorack())
	}
	if saved.may(true) == "http" {
		fmt.Printf("Dorack in %s could be updated from its page, but the agent is connected over http, where others could write such a request.\n"+
			"As both are on this host, connect it here: dorack-agent install --url http://127.0.0.1:%s\n", saved.Dorack, dorackPort(saved))
		return nil
	}
	fmt.Printf("Dorack in %s can now be updated from its page.\n", saved.Dorack)
	if who := writersOf(saved.Dorack); who != "" {
		fmt.Printf("Note: %s can change files in that folder. They decide what Docker starts, and Docker can do everything here that root can.\n", who)
	}
	return nil
}

// writersOf names who can write in a folder without being able to use Docker
// already. What an update starts there would give them that.
func writersOf(folder string) string {
	info, err := os.Stat(folder)
	if err != nil {
		return ""
	}
	owner := info.Sys().(*syscall.Stat_t)
	name := func(id uint32) string { return strconv.FormatUint(uint64(id), 10) }
	who, group := "the user "+name(owner.Uid), "the group "+name(owner.Gid)
	uses := owner.Uid == 0
	u, err := user.LookupId(name(owner.Uid))
	if err == nil {
		who = u.Username
		if docker, err := user.LookupGroup("docker"); err == nil {
			ids, _ := u.GroupIds()
			uses = uses || slices.Contains(ids, docker.Gid)
		}
	}
	g, err := user.LookupGroupId(name(owner.Gid))
	if err == nil {
		group = "the group " + g.Name
	}
	// Many systems give everybody a group of their own.
	alone := u != nil && g != nil && u.Username == g.Name || g != nil && g.Name == "docker" || owner.Gid == 0
	switch mode := info.Mode().Perm(); {
	case mode&0o002 != 0:
		return "everybody on this host"
	case mode&0o020 != 0 && !alone:
		return group
	case !uses:
		return who
	}
	return ""
}

func forbidDorack() error { return noLonger(dorackUpdater, dorackFolder) }

// The port as others see it, which is the same here unless a proxy is in front.
func dorackPort(saved config) string {
	if u, err := url.Parse(saved.URL); err == nil && u.Port() != "" {
		return u.Port()
	}
	return "18301"
}

// findDorack is where the Dorack of this host was started from.
func findDorack(wanted string) (string, error) {
	if _, err := os.Stat(dockerSocket); err != nil {
		return "", errors.New("Docker was not found on this host; there is no " + dockerSocket)
	}
	var list []struct {
		Image  string
		Labels map[string]string
	}
	ctx, stop := context.WithTimeout(context.Background(), 10*time.Second)
	defer stop()
	if err := newDocker(dockerSocket).get(ctx, "/containers/json?all=1&filters="+url.QueryEscape(`{"label":["com.docker.compose.service=dorack"]}`), &list); err != nil {
		return "", err
	}
	var folders []string
	for _, c := range list {
		if folder := c.Labels["com.docker.compose.project.working_dir"]; folder != "" && c.Labels["com.docker.compose.oneoff"] != "True" &&
			(strings.HasPrefix(c.Image, dorackImage+":") || strings.HasPrefix(c.Image, dorackImage+"@")) && !slices.Contains(folders, folder) {
			folders = append(folders, folder)
		}
	}
	if wanted != "" {
		folders = slices.DeleteFunc(folders, func(folder string) bool { return !same(folder, wanted) })
	}
	switch {
	case len(folders) == 0 && wanted != "":
		return "", errors.New("no Dorack was started from " + wanted)
	case len(folders) == 0:
		return "", errors.New("no Dorack was found on this host that runs from the compose.yaml of a release")
	case len(folders) > 1:
		return "", fmt.Errorf("there are several here. Say which one, for example: dorack-agent dorack on %s\n%s", folders[0], strings.Join(folders, "\n"))
	}
	folder, err := filepath.EvalSymlinks(folders[0])
	if err != nil || !exists(filepath.Join(folder, "compose.yaml")) {
		return "", fmt.Errorf("Dorack was started from %s, but there is no compose.yaml. If you use Portainer, update the stack there", folders[0])
	}
	if awkward.MatchString(folder) {
		return "", fmt.Errorf("%s has a space or another character that the service cannot take. Rename the folder and start Dorack from it again", folder)
	}
	return folder, nil
}

// found is what the service leaves for the agent about the installation.
type found struct {
	ID    string `json:"id,omitempty"`
	Error string `json:"error,omitempty"`
}

func readFound() found {
	f := found{Error: "it left no answer"}
	if raw, err := os.ReadFile(dorackFound); err == nil {
		f.Error = ""
		json.Unmarshal(raw, &f)
	}
	return f
}

func dorackID() string { return readFound().ID }

func passDorack(ctx context.Context, wanted string) (string, error) {
	line, script, result, err := fetchApp(ctx, wanted)
	if err != nil {
		return result, err
	}
	return handOver(dorackSocket, line, script)
}

// applyDorackUpdate is all the service does.
func applyDorackUpdate() error {
	listener, err := listening()
	if err != nil {
		return err
	}
	signal.Ignore(syscall.SIGTERM) // a reboot waits, and then ends everything at once
	last := attemptsIn(dorackAttempts)
	if last.Result == trying || unfinished() && (last.Result == notPutBack || last.Result == otherTrouble) { // perhaps by a power cut
		log.Printf("finishing the update to %s", last.Version)
		err := runScript(&last, true)
		if err == nil && unfinished() {
			// Nothing else can begin. Left alone, a request would start this over and over.
			if connection, _ := requested(listener); connection != nil {
				connection.Close()
			}
		}
		return err
	}
	connection, err := requested(listener)
	if err != nil {
		return err
	}
	if connection == nil {
		return leaveFound()
	}
	var r appRelease
	line, reader, err := named(connection)
	if err == nil {
		r, err = readAppRelease(line)
	}
	if err != nil { // nothing that somebody signed
		connection.Close()
		log.Println("refused a request:", err)
		return nil
	}
	connection.SetDeadline(time.Now().Add(time.Minute))
	script, err := io.ReadAll(io.LimitReader(reader, appScriptBytes+1))
	connection.Close()
	result := badSignature
	switch runs := installedDorack(); {
	case err != nil:
	case !r.matches(script):
		err = errors.New("the script is not the one that was signed")
	case runs == "":
		result, err = changedByHand, errors.New("compose.yaml is not the one of a release")
	case !newer(r.version, runs):
		result, err = notNewer, errors.New("it is not newer than "+runs)
	case last.failed(r.version):
		result, err = failedBefore, errors.New("it did not work here less than a day ago")
	}
	last.Step, last.Tries = 0, 0
	if err != nil {
		log.Printf("refused %s: %v", r.version, err)
		return last.save(r.version, result)
	}
	if err := errors.Join(replace(dorackScript, script, 0o600), last.save(r.version, trying)); err != nil {
		return err
	}
	return runScript(&last, false)
}

var (
	composeImage = regexp.MustCompile(`(?m)^  image: ` + regexp.QuoteMeta(dorackImage) + `:([\d.]+)@sha256:[0-9a-f]{64}$`)
	scriptStep   = regexp.MustCompile(`^\[([1-4])/4\] `)
)

// unfinished tells whether the script has more to do. It keeps that in a file.
func unfinished() bool {
	info, err := os.Stat("backups/.updating")
	return err == nil && info.Size() > 0
}

func installedDorack() string {
	raw, _ := os.ReadFile("compose.yaml")
	if m := composeImage.FindSubmatch(raw); m != nil {
		return string(m[1])
	}
	return ""
}

// How often an update is finished again right away when that fails, as when
// Docker does not answer yet. After that it waits for the next start.
const finishTries = 10

// What the numbers mean that packaging/update.sh ends with.
var scriptEnds = map[int]string{0: updated, 3: doesNotRun, 4: notPutBack, 5: changedByHand, 6: badDownload, 7: diskFull, 8: needsPostgres}

func runScript(last *attempts, finish bool) error {
	script := exec.Command("/bin/sh", dorackScript)
	script.Env = plainEnvironment()
	if finish {
		script.Env = append(script.Env, "DORACK_UPDATE_FINISH=1")
	}
	output, input := io.Pipe()
	script.Stdout, script.Stderr = input, input
	read := make(chan struct{})
	go func() {
		defer close(read)
		for lines := bufio.NewScanner(output); lines.Scan(); {
			log.Println(lines.Text())
			if m := scriptStep.FindStringSubmatch(lines.Text()); m != nil {
				last.Step = int(m[1][0] - '0')
				if err := last.save(last.Version, trying); err != nil {
					log.Println(err)
				}
			}
		}
		io.Copy(io.Discard, output) // a line that is too long
	}()
	err := script.Run()
	input.Close()
	<-read
	result := otherTrouble
	if script.ProcessState != nil {
		if known, ok := scriptEnds[script.ProcessState.ExitCode()]; ok {
			result = known
		}
	}
	if result == otherTrouble && err != nil {
		log.Println(err)
	}
	last.Step = 0
	if result == otherTrouble && unfinished() && last.Tries < finishTries {
		last.Tries++
		return errors.Join(last.save(last.Version, trying), errors.New("the update is not finished; trying again"))
	}
	last.Tries = 0
	return errors.Join(last.save(last.Version, result), leaveFound())
}

func plainEnvironment() []string {
	return []string{"PATH=" + os.Getenv("PATH"), "HOME=" + dorackFolder}
}

// leaveFound writes down which Dorack this is: the number that PostgreSQL gave
// its data when it was set up. It is no secret, and it stays when Dorack is
// updated. This also shows whether all that an update needs works from here.
func leaveFound() error {
	ask := exec.Command("docker", "compose", "exec", "-T", "postgres", "psql", "-U", "dorack", "-d", "dorack", "-Atc", "SELECT system_identifier FROM pg_control_system()")
	ask.Env = plainEnvironment()
	out, err := ask.CombinedOutput()
	f := found{ID: strings.TrimSpace(string(out))}
	if err != nil || !regexp.MustCompile(`^\d{5,20}$`).MatchString(f.ID) {
		f = found{Error: strings.TrimSpace(clip(fmt.Sprintf("%v %s", err, out), 500))}
		if readFound().ID != "" {
			log.Println("the database does not answer now:", f.Error) // as when this host starts
			return nil
		}
	}
	raw, err := json.Marshal(f)
	return errors.Join(err, replace(dorackFound, raw, 0o644))
}
