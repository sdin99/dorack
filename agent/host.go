package main

import (
	"os"
	"regexp"

	"github.com/shirou/gopsutil/v4/cpu"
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

type dockerInfo struct {
	// none: no Docker here, off: not turned on, on, down: Docker does not
	// answer, stopped: the service that asks it is not running
	State      string      `json:"state"`
	Engine     string      `json:"engine,omitempty"`
	Total      int         `json:"total,omitempty"`
	Containers []container `json:"containers,omitempty"`
}

type container struct {
	Name     string `json:"name"`
	Project  string `json:"project,omitempty"`
	Image    string `json:"image,omitempty"`
	Label    string `json:"label,omitempty"` // the version its image claims
	State    string `json:"state"`
	Health   string `json:"health,omitempty"`
	ExitCode *int   `json:"exitCode,omitempty"`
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
	m.DiskUsed, m.DiskTotal = readDisk()
	m.UptimeSeconds = readUptime()
	return m
}

func readHost() hostInfo {
	var h hostInfo
	h.Name, _ = os.Hostname()
	h.OS, h.Kernel, h.Virtualization = readSystem()
	h.Arch, _ = host.KernelArch()
	h.CPUs, _ = cpu.Counts(true)
	h.Addresses = readAddresses()
	h.Programs = oneVersion(installed())
	return h
}

// oneVersion leaves out a program that is installed in several versions. Which
// of them runs is not known, and a wrong version is worse than none.
func oneVersion(found map[string][]string) map[string]string {
	single := map[string]string{}
	for program, versions := range found {
		for _, packaged := range versions {
			v := plainVersion(packaged)
			if known := single[program]; v == "" || known != "" && known != v {
				delete(single, program)
				break
			}
			single[program] = v
		}
	}
	return single
}

// 5:28.4.0-1~debian.13~trixie is version 28.4.0, packaged for Debian.
var upstream = regexp.MustCompile(`^(?:\d+:)?v?(\d+(?:\.\d+)*)`)

func plainVersion(packaged string) string {
	if m := upstream.FindStringSubmatch(packaged); m != nil {
		return m[1]
	}
	return ""
}
