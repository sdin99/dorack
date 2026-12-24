package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"reflect"
	"strings"
	"testing"
	"time"
)

// This program itself stands in for nvidia-smi.
func TestMain(m *testing.M) {
	if text, stand := os.LookupEnv("STAND_IN"); stand {
		fmt.Print(text)
		if strings.Contains(text, "failed") {
			os.Exit(9)
		}
		if os.Getenv("STAY") != "" {
			time.Sleep(time.Minute)
		}
		os.Exit(0)
	}
	if os.Getenv("STAND_IN_AGENT") != "" {
		endTogether()
		child := standIn("", "STAY=1", "STAND_IN_AGENT=")
		if err := child.Start(); err != nil {
			os.Exit(1)
		}
		fmt.Println(child.Process.Pid)
		time.Sleep(time.Minute)
	}
	os.Exit(m.Run())
}

func standIn(text string, more ...string) *exec.Cmd {
	command := exec.Command(os.Args[0])
	command.Env = append(append(os.Environ(), "STAND_IN="+text), more...)
	return command
}

func TestNvidiaCards(t *testing.T) {
	percent := func(v float64) *float64 { return &v }
	const gib = 1 << 30
	for line, want := range map[string]gpu{
		"0, NVIDIA GeForce RTX 4070 Laptop GPU, 6, 6144, 8192, 50.81, 20.26": {Name: "NVIDIA GeForce RTX 4070 Laptop GPU",
			Percent: percent(6), MemoryUsed: 6 * gib, MemoryTotal: 8 * gib, Celsius: 50.81, Watts: 20.26},
		"0, NVIDIA GeForce RTX 4090, 0, 0, 24576, 35, 14.02": {Name: "NVIDIA GeForce RTX 4090",
			Percent: percent(0), MemoryTotal: 24 * gib, Celsius: 35, Watts: 14.02},
		// A DGX Spark, and a card that says nothing.
		"0, NVIDIA GB10, 41, [N/A], [N/A], 52, 11.40":                      {Name: "NVIDIA GB10", Percent: percent(41), Celsius: 52, Watts: 11.4},
		"0, Tesla K80, [Not Supported], [N/A], 4096, [Unknown Error], nan": {Name: "Tesla K80"},
	} {
		if _, got, ok := nvidiaLine(line); !ok || !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %+v %v", line, got, ok)
		}
	}
	for _, line := range []string{"", "No devices were found", "index, name, a, b, c, d, e", "0, x, 1, 2"} {
		if _, _, ok := nvidiaLine(line); ok {
			t.Errorf("%q counted as a card", line)
		}
	}
}

func TestNvidiaSMIIsFollowed(t *testing.T) {
	var r nvidiaReader
	const lines = "1, B, 20, 1, 2, 40, 9\n0, A, 10, 1, 2, 40, 9\n1, B, 30, 1, 2, 40, 9\n"
	if reason := r.follow(standIn(lines)); reason != "nvidia-smi ended" {
		t.Errorf("reason %q", reason)
	}
	got := r.latest()
	if len(got) != 2 || got[0].Name != "A" || got[1].Name != "B" || *got[1].Percent != 30 {
		t.Errorf("%+v", got)
	}
	// A card that hangs, or a driver that is gone, must not leave old values.
	r.last[0] = nvidiaReading{got[0], time.Now().Add(-nvidiaFresh)}
	if got = r.latest(); len(got) != 1 || got[0].Name != "B" {
		t.Errorf("%+v", got)
	}
	reason := r.follow(standIn("NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver.\n\n"))
	if !strings.Contains(reason, "communicate with the NVIDIA driver") {
		t.Errorf("reason %q", reason)
	}
	if reason := r.follow(exec.Command(os.Args[0] + "-is-not-there")); reason == "" {
		t.Error("a program that cannot start gave no reason")
	}
}

func TestReportsWithoutGPUsSayNothingAboutThem(t *testing.T) {
	raw, err := json.Marshal(metrics{})
	if err != nil || strings.Contains(string(raw), "gpu") {
		t.Errorf("%s %v", raw, err)
	}
	if m := readMetrics(false); m.GPUs != nil {
		t.Errorf("GPUs were read although that is off: %+v", m.GPUs)
	}
}
