package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"strings"
)

// The name of the service and of the account it runs as.
const account = "dorack-agent"

func install(args []string) error {
	flags := flag.NewFlagSet("install", flag.ContinueOnError)
	address := flags.String("url", "", "address of Dorack")
	code := flags.String("code", "", "one-time code from the node's monitoring settings")
	gpus := flags.String("gpu", "", "off: do not read the GPUs of this host, on: read them again")
	docker := new(bool)
	if listsDocker {
		docker = flags.Bool("docker", false, "list this host's Docker containers as well")
	}
	if err := flags.Parse(args); err != nil {
		return errors.New("nothing was changed")
	}
	if *gpus != "" && *gpus != "on" && *gpus != "off" {
		return errors.New(`say "--gpu off" or "--gpu on"`)
	}
	if err := ready(); err != nil {
		return err
	}
	if *address != "" {
		clean, err := checkURL(*address)
		if err != nil {
			return err
		}
		*address = clean
	}

	// Connect first. If that fails, this host stays exactly as it was.
	before, err := readConfig(configFile)
	saved := before
	if *code != "" {
		if *address == "" {
			return errors.New("--code needs --url as well")
		}
		saved, err = enroll(context.Background(), *address, *code)
		saved.NoGPU = before.NoGPU
	} else if *address != "" {
		saved.URL = *address // Dorack moved
	}
	if err != nil {
		return err
	}
	if *gpus != "" {
		saved.NoGPU = *gpus == "off"
	}
	if err := place(saved); err != nil {
		return fmt.Errorf("%w\nThe connection is saved. After fixing this, %s", err, retry)
	}
	fmt.Println("This host now reports to", saved.URL)
	if strings.HasPrefix(saved.URL, "http://") {
		fmt.Println("Note: over http others on the network can read the reports, though not forge them.")
	}
	return finish(*docker)
}

// replace writes a file completely or not at all.
func replace(path string, content []byte, mode os.FileMode) error {
	next := path + ".next"
	defer os.Remove(next)
	if err := errors.Join(os.WriteFile(next, content, mode), os.Chmod(next, mode)); err != nil {
		return err
	}
	return os.Rename(next, path)
}
