package main

import (
	"fmt"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// listProcesses asks Windows for the list that Task Manager shows. Any account
// may have it.
func listProcesses() (list []running, hidden bool) {
	var raw []byte
	for size := uint32(1 << 20); ; {
		raw = make([]byte, size)
		var needed uint32
		err := windows.NtQuerySystemInformation(windows.SystemProcessInformation, unsafe.Pointer(&raw[0]), size, &needed)
		if err == nil {
			break
		}
		if size >= 1<<26 {
			return nil, true
		}
		size = max(size*2, needed+64<<10) // more may start meanwhile
	}
	services := runningServices()
	for at := uint32(0); ; {
		p := (*windows.SYSTEM_PROCESS_INFORMATION)(unsafe.Pointer(&raw[at]))
		if p.UniqueProcessID != 0 { // that one is the idle time
			list = append(list, running{
				id: fmt.Sprint(p.UniqueProcessID, "/", p.CreateTime), name: p.ImageName.String(), service: services[uint32(p.UniqueProcessID)],
				cpu: time.Duration(p.UserTime+p.KernelTime) * 100, private: uint64(p.WorkingSetPrivateSize),
			})
		}
		if p.NextEntryOffset == 0 {
			return list, false
		}
		at += p.NextEntryOffset
	}
}

// runningServices names the service behind a process, unless it has several.
func runningServices() map[uint32]string {
	names := map[uint32]string{}
	manager, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_ENUMERATE_SERVICE)
	if err != nil {
		return names
	}
	defer windows.CloseServiceHandle(manager)
	var raw []byte
	var needed, count uint32
	for range 4 {
		var first *byte
		if len(raw) > 0 {
			first = &raw[0]
		}
		err = windows.EnumServicesStatusEx(manager, windows.SC_ENUM_PROCESS_INFO, windows.SERVICE_WIN32, windows.SERVICE_ACTIVE,
			first, uint32(len(raw)), &needed, &count, nil, nil)
		if err != windows.ERROR_MORE_DATA {
			break
		}
		raw = make([]byte, uint32(len(raw))+needed+4096)
	}
	if err != nil || count == 0 {
		return names
	}
	for _, s := range unsafe.Slice((*windows.ENUM_SERVICE_STATUS_PROCESS)(unsafe.Pointer(&raw[0])), count) {
		number := s.ServiceStatusProcess.ProcessId
		if _, several := names[number]; several {
			names[number] = ""
		} else {
			names[number] = windows.UTF16PtrToString(s.ServiceName)
		}
	}
	return names
}
