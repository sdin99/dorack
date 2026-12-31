// dorack-agent tells one Dorack server how this host is doing. It takes no
// commands. Where somebody allowed it, Dorack can ask for a newer release of
// this program or of itself by its number; see update.go and dorack.go.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"
)

// Set by the release build.
var version = "dev"

func main() {
	log.SetFlags(0) // the system's log adds the time
	command := ""
	if len(os.Args) > 1 {
		command = os.Args[1]
	}
	var err error
	switch command {
	case "run":
		err = run()
	case "install":
		err = install(os.Args[2:])
	case "uninstall":
		err = uninstall()
	case "show":
		err = show()
	case "version", "--version":
		fmt.Println("dorack-agent", version, "(AGPL-3.0-only, https://github.com/sdin99/dorack)")
	case "help", "--help", "-h":
		fmt.Print(usage)
	default:
		only := more[command] // what this system alone has
		if only == nil {
			only = switches[command]
		}
		if only == nil {
			fmt.Fprint(os.Stderr, usage)
			os.Exit(2)
		}
		err = only(os.Args[2:])
	}
	if err != nil {
		log.Println("dorack-agent:", err)
		os.Exit(1)
	}
}

func untilStopped(work func(context.Context) error) error {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	return work(ctx)
}

func serve(ctx context.Context) error {
	saved, err := readConfig(configFile)
	if err != nil {
		return err
	}
	log.Printf("dorack-agent %s, reporting to %s", version, saved.URL)
	return newAgent(saved).run(ctx)
}

func show() error {
	saved, unknown := readConfig(configFile) // before it is connected, everything is shown
	ctx, stop := context.WithCancel(context.Background())
	ended := make(chan struct{})
	go func() {
		defer close(ended)
		if !saved.NoGPU {
			nvidia.watch(ctx)
		}
	}()
	defer func() {
		stop()
		select {
		case <-ended: // nothing stays behind
		case <-time.After(time.Second):
		}
	}()
	var busiest ranking
	cpus := readHost().CPUs
	readMetrics(false)
	busiest.read(cpus)
	time.Sleep(time.Second) // CPU use is a difference between two moments
	for wait := 0; wait < 5 && !saved.NoGPU && nvidiaSMI() != "" && len(nvidia.latest()) == 0; wait++ {
		time.Sleep(time.Second)
	}
	host := readHost()
	containers, err := readDocker()
	if err != nil {
		log.Println("Run this as root to see the containers as well.")
	}
	out := json.NewEncoder(os.Stdout)
	out.SetIndent("", "  ")
	message := report{Instance: newInstance(), Version: version, Host: &host, Docker: &containers, Metrics: readMetrics(!saved.NoGPU),
		Update: &updateInfo{State: saved.updates()}}
	if updatesDorack {
		dorack := newDorackUpdate(saved)
		message.Dorack = &dorack.dorackInfo
	}
	if saved.Processes || unknown != nil {
		list := busiest.read(cpus)
		message.Processes = &list
	}
	message.Disks = new(disks).read()
	if !saved.Home {
		message.Disks = withoutHome(message.Disks)
	}
	return out.Encode(message)
}
