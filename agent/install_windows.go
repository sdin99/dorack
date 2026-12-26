package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/eventlog"
	"golang.org/x/sys/windows/svc/mgr"
)

// Program and connection share one folder. In ProgramData anybody could have
// made it first, and would then own what is put into it.
var (
	folder     = filepath.Join(programFiles(), account)
	program    = filepath.Join(folder, account+".exe")
	configFile = filepath.Join(folder, "agent.json")
)

const (
	listsDocker = false
	retry       = "run the install command again without -Url and -Code"
)

const usage = `dorack-agent reports the state of this host to Dorack.

  dorack-agent install --url https://dorack.example.com --code XXXX-XXXX-XXXX
                          connect this host and start the service
                          add --processes for the programs that use this host
                          the most, --updates to let Dorack update this agent
  dorack-agent install    start the service again after an update
                          add --gpu off to leave the GPUs of this host out
  dorack-agent processes on
                          list those programs; "processes off" stops that and
                          "updates on" works alike
  dorack-agent uninstall  stop the service and remove the connection;
                          install.ps1 -Uninstall removes this program as well
  dorack-agent show       print what would be sent
  dorack-agent version
`

var more = map[string]func(args []string) error{
	// the second service
	"apply-update": func([]string) error { return serviceOf(updater, updates{}) },
}

func finish(bool) error { return nil }

func programFiles() string {
	if path, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, 0); err == nil {
		return path
	}
	return `C:\Program Files`
}

// run is the service, or the same work in a console window.
func run() error {
	if service, err := svc.IsWindowsService(); err != nil || !service {
		return untilStopped(serve)
	}
	return serviceOf(account, service{})
}

func serviceOf(name string, work svc.Handler) error {
	if events, err := eventlog.Open(account); err == nil {
		defer events.Close()
		log.SetOutput(journal{events})
	}
	return svc.Run(name, work)
}

type journal struct{ *eventlog.Log }

func (j journal) Write(line []byte) (int, error) {
	return len(line), j.Info(1, strings.TrimSpace(string(line)))
}

type service struct{}

func (service) Execute(args []string, asked <-chan svc.ChangeRequest, tell chan<- svc.Status) (bool, uint32) {
	if len(args) == 2 {
		proof = args[1] // started to see whether it works, see update_windows.go
	}
	ctx, stop := context.WithCancelCause(context.Background())
	defer stop(nil)
	ended := make(chan error, 1)
	go func() { ended <- serve(ctx) }()
	// Told before a shutdown, while there is still a network.
	tell <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptPreShutdown}
	for {
		select {
		case err := <-ended:
			if err != nil {
				log.Println(err)
				return false, 1
			}
			return false, 0
		case r := <-asked:
			switch r.Cmd {
			case svc.Interrogate:
				tell <- r.CurrentStatus
			case svc.Stop:
				tell <- svc.Status{State: svc.StopPending, WaitHint: 5000}
				stop(nil)
			case svc.PreShutdown:
				tell <- svc.Status{State: svc.StopPending, WaitHint: 5000}
				stop(errHostStops)
			}
		}
	}
}

func ready() error {
	if !windows.GetCurrentProcessToken().IsElevated() {
		return errors.New(`run this in a PowerShell window opened with "Run as administrator"`)
	}
	return nil
}

func place(saved config) error {
	// Save the connection before anything else can fail. The code is spent.
	if err := errors.Join(os.MkdirAll(folder, 0o755), protect(folder)); err != nil {
		return err
	}
	raw, err := json.Marshal(saved)
	if err != nil {
		return err
	}
	if err := replace(configFile, raw, 0o600); err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	return update(self)
}

