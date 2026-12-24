package main

import "testing"

func TestNameOfTheSystem(t *testing.T) {
	for _, one := range []struct {
		product, release string
		build            uint32
		want             string
	}{
		{"Windows 10 Pro", "25H2", 26200, "Windows 11 Pro 25H2"},
		{"Windows 10 Pro", "22H2", 19045, "Windows 10 Pro 22H2"},
		{"Windows Server 2025 Standard", "24H2", 26100, "Windows Server 2025 Standard 24H2"},
		{"Windows Server 2019 Standard", "", 17763, "Windows Server 2019 Standard"},
		{"", "", 26200, "Windows"},
	} {
		if got := systemName(one.product, one.release, one.build); got != one.want {
			t.Errorf("%q, want %q", got, one.want)
		}
	}
}

func TestCardsOfGuestsAreLeftOut(t *testing.T) {
	for name, want := range map[string]bool{"Ethernet": false, "Wi-Fi": false, "Tailscale": false, "vEthernet (External)": false,
		"vEthernet (Default Switch)": true, "vEthernet (WSL (Hyper-V firewall))": true, "vEthernet (nat)": true,
		"VMware Network Adapter VMnet8": true, "VirtualBox Host-Only Network": true} {
		if guests.MatchString(name) != want {
			t.Errorf("%s: %v", name, !want)
		}
	}
}

func TestProgramsOfTheAppList(t *testing.T) {
	for title, want := range map[string]string{
		"GrafanaOSS": "grafana", "GrafanaEnterprise": "grafana", "Jellyfin Server 12.4": "jellyfin", "PostgreSQL 17": "postgresql",
		"PostgreSQL 17 (x86)": "", "pgAdmin 4": "", "Docker Desktop": "", "Jellyfin Media Player": "", "Grafana Agent": "", "": "",
	} {
		if got := programOf(title); got != want {
			t.Errorf("%q: %q, want %q", title, got, want)
		}
	}
}
