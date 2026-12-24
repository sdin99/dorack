package main

import "testing"

func TestNameOfTheSystem(t *testing.T) {
	for release, want := range map[string]string{
		"NAME=x\nPRETTY_NAME=\"Debian GNU/Linux 12 (bookworm)\"\n": "Debian GNU/Linux 12 (bookworm)",
		"PRETTY_NAME='Arch Linux'":                                 "Arch Linux",
		"NAME=x":                                                   "",
	} {
		if got := prettyName(release); got != want {
			t.Errorf("%q, want %q", got, want)
		}
	}
}

func TestCardsOfGuestsAreLeftOut(t *testing.T) {
	for name, want := range map[string]bool{"eth0": false, "enp3s0": false, "vmbr0": false, "bond0": false, "tailscale0": false,
		"wg0": false, "br0": false, "br-lan": false, "docker0": true, "br-0a1b2c3d4e5f": true, "cni0": true, "virbr0": true} {
		if guests.MatchString(name) != want {
			t.Errorf("%s: %v", name, !want)
		}
	}
}

func TestCardOfTheDefaultRoute(t *testing.T) {
	const title = "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n"
	for routes, want := range map[string]string{
		"": "", title: "",
		title + "eth1\t00000000\t010200C0\t0003\t0\t0\t200\t00000000\t0\t0\t0\neth0\t00000000\t016433C6\t0003\t0\t0\t100\t00000000\t0\t0\t0\n": "eth0",
		// A VPN that takes half of all addresses is not the default route.
		title + "tun0\t00000000\t00000000\t0001\t0\t0\t0\t00000080\t0\t0\t0\neth0\t00000000\t016433C6\t0003\t0\t0\t0\t00000000\t0\t0\t0\n": "eth0",
	} {
		if got := defaultCard(routes); got != want {
			t.Errorf("%q, want %q", got, want)
		}
	}
}
