package main

import (
	"math"
	"net"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
)

// The share in use comes out as df shows it. Blocks that are reserved for root
// count neither as used nor as space.
func readDisk() (used, total uint64) {
	d, err := disk.Usage("/")
	if err != nil {
		return 0, 0
	}
	return d.Used, d.Used + d.Free
}

// Not host.Uptime: inside an LXC container that is the uptime of its host.
func readUptime() float64 {
	raw, _ := os.ReadFile("/proc/uptime")
	first, _, _ := strings.Cut(string(raw), " ")
	seconds, _ := strconv.ParseFloat(first, 64)
	return seconds
}

func readSystem() (name, kernel, virtualization string) {
	raw, err := os.ReadFile("/etc/os-release")
	if err != nil {
		raw, _ = os.ReadFile("/usr/lib/os-release")
	}
	kernel, _ = host.KernelVersion()
	// systemd leaves the kind of container here, readable by everyone.
	if kind, err := os.ReadFile("/run/systemd/container"); err == nil {
		virtualization = strings.TrimSpace(string(kind))
	} else if kind, role, err := host.Virtualization(); err == nil && role == "guest" {
		virtualization = kind
	}
	return prettyName(string(raw)), kernel, virtualization
}

func prettyName(release string) string {
	for line := range strings.Lines(release) {
		if value, found := strings.CutPrefix(strings.TrimSpace(line), "PRETTY_NAME="); found {
			return strings.Trim(value, `"'`)
		}
	}
	return ""
}

func readAddresses() []address {
	interfaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	routes, _ := os.ReadFile("/proc/net/route")
	main := defaultCard(string(routes))
	var all []address
	for _, i := range interfaces {
		if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagLoopback != 0 || guests.MatchString(i.Name) {
			continue
		}
		found, err := i.Addrs()
		if err != nil {
			continue
		}
		var ips []string
		for _, a := range found {
			if n, ok := a.(*net.IPNet); ok && n.IP.IsGlobalUnicast() {
				ips = append(ips, n.IP.String())
			}
		}
		if len(ips) > 0 {
			all = append(all, address{Name: i.Name, MAC: i.HardwareAddr.String(), IPs: ips})
			// Dorack shows the first one.
			if i.Name == main {
				last := len(all) - 1
				all = slices.Insert(all[:last], 0, all[last])
			}
		}
	}
	return all
}

// defaultCard names the card that the default route uses. Fields: card,
// destination, gateway, flags, references, use, metric, mask.
func defaultCard(routes string) string {
	card, lowest := "", math.MaxInt
	for line := range strings.Lines(routes) {
		f := strings.Fields(line)
		if len(f) < 8 || f[1] != "00000000" || f[7] != "00000000" {
			continue
		}
		if metric, err := strconv.Atoi(f[6]); err == nil && metric < lowest {
			card, lowest = f[0], metric
		}
	}
	return card
}

// Networks that containers and guests bring along. There can be many, and none
// is an address of this host. A bridge somebody named, such as vmbr0, is one.
var guests = regexp.MustCompile("^(docker|br-[0-9a-f]{12}$|podman|cni|flannel|cali|cilium|lxcbr|lxdbr|virbr|kube-|nodelocaldns)")
