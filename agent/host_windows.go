package main

import (
	"cmp"
	"fmt"
	"net"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// The drive Windows is on.
func readDisk() (used, total uint64) {
	home, err := windows.GetSystemWindowsDirectory()
	if err != nil {
		return 0, 0
	}
	drive, err := windows.UTF16PtrFromString(filepath.VolumeName(home) + `\`)
	if err != nil {
		return 0, 0
	}
	var free uint64
	if windows.GetDiskFreeSpaceEx(drive, nil, &total, &free) != nil || free > total {
		return 0, 0
	}
	return total - free, total
}

func readUptime() float64 { return windows.DurationSinceBoot().Seconds() }

func readSystem() (name, kernel, virtualization string) {
	v := windows.RtlGetVersion()
	kernel = fmt.Sprintf("%d.%d.%d", v.MajorVersion, v.MinorVersion, v.BuildNumber)
	about, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\Microsoft\Windows NT\CurrentVersion`, registry.QUERY_VALUE)
	if err != nil {
		return "Windows", kernel, ""
	}
	defer about.Close()
	if patch, _, err := about.GetIntegerValue("UBR"); err == nil {
		kernel += fmt.Sprintf(".%d", patch)
	}
	product, _, _ := about.GetStringValue("ProductName")
	release, _, _ := about.GetStringValue("DisplayVersion")
	return systemName(product, release, v.BuildNumber), kernel, ""
}

// Windows 11 still calls itself Windows 10 in the registry. Windows Server does
// not, although its build numbers are as high.
func systemName(product, release string, build uint32) string {
	if build >= 22000 {
		product = strings.Replace(product, "Windows 10", "Windows 11", 1)
	}
	return strings.TrimSpace(cmp.Or(product, "Windows") + " " + release)
}

func readAddresses() []address {
	const wanted = windows.GAA_FLAG_INCLUDE_GATEWAYS | windows.GAA_FLAG_SKIP_ANYCAST |
		windows.GAA_FLAG_SKIP_MULTICAST | windows.GAA_FLAG_SKIP_DNS_SERVER
	var list []byte
	var first *windows.IpAdapterAddresses
	for size, tries := uint32(16<<10), 0; ; tries++ {
		list = make([]byte, size)
		first = (*windows.IpAdapterAddresses)(unsafe.Pointer(&list[0]))
		err := windows.GetAdaptersAddresses(windows.AF_UNSPEC, wanted, 0, first, &size)
		if err == nil {
			break
		}
		if err != windows.ERROR_BUFFER_OVERFLOW || tries == 3 {
			return nil
		}
	}
	type card struct {
		address
		rank uint64
	}
	var cards []card
	for a := first; a != nil; a = a.Next {
		name := windows.UTF16PtrToString(a.FriendlyName)
		if a.OperStatus != windows.IfOperStatusUp || a.IfType == windows.IF_TYPE_SOFTWARE_LOOPBACK || guests.MatchString(name) {
			continue
		}
		var v4, v6 []string
		for u := a.FirstUnicastAddress; u != nil; u = u.Next {
			if ip := u.Address.IP(); !ip.IsGlobalUnicast() {
				continue
			} else if ip.To4() != nil {
				v4 = append(v4, ip.String())
			} else {
				v6 = append(v6, ip.String())
			}
		}
		if len(v4)+len(v6) == 0 {
			continue
		}
		// Dorack shows the first card. The one Windows sends through leads: it
		// has a gateway, and of those the lowest metric.
		rank := uint64(a.Ipv4Metric)
		if a.FirstGatewayAddress == nil {
			rank += 1 << 32
		}
		mac := net.HardwareAddr(a.PhysicalAddress[:min(int(a.PhysicalAddressLength), len(a.PhysicalAddress))])
		cards = append(cards, card{address{Name: name, MAC: mac.String(), IPs: append(v4, v6...)}, rank})
	}
	slices.SortStableFunc(cards, func(a, b card) int { return cmp.Compare(a.rank, b.rank) })
	var all []address
	for _, c := range cards {
		all = append(all, c.address)
	}
	return all
}

// Networks that Hyper-V, WSL and other hypervisors make for their guests. A
// switch somebody named themselves can be the way this host reaches the network.
var guests = regexp.MustCompile(`^(vEthernet \((Default Switch|nat|WSL.*)\)|VMware Network Adapter VMnet|VirtualBox Host-Only)`)

// Access to Docker Desktop's engine would mean access to much more.
func readDocker() (dockerInfo, error) { return dockerInfo{State: "none"}, nil }

// The programs Dorack has a version field for, as they name themselves in the
// list of installed apps. Nothing else in that list is sent. Docker Desktop is
// not here: its version is not that of its engine.
var apps = map[string]*regexp.Regexp{
	"grafana":    regexp.MustCompile(`^Grafana ?(OSS|Enterprise)$`),
	"jellyfin":   regexp.MustCompile(`^Jellyfin Server\b`),
	"postgresql": regexp.MustCompile(`^PostgreSQL \d+$`),
}

func installed() map[string][]string {
	found := map[string][]string{}
	for _, view := range []uint32{registry.WOW64_64KEY, registry.WOW64_32KEY} {
		list, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall`, registry.READ|view)
		if err != nil {
			continue
		}
		names, _ := list.ReadSubKeyNames(-1)
		for _, name := range names {
			entry, err := registry.OpenKey(list, name, registry.QUERY_VALUE|view)
			if err != nil {
				continue
			}
			title, _, _ := entry.GetStringValue("DisplayName")
			release, _, _ := entry.GetStringValue("DisplayVersion")
			entry.Close()
			if program := programOf(title); program != "" && release != "" {
				found[program] = append(found[program], release)
			}
		}
		list.Close()
	}
	return found
}

func programOf(title string) string {
	for program, pattern := range apps {
		if pattern.MatchString(strings.TrimSpace(title)) {
			return program
		}
	}
	return ""
}