// protect leaves the folder to administrators, the system, and once it exists
// the service, which only reads. Everything inside inherits that.
func protect(path string) error {
	rules := "O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"
	if sid, _, _, err := windows.LookupSID("", `NT SERVICE\`+account); err == nil {
		rules += "(A;OICI;FRFX;;;" + sid.String() + ")"
	}
	wanted, err := windows.SecurityDescriptorFromString(rules)
	if err != nil {
		return err
	}
	owner, _, err := wanted.Owner()
	if err != nil {
		return err
	}
	list, _, err := wanted.DACL()
	if err != nil {
		return err
	}
	return windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT,
		windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
		owner, nil, list, nil)
}

// update puts this program in place and starts it. If that fails, what ran
// before runs again.
func update(from string) error {
	manager, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer manager.Disconnect()
	var raw []byte
	if from != program {
		if raw, err = os.ReadFile(from); err != nil {
			return err
		}
	}
	s, err := manager.OpenService(account)
	known := err == nil
	if known {
		err = halt(s)
	} else if errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST) {
		err = nil
	}
	if err != nil {
		return err
	}
	previous := program + ".previous"
	os.Remove(previous)
	failed := func() error {
		if raw != nil {
			if err := os.Rename(program, previous); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return err
			}
			if err := replace(program, raw, 0o755); err != nil {
				return err
			}
		}
		if !known {
			if s, err = create(manager); err != nil {
				return err
			}
		}
		if err := errors.Join(protect(folder), settings(s)); err != nil {
			return err
		}
		return start(s)
	}()
	if s != nil {
		defer s.Close()
	}
	if failed == nil {
		os.Remove(previous) // or the next update does
		return nil
	}
	if !known {
		return failed
	}
	err = halt(s)
	if _, missing := os.Stat(previous); err == nil && missing == nil {
		err = os.Rename(previous, program)
	}
	if err = errors.Join(err, start(s)); err != nil {
		return errors.Join(failed, err)
	}
	return fmt.Errorf("%w; the previous version runs again", failed)
}

// The account belongs to this one service. It has no password, and no rights
// beyond those of any user.
func create(manager *mgr.Mgr) (*mgr.Service, error) {
	s, err := manager.CreateService(account, program, mgr.Config{
		StartType:        mgr.StartAutomatic,
		ErrorControl:     mgr.ErrorNormal,
		ServiceStartName: `NT SERVICE\` + account,
		SidType:          windows.SERVICE_SID_TYPE_UNRESTRICTED,
		DisplayName:      "Dorack agent",
		Description:      "Reports the state of this host to Dorack.",
	}, "run")
	if errors.Is(err, windows.ERROR_SERVICE_MARKED_FOR_DELETE) {
		return nil, errors.New("Windows is still removing the previous service. Close the Services window and Event Viewer, then try again")
	}
	return s, err
}

func settings(s *mgr.Service) error {
	again := mgr.RecoveryAction{Type: mgr.ServiceRestart, Delay: 5 * time.Second}
	return errors.Join(
		s.SetRecoveryActions([]mgr.RecoveryAction{again, again, again}, uint32((24*time.Hour).Seconds())),
		s.SetRecoveryActionsOnNonCrashFailures(true),
		fewPrivileges(s),
		record())
}

// fewPrivileges leaves the one that Windows leaves to every process anyway.
func fewPrivileges(s *mgr.Service) error {
	only, err := windows.UTF16FromString("SeChangeNotifyPrivilege")
	if err != nil {
		return err
	}
	only = append(only, 0) // the end of the list
	return windows.ChangeServiceConfig2(s.Handle, windows.SERVICE_CONFIG_REQUIRED_PRIVILEGES_INFO,
		(*byte)(unsafe.Pointer(&struct{ list *uint16 }{&only[0]})))
}

// record makes the name known to Event Viewer.
func record() error {
	eventlog.Remove(account)
	return eventlog.InstallAsEventCreate(account, eventlog.Info)
}

// start waits until the service has run for a moment.
func start(s *mgr.Service) error {
	err := s.Start()
	// After a crash Windows starts it on its own, perhaps still the old program.
	if errors.Is(err, windows.ERROR_SERVICE_ALREADY_RUNNING) {
		err = errors.Join(halt(s), s.Start())
	}
	for i := 0; err == nil && i < 3; i++ {
		time.Sleep(time.Second)
		var now svc.Status
		if now, err = s.Query(); err == nil && now.State != svc.Running {
			err = errors.New("it stopped")
		}
	}
	if err != nil {
		return fmt.Errorf("the service does not stay up (%w); see: Get-WinEvent -ProviderName %s -MaxEvents 20", err, account)
	}
	return nil
}

func halt(s *mgr.Service) error {
	for range 100 {
		now, err := s.Query()
		if err != nil {
			return err
		}
		if now.State == svc.Stopped {
			return nil
		}
		if now.State == svc.Running {
			// The one that updates does not stop halfway, but soon by itself.
			if _, err := s.Control(svc.Stop); err != nil && !errors.Is(err, windows.ERROR_SERVICE_NOT_ACTIVE) &&
				!errors.Is(err, windows.ERROR_INVALID_SERVICE_CONTROL) && !errors.Is(err, windows.ERROR_SERVICE_CANNOT_ACCEPT_CTRL) {
				return err
			}
		}
		time.Sleep(200 * time.Millisecond)
	}
	return errors.New("the service does not stop")
}

func uninstall() error {
	if err := ready(); err != nil {
		return err
	}
	manager, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer manager.Disconnect()
	// Carry on past what is already gone, so a second try can finish the first.
	if err := forbidUpdates(); err != nil {
		return err
	}
	if s, err := manager.OpenService(account); err == nil {
		defer s.Close()
		if err := errors.Join(halt(s), s.Delete()); err != nil && !errors.Is(err, windows.ERROR_SERVICE_MARKED_FOR_DELETE) {
			return err
		}
	} else if !errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST) {
		return err
	}
	eventlog.Remove(account)
	if err := os.Remove(configFile); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	fmt.Println("The agent is removed. Disconnect this host in Dorack too, or it will be reported as lost.")
	return nil
}
