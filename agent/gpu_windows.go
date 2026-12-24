package main

import (
	"os"
	"path/filepath"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

func nvidiaSMI() string {
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return ""
	}
	path := filepath.Join(system, "nvidia-smi.exe")
	if _, err := os.Stat(path); err != nil {
		return ""
	}
	return path
}

// endTogether makes Windows end what this program started once it is gone, even
// after a crash. Otherwise nvidia-smi would stay behind and run forever.
var endTogether = sync.OnceFunc(func() {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return
	}
	limits := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{BasicLimitInformation: windows.JOBOBJECT_BASIC_LIMIT_INFORMATION{
		LimitFlags: windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE}}
	// The handle stays open for as long as this program runs.
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		windows.CloseHandle(job)
		return
	}
	windows.AssignProcessToJobObject(job, windows.CurrentProcess())
})

// Other cards have no common way to be asked on Windows.
func kernelGPUs() []gpu { return nil }
