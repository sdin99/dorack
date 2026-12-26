package main

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

const updater = account + "-update"

var (
	attemptsFile = filepath.Join(folder, "attempts.json")
	// The last program that is known to work. It is the one that updates, so
	// it can replace the other, and take it back if it does not even start.
	proven = filepath.Join(folder, account+"-proven.exe")
)

// The second service runs as the system, and only when it is asked to. All the
// agent can do is start it and name a version. It fetches the release itself,
// as there is no folder that both could write to safely.
type updates struct{}

func allowUpdates() error {
	if err := prove(); err != nil {
		return err
	}
	manager, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer manager.Disconnect()
	s, err := manager.OpenService(updater)
	if errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST) {
		s, err = manager.CreateService(updater, proven, mgr.Config{
			StartType:    mgr.StartManual,
			ErrorControl: mgr.ErrorNormal,
			DisplayName:  "Dorack agent updates",
			Description:  "Installs a newer official release of the Dorack agent when Dorack asks for it.",
		}, "apply-update")
	}
	if err != nil {
		return err
	}
	defer s.Close()
	sid, _, _, err := windows.LookupSID("", `NT SERVICE\`+account)
	if err != nil {
		return err
	}
	// Administrators and the system may do everything, people may look, and
	// the agent may look and start it. Changing it would be as good as being it.
	rules, err := windows.SecurityDescriptorFromString("D:P(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)" +
		"(A;;CCLCSWLOCRRC;;;IU)(A;;CCLCSWRPLOCRRC;;;" + sid.String() + ")")
	if err != nil {
		return err
	}
	list, _, err := rules.DACL()
	if err != nil {
		return err
	}
	return errors.Join(
		windows.SetNamedSecurityInfo(updater, windows.SE_SERVICE,
			windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, list, nil),
		fewPrivileges(s))
}

func forbidUpdates() error {
	manager, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer manager.Disconnect()
	s, err := manager.OpenService(updater)
	if err == nil {
		err = errors.Join(halt(s), s.Delete())
		s.Close()
	}
	if err != nil && !errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST) && !errors.Is(err, windows.ERROR_SERVICE_MARKED_FOR_DELETE) {
		return err
	}
	for _, path := range []string{proven, proven + ".old", attemptsFile} {
		if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	return nil
}

// pass is all the agent has the right to do.
func pass(_ context.Context, wanted string) (string, error) {
	manager, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_CONNECT)
	if err != nil {
		return otherTrouble, err
	}
	defer windows.CloseServiceHandle(manager)
	name, err := windows.UTF16PtrFromString(updater)
	if err != nil {
		return otherTrouble, err
	}
	number, err := windows.UTF16PtrFromString(wanted)
	if err != nil {
		return otherTrouble, err
	}
	s, err := windows.OpenService(manager, name, windows.SERVICE_START)
	if err != nil {
		return otherTrouble, err
	}
	defer windows.CloseServiceHandle(s)
	if err := windows.StartService(s, 1, &number); err != nil {
		return otherTrouble, err
	}
	return "", nil
}

func (updates) Execute(args []string, asked <-chan svc.ChangeRequest, tell chan<- svc.Status) (bool, uint32) {
	tell <- svc.Status{State: svc.Running} // it is not stopped halfway
	ended := make(chan error, 1)
	go func() { ended <- applyUpdate(args[1:]) }()
	for {
		select {
		case err := <-ended:
			if err != nil {
				log.Println("update:", err)
				return false, 1
			}
			return false, 0
		case r := <-asked:
			if r.Cmd == svc.Interrogate {
				tell <- r.CurrentStatus
			}
		}
	}
}

func applyUpdate(args []string) error {
	manager, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer manager.Disconnect()
	s, err := manager.OpenService(account)
	if err != nil {
		return err
	}
	defer s.Close()
	os.Remove(proven + ".old") // of the update before
	last := readAttempts()
	if last.Result == trying { // the power went out in the middle of it
		log.Printf("the update to %s was interrupted; putting %s back", last.Version, version)
		return putBack(manager, s, &last, last.Version, otherTrouble)
	}
	if len(args) != 1 || !plainNumber.MatchString(args[0]) {
		return errors.New("no version was named")
	}
	wanted := args[0]
	refuse := func(result string, why error) error {
		log.Printf("refused %s: %v", wanted, why)
		return last.save(wanted, result)
	}
	if !newer(wanted, version) {
		return refuse(notNewer, errors.New("it is not newer than "+version))
	}
	if last.failed(wanted) {
		return refuse(failedBefore, errors.New("it did not work here less than a day ago"))
	}
	_, content, result, err := fetch(context.Background(), wanted)
	if err != nil {
		return refuse(result, err)
	}
	log.Printf("updating from %s to %s", version, wanted)
	// Should the power go out from here on, this service finishes it at the start.
	if err := errors.Join(startsWithWindows(manager, true), last.save(wanted, trying)); err != nil {
		return err
	}
	if result = try(s, content); result != updated {
		log.Printf("%s does not work (%s); putting %s back", wanted, result, version)
		return putBack(manager, s, &last, wanted, result)
	}
	log.Println("the new version works")
	return errors.Join(prove(), last.save(wanted, updated), startsWithWindows(manager, false))
}

func try(s *mgr.Service, content []byte) string {
	arrival, name, err := expectArrival()
	if err != nil {
		log.Println(err)
		return otherTrouble
	}
	defer windows.CloseHandle(arrival)
	if err := errors.Join(halt(s), insist(func() error { return replace(program, content, 0o755) }), s.Start(name)); err != nil {
		log.Println(err)
		return otherTrouble
	}
	for end := time.Now().Add(proofWait); time.Now().Before(end); {
		if event, _ := windows.WaitForSingleObject(arrival, 1000); event == windows.WAIT_OBJECT_0 {
			return updated
		}
		if now, err := s.Query(); err != nil || now.State != svc.Running && now.State != svc.StartPending {
			return doesNotRun
		}
	}
	return doesNotReach
}

func putBack(manager *mgr.Mgr, s *mgr.Service, last *attempts, wanted, result string) error {
	old, err := os.ReadFile(proven)
	if err != nil {
		return err
	}
	// The old one reads the result when it starts.
	return errors.Join(halt(s), insist(func() error { return replace(program, old, 0o755) }), last.save(wanted, result),
		start(s), startsWithWindows(manager, false))
}

// insist tries again for a while: virus scanners like to hold on to a program.
func insist(do func() error) (err error) {
	for range 20 {
		if err = do(); err == nil {
			return nil
		}
		time.Sleep(500 * time.Millisecond)
	}
	return err
}

func startsWithWindows(manager *mgr.Mgr, on bool) error {
	s, err := manager.OpenService(updater)
	if err != nil {
		return err
	}
	defer s.Close()
	kind := uint32(mgr.StartManual)
	if on {
		kind = mgr.StartAutomatic
	}
	return windows.ChangeServiceConfig(s.Handle, windows.SERVICE_NO_CHANGE, kind, windows.SERVICE_NO_CHANGE, nil, nil, nil, nil, nil, nil, nil)
}

// prove keeps a copy of the program that works. This may be running as the copy
// before it, which cannot be replaced, but renamed.
func prove() error {
	content, err := os.ReadFile(program)
	if err != nil {
		return err
	}
	os.Remove(proven + ".old")
	if err := os.Rename(proven, proven+".old"); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err := replace(proven, content, 0o755); err != nil {
		return errors.Join(err, os.Rename(proven+".old", proven))
	}
	os.Remove(proven + ".old")
	return nil
}

// The agent can write nowhere, so it answers with an event. Its name is new
// each time, or somebody else could have made it first.
var proof string

func expectArrival() (windows.Handle, string, error) {
	sid, _, _, err := windows.LookupSID("", `NT SERVICE\`+account)
	if err != nil {
		return 0, "", err
	}
	rules, err := windows.SecurityDescriptorFromString(fmt.Sprintf("D:P(A;;GA;;;SY)(A;;0x%x;;;%s)", windows.EVENT_MODIFY_STATE, sid))
	if err != nil {
		return 0, "", err
	}
	name := `Global\dorack-agent-` + rand.Text()
	wide, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return 0, "", err
	}
	event, err := windows.CreateEvent(&windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: rules}, 1, 0, wide)
	if err != nil {
		if event != 0 {
			windows.CloseHandle(event)
		}
		return 0, "", err
	}
	return event, name, nil
}

func arrived() {
	if proof == "" {
		return
	}
	name, err := windows.UTF16PtrFromString(proof)
	if err != nil {
		return
	}
	if event, err := windows.OpenEvent(windows.EVENT_MODIFY_STATE, false, name); err == nil {
		windows.SetEvent(event)
		windows.CloseHandle(event)
	}
}

var errHostStops = errors.New("the host stops")

func whatStops(stopped context.Context) string {
	if errors.Is(context.Cause(stopped), errHostStops) {
		return "host"
	}
	return "agent"
}
