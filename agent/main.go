// dorack-agent tells one Dorack server how this host is doing. It only sends.
// Nothing it receives can make it read, run or change anything here.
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

const usage = `dorack-agent reports the state of this host to Dorack.

  dorack-agent install --url https://dorack.example.com --code XXXX-XXXX-XXXX
                          connect this host and start the service
                          add --docker to list this host's containers as well
  dorack-agent install    start the service again after an update
  dorack-agent docker on  list this host's containers; "docker off" stops that
  dorack-agent uninstall  stop the service and remove everything
  dorack-agent show       print what would be sent
  dorack-agent version
`

func main() {
	log.SetFlags(0) // the journal adds the time
	command := ""
	if len(os.Args) > 1 {
		command = os.Args[1]
	}
	var err error
	switch command {
	case "run":
		err = serve()
	case "list-containers": // the second service
		ctx, stop := untilStopped()
		defer stop()
		err = listContainers(ctx)
	case "install":
		err = install(os.Args[2:])
	case "docker":
		err = switchDocker(os.Args[2:])
	case "uninstall":
		err = uninstall()
	case "show":
		err = show()
	case "version", "--version":
		fmt.Println("dorack-agent", version, "(AGPL-3.0-only, https://github.com/sdin99/sorack)")
	case "help", "--help", "-h":
		fmt.Print(usage)
	default:
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	if err != nil {
		log.Println("dorack-agent:", err)
		os.Exit(1)
	}
}

func untilStopped() (context.Context, context.CancelFunc) {
	return signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
}

func serve() error {
	saved, err := readConfig(configFile)
	if err != nil {
		return err
	}
	ctx, stop := untilStopped()
	defer stop()
	log.Printf("dorack-agent %s, reporting to %s", version, saved.URL)
	return newAgent(saved).run(ctx)
}

func show() error {
	readMetrics()
	time.Sleep(time.Second) // CPU use is a difference between two moments
	host := readHost()
	containers, err := readDocker()
	if err != nil {
		log.Println("Run this as root to see the containers as well.")
	}
	out := json.NewEncoder(os.Stdout)
	out.SetIndent("", "  ")
	return out.Encode(report{Instance: newInstance(), Version: version, Host: &host, Docker: &containers, Metrics: readMetrics()})
}
