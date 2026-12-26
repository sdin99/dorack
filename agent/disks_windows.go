package main

import (
	"encoding/binary"
	"errors"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

// systemDrive is the one Windows is on, such as C:\.
func systemDrive() string {
	home, err := windows.GetSystemWindowsDirectory()
	if err != nil {
		return `C:\`
	}
	return filepath.VolumeName(home) + `\`
}

// findDisks lists what Windows has on disks of this computer. A partition for
// recovery has no place in the file system, and a drive of the network belongs
// to another computer.
func findDisks() []disk {
	system := systemDrive()
	list := []disk{{Path: shown(system), System: true}}
	name := make([]uint16, windows.MAX_PATH+1)
	search, err := windows.FindFirstVolume(&name[0], uint32(len(name)))
	if err != nil {
		return list
	}
	defer windows.FindVolumeClose(search)
	for ; err == nil; err = windows.FindNextVolume(search, &name[0], uint32(len(name))) {
		if windows.GetDriveType(&name[0]) != windows.DRIVE_FIXED {
			continue
		}
		place := placeOf(&name[0])
		if place == "" || strings.EqualFold(place, system) || !onDisk(windows.UTF16ToString(name)) {
			continue
		}
		list = append(list, disk{Path: shown(place)})
	}
	return list
}

func shown(place string) string { return strings.TrimSuffix(place, `\`) }

// placeOf is the drive letter of a volume, or else the folder it is in.
func placeOf(volume *uint16) string {
	names := make([]uint16, 4096)
	var needed uint32
	if windows.GetVolumePathNamesForVolumeName(volume, &names[0], uint32(len(names)), &needed) != nil {
		return ""
	}
	best := ""
	for rest := names[:min(int(needed), len(names))]; len(rest) > 0 && rest[0] != 0; { // one after the other
		place := windows.UTF16ToString(rest)
		if best == "" || len(place) < len(best) {
			best = place
		}
		rest = rest[min(len(windows.StringToUTF16(place)), len(rest)):]
	}
	return best
}

// onDisk is false for a drive that a program only makes up. Google Drive, for
// one, calls itself a hard disk, but takes up no part of one.
func onDisk(volume string) bool {
	name, err := windows.UTF16PtrFromString(strings.TrimSuffix(volume, `\`))
	if err != nil {
		return false
	}
	handle, err := windows.CreateFile(name, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		return false
	}
	defer windows.CloseHandle(handle)
	const extents = 0x00560000 // IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS
	var found [32]byte         // how many there are, and the first of them
	var size uint32
	err = windows.DeviceIoControl(handle, extents, nil, 0, &found[0], uint32(len(found)), &size, nil)
	if errors.Is(err, windows.ERROR_MORE_DATA) {
		return true // it lies on several disks
	}
	return err == nil && size == uint32(len(found)) && binary.LittleEndian.Uint64(found[24:]) > 0
}

func measure(d disk) disk {
	place, err := windows.UTF16PtrFromString(d.Path + `\`)
	if err != nil {
		d.State = "silent"
		return d
	}
	var total, free uint64
	switch err := windows.GetDiskFreeSpaceEx(place, nil, &total, &free); {
	case errors.Is(err, windows.ERROR_ACCESS_DENIED):
		d.State = "denied"
		return d
	case err != nil || total == 0 || free > total:
		d.State = "silent" // locked by BitLocker, or broken
		return d
	}
	d.Used, d.Total, d.free = total-free, total, free
	label := make([]uint16, windows.MAX_PATH+1)
	if windows.GetVolumeInformation(place, &label[0], uint32(len(label)), nil, nil, nil, nil, 0) == nil {
		d.Label = windows.UTF16ToString(label)
	}
	return d
}

// The disk of the system alone goes into every report.
func readDisk() (used, total uint64) {
	d := measure(disk{Path: shown(systemDrive())})
	return d.Used, d.Total
}
