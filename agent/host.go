package main

import (
	"net"
	"os"
	"regexp"
	"strconv"
	"strings"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/mem"
)

// Everything that is ever sent is in these types.
type report struct {
	Instance string      `json:"instance"`
	Version  string      `json:"version"`
	Host     *hostInfo   `json:"host,omitempty"`
	Docker   *dockerInfo `json:"docker,omitempty"`
	Metrics  metrics     `json:"metrics"`
}

type hostInfo struct {
	Name           string            `json:"name,omitempty"`
	OS             string            `json:"os,omitempty"`
	Kernel         string            `json:"kernel,omitempty"`
	Arch           string            `json:"arch,omitempty"`
	Virtualization string            `json:"virtualization,omitempty"`
	CPUs           int               `json:"cpus,omitempty"`
	Addresses      []address         `json:"addresses,omitempty"`
	Programs       map[string]string `json:"programs,omitempty"`
}

type address struct {
	Name string   `json:"name"`
	MAC  string   `json:"mac,omitempty"`
	IPs  []string `json:"ips"`
}

type metrics struct {
	CPUPercent    *float64 `json:"cpuPercent,omitempty"` // 0 is a reading too
	MemoryUsed    uint64   `json:"memoryUsed,omitempty"`
	MemoryTotal   uint64   `json:"memoryTotal,omitempty"`
	DiskUsed      uint64   `json:"diskUsed,omitempty"`
	DiskTotal     uint64   `json:"diskTotal,omitempty"`
	UptimeSeconds float64  `json:"uptimeSeconds,omitempty"`
}

// A value that cannot be read is left out. Being alive is the main message.
func readMetrics() metrics {
	var m metrics
	// Since the previous call.
	if use, err := cpu.Percent(0, false); err == nil && len(use) == 1 {
		m.CPUPercent = &use[0]
	}
	// "Used" as the node_exporter check counts it: what nobody else could have.
	if v, err := mem.VirtualMemory(); err == nil && v.Total >= v.Available {
		m.MemoryUsed, m.MemoryTotal = v.Total-v.Available, v.Total
	}
	if d, err := disk.Usage("/"); err == nil && d.Total >= d.Free {
		m.DiskUsed, m.DiskTotal = d.Total-d.Free, d.Total
	}
	// Not host.Uptime: inside an LXC container that is the uptime of its host.
	if raw, err := os.ReadFile("/proc/uptime"); err == nil {
		first, _, _ := strings.Cut(string(raw), " ")
		m.UptimeSeconds, _ = strconv.ParseFloat(first, 64)
	}
	return m
}

func readHost() hostInfo {
	var h hostInfo
	h.Name, _ = os.Hostname()
	raw, err := os.ReadFile("/etc/os-release")
	if err != nil {
		raw, _ = os.ReadFile("/usr/lib/os-release")
	}
	h.OS = prettyName(string(raw))
	h.Kernel, _ = host.KernelVersion()
	h.Arch, _ = host.KernelArch()
	h.CPUs, _ = cpu.Counts(true)
	// systemd leaves the kind of container here, readable by everyone.
	if kind, err := os.ReadFile("/run/systemd/container"); err == nil {
		h.Virtualization = strings.TrimSpace(string(kind))
	} else if kind, role, err := host.Virtualization(); err == nil && role == "guest" {
		h.Virtualization = kind
	}
	h.Addresses = readAddresses()
	h.Programs = readPrograms()
	return h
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
		}
	}
	return all
}

// Networks that containers and guests bring along. There can be many, and none
// is an address of this host. A bridge somebody named, such as vmbr0, is one.
var guests = regexp.MustCompile("^(docker|br-[0-9a-f]{12}$|podman|cni|flannel|cali|cilium|lxcbr|lxdbr|virbr|kube-|nodelocaldns)")
