package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAMDCards(t *testing.T) {
	drm := t.TempDir()
	put := func(card string, files map[string]string) {
		for name, text := range files {
			path := filepath.Join(drm, card, "device", name)
			if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
	put("card0", map[string]string{"device": "0x1912\n"}) // another maker
	put("card1", map[string]string{"gpu_busy_percent": "7\n", "device": "0x744c\n", "revision": "0xc8\n",
		"mem_info_vram_used": "1073741824\n", "mem_info_vram_total": "25753026560\n", "gpu_metrics": "\x78\x00\x01\x03",
		"hwmon/hwmon3/temp1_input": "48000\n", "hwmon/hwmon3/power1_average": "23000000\n"})
	put("card2", map[string]string{"gpu_busy_percent": "0\n", "device": "0x15bf\n", "revision": "0xc4\n",
		"mem_info_vram_used": "400000000\n", "mem_info_vram_total": "536870912\n", "gpu_metrics": "\x88\x00\x02\x01",
		"hwmon/hwmon4/temp1_input": "41000\n", "hwmon/hwmon4/power1_input": "9000000\n"})
	names := filepath.Join(drm, "amdgpu.ids")
	os.WriteFile(names, []byte("# List of AMDGPU IDs\n1.0.0\n744C,\tCC,\tAMD Radeon RX 7900 XT\n744C,\tC8,\tAMD Radeon RX 7900 XTX\n"), 0o644)

	got := amdGPUs(drm, filepath.Join(drm, "missing"), names)
	if len(got) != 2 {
		t.Fatalf("%+v", got)
	}
	if g := got[0]; g.Name != "AMD Radeon RX 7900 XTX" || g.Integrated || *g.Percent != 7 || g.MemoryUsed != 1<<30 ||
		g.MemoryTotal != 25753026560 || g.Celsius != 48 || g.Watts != 23 {
		t.Errorf("%+v", g)
	}
	if g := got[1]; g.Name != "AMD GPU" || !g.Integrated || *g.Percent != 0 || g.MemoryTotal != 0 || g.Celsius != 41 || g.Watts != 0 {
		t.Errorf("%+v", g)
	}
}

func TestDevicesOfTheService(t *testing.T) {
	plain, withCard := reporter.sandbox(), service{nvidia: true}.sandbox()
	if !strings.Contains(plain, "PrivateDevices=yes") || strings.Contains(plain, "DeviceAllow") {
		t.Error("a host without an NVIDIA driver must not see devices:\n" + plain)
	}
	if strings.Contains(withCard, "PrivateDevices") || !strings.Contains(withCard, "DevicePolicy=closed\nDeviceAllow=char-nvidia* rw\n") {
		t.Error("only NVIDIA devices may be used:\n" + withCard)
	}
	// Everything else stays as it was.
	if strings.Count(withCard, "=yes") != strings.Count(plain, "=yes")-1 || lister.nvidia {
		t.Error(withCard)
	}
}
