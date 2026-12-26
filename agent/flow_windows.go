package main

import (
	"unsafe"

	diskio "github.com/shirou/gopsutil/v4/disk"
	"golang.org/x/sys/windows"
)

func readCounters() counters {
	var c counters
	c.netIn, c.netOut = cardBytes()
	if disks, err := diskio.IOCounters(); err == nil && len(disks) > 0 {
		var read, written uint64
		for _, d := range disks {
			read, written = read+d.ReadBytes, written+d.WriteBytes
		}
		c.diskRead, c.diskWrite = total(read, written, true)
	}
	return c
}

// cardBytes adds up the real cards. What goes through a switch of Hyper-V or a
// VPN goes through one of them too. A card that belongs to such a switch has no
// address, so it is only in this list.
func cardBytes() (*uint64, *uint64) {
	var table *windows.MibIfTable2
	if windows.GetIfTable2Ex(windows.MibIfTableNormal, &table) != nil {
		return nil, nil
	}
	defer windows.FreeMibTable(unsafe.Pointer(table))
	const hardware, filter = 1, 2 // a filter shows its card a second time
	var in, out uint64
	found := false
	for _, card := range unsafe.Slice(&table.Table[0], table.NumEntries) {
		if card.InterfaceAndOperStatusFlags&(hardware|filter) == hardware && card.OperStatus == windows.IfOperStatusUp {
			in, out, found = in+card.InOctets, out+card.OutOctets, true
		}
	}
	return total(in, out, found)
}

// Windows has no such count.
func readOOMKills() *uint64 { return nil }
