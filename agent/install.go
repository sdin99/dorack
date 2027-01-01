package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
)

// The name of the service and of the account it runs as.
const account = "dorack-agent"

func install(args []string) error {
	flags := flag.NewFlagSet("install", flag.ContinueOnError)
	address := flags.String("url", "", "address of Dorack")
	code := flags.String("code", "", "one-time code from the node's monitoring settings")
	gpus := flags.String("gpu", "", "off: do not read the GPUs of this host, on: read them again")
	processes := flags.Bool("processes", false, "list the programs that use this host the most as well")
	updates := flags.Bool("updates", false, "let Dorack update this agent to newer official releases")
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
		saved.NoGPU, saved.Processes, saved.Updates, saved.Home, saved.Dorack = before.NoGPU, before.Processes, before.Updates, before.Home, before.Dorack
	} else if *address != "" {
		saved.URL = *address // Dorack moved
	}
	if err != nil {
		return err
	}
	if *gpus != "" {
		saved.NoGPU = *gpus == "off"
	}
	saved.Processes = saved.Processes || *processes
	saved.Updates = saved.Updates || *updates
	if err := place(saved); err != nil {
		return fmt.Errorf("%w\nThe connection is saved. After fixing this, %s", err, retry)
	}
	fmt.Println("This host now reports to", saved.URL)
	if !private(saved.URL) {
		fmt.Println("Note: over http others on the network can read the reports, though not forge them.")
	}
	return errors.Join(finish(*docker), settleUpdates(saved), settleDorack(saved))
}

// settleUpdates adds or removes the service that installs a release.
func settleUpdates(saved config) error {
	switch saved.updates() {
	case "on":
		if err := allowUpdates(); err != nil {
			return fmt.Errorf("%w\nOnly updates from Dorack do not work. After fixing this, run \"dorack-agent updates on\"", err)
		}
		fmt.Println("Dorack may update this agent to newer official releases.")
		return nil
	case "http":
		fmt.Println("Dorack cannot update this agent over http, where others could write such a request. Connect it over https for that.")
	default:
		if saved.Updates {
			fmt.Println("This build knows no key of a release, so Dorack cannot update it.")
		}
	}
	return forbidUpdates()
}

// change turns something on or off that only this host decides about.
func change(what string, set func(saved *config, on bool), done func(saved config, on bool) error) func([]string) error {
	return func(args []string) error {
		if len(args) != 1 || (args[0] != "on" && args[0] != "off") {
			return fmt.Errorf("say \"%s on\" or \"%s off\"", what, what)
		}
		if err := ready(); err != nil {
			return err
		}
		saved, err := readConfig(configFile)
		if err != nil {
			return err
		}
		set(&saved, args[0] == "on")
		if err := place(saved); err != nil {
			return err
		}
		return done(saved, args[0] == "on")
	}
}

var switches = map[string]func([]string) error{
	"processes": change("processes", func(saved *config, on bool) { saved.Processes = on }, func(_ config, on bool) error {
		if on {
			fmt.Println("The programs that use this host the most are listed.")
		} else {
			fmt.Println("The programs of this host are no longer listed.")
		}
		return nil
	}),
	"updates": change("updates", func(saved *config, on bool) { saved.Updates = on }, func(saved config, _ bool) error { return settleUpdates(saved) }),
}

// replace writes a file completely or not at all.
func replace(path string, content []byte, mode os.FileMode) error {
	next := path + ".next"
	defer os.Remove(next)
	if err := errors.Join(writeThrough(next, content, mode), os.Chmod(next, mode)); err != nil {
		return err
	}
	if err := os.Rename(next, path); err != nil {
		return err
	}
	// The new name too. Windows does not do this for a folder, and need not.
	if folder, err := os.Open(filepath.Dir(path)); err == nil {
		folder.Sync()
		folder.Close()
	}
	return nil
}

// writeThrough returns when it is on the disk, where a power cut leaves it.
func writeThrough(path string, content []byte, mode os.FileMode) error {
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	_, err = file.Write(content)
	return errors.Join(err, file.Sync(), file.Close())
}
