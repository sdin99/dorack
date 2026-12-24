package main

import (
	"os"
	"path/filepath"
	"strings"
)

// Fixed places: this also runs as root, during the installation.
func nvidiaSMI() string {
	for _, path := range []string{"/usr/bin/nvidia-smi", "/usr/lib/wsl/lib/nvidia-smi"} {
		if _, err := os.Stat(path); err == nil {
			return path
		}
	}
	return ""
}

// systemd ends everything the service started.
func endTogether() {}

// The kernel's own driver for AMD cards has files that everyone may read.
func kernelGPUs() []gpu {
	// A container sees the cards of its host there, also those it may not use.
	if _, err := os.Stat("/run/systemd/container"); err == nil {
		return nil
	}
	return amdGPUs("/sys/class/drm", "/usr/share/libdrm/amdgpu.ids", "/opt/amdgpu/share/libdrm/amdgpu.ids")
}

func amdGPUs(drm string, names ...string) []gpu {
	cards, _ := filepath.Glob(filepath.Join(drm, "card*", "device", "gpu_busy_percent"))
	var all []gpu
	for _, busy := range cards {
		card := filepath.Dir(busy)
		read := func(pattern string) string {
			if found, _ := filepath.Glob(filepath.Join(card, pattern)); len(found) > 0 {
				raw, _ := os.ReadFile(found[0])
				return strings.TrimSpace(string(raw))
			}
			return ""
		}
		number := func(pattern string) float64 {
			if v := reading(read(pattern)); v != nil {
				return *v
			}
			return 0
		}
		g := gpu{Name: "AMD GPU", Percent: reading(read("gpu_busy_percent")), Celsius: number("hwmon/hwmon*/temp1_input") / 1000}
		if name := amdName(read("device"), read("revision"), names); name != "" {
			g.Name = name
		}
		// The third byte is the format of this table: 1 on cards, above that on
		// processors with a GPU. Their power is that of the whole chip.
		table, _ := os.ReadFile(filepath.Join(card, "gpu_metrics"))
		if g.Integrated = len(table) > 2 && table[2] > 1; !g.Integrated {
			g.MemoryUsed, g.MemoryTotal = uint64(number("mem_info_vram_used")), uint64(number("mem_info_vram_total"))
			// Which of the two there is depends on the card.
			g.Watts = max(number("hwmon/hwmon*/power1_average"), number("hwmon/hwmon*/power1_input")) / 1e6
		}
		all = append(all, g)
	}
	return all
}

// amdName looks a card up in the list that comes with AMD's graphics library.
// A line has the device, its revision and the name: 744C, C8, AMD Radeon RX 7900 XTX
func amdName(device, revision string, lists []string) string {
	for _, list := range lists {
		raw, _ := os.ReadFile(list)
		for line := range strings.Lines(string(raw)) {
			f := strings.SplitN(line, ",", 3)
			if len(f) == 3 && strings.EqualFold("0x"+strings.TrimSpace(f[0]), device) &&
				strings.EqualFold("0x"+strings.TrimSpace(f[1]), revision) {
				return strings.TrimSpace(f[2])
			}
		}
	}
	return ""
}
