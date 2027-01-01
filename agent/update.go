package main

import (
	"context"
	"encoding/json"
	"log"
	"maps"
	"net"
	"net/url"
	"os"
	"slices"
	"time"
)

// Dorack may ask for one thing: a newer release, by its number. The agent has
// no rights to install it. It passes the request on to a second service, which
// only runs for this, accepts nothing but what the owner of the key has signed,
// and puts the old program back if the new one does not work. That service is
// not there unless somebody allowed it on this host.
type updateInfo struct {
	State   string `json:"state"`             // off, on, http: allowed, but the connection is not safe enough
	Version string `json:"version,omitempty"` // the last one tried
	Result  string `json:"result,omitempty"`
}

const (
	updateEvery = time.Minute // no matter how often Dorack asks
	updateWait  = 8 * time.Minute
	proofWait   = 2 * time.Minute // for the new program to reach Dorack
	banned      = 24 * time.Hour
)

// attempts is what the second service leaves for the first to read.
type attempts struct {
	Version string               `json:"version,omitempty"`
	Result  string               `json:"result,omitempty"`
	At      time.Time            `json:"at"`
	Failed  map[string]time.Time `json:"failed,omitempty"`
	Step    int                  `json:"step,omitempty"`  // of an update of Dorack
	Tries   int                  `json:"tries,omitempty"` // to finish that one
	file    string
}

func readAttempts() attempts { return attemptsIn(attemptsFile) }

func attemptsIn(file string) attempts {
	var a attempts
	if raw, err := os.ReadFile(file); err != nil || json.Unmarshal(raw, &a) != nil {
		a = attempts{}
	}
	a.file = file
	return a
}

func (a *attempts) save(version, result string) error {
	a.Version, a.Result, a.At = version, result, time.Now()
	if a.Failed == nil {
		a.Failed = map[string]time.Time{}
	}
	maps.DeleteFunc(a.Failed, func(_ string, at time.Time) bool { return time.Since(at) >= banned })
	switch result {
	case doesNotRun, doesNotReach, notPutBack:
		// Or a Dorack in the wrong hands could have it installed over and over.
		a.Failed[version] = a.At
	case updated:
		delete(a.Failed, version)
	}
	raw, err := json.Marshal(a)
	if err != nil {
		return err
	}
	return insist(func() error { return replace(a.file, raw, 0o644) })
}

// insist tries again for a while. On Windows a file cannot be replaced while
// somebody reads it, and virus scanners like to hold on to a program.
func insist(do func() error) (err error) {
	for range 20 {
		if err = do(); err == nil {
			return nil
		}
		time.Sleep(500 * time.Millisecond)
	}
	return err
}

func (a attempts) failed(version string) bool {
	at, known := a.Failed[version]
	return known && time.Since(at) < banned
}

// private tells whether nobody on the way could have written the answer.
// Reports are signed, but what Dorack says is not.
func private(address string) bool {
	u, err := url.Parse(address)
	if err != nil {
		return false
	}
	return u.Scheme == "https" || u.Hostname() == "localhost" || here(net.ParseIP(u.Hostname()))
}

// here tells whether an address is one of this host. What goes there never
// leaves it.
func here(ip net.IP) bool {
	if ip.IsLoopback() {
		return true
	}
	own, _ := net.InterfaceAddrs()
	return ip != nil && slices.ContainsFunc(own, func(one net.Addr) bool {
		network, ok := one.(*net.IPNet)
		return ok && network.IP.Equal(ip)
	})
}

func (c config) updates() string { return c.may(c.Updates) }

// may tells what becomes of a permission to update something.
func (c config) may(allowed bool) string {
	switch {
	case !allowed || releaseKeys == "":
		return "off"
	case !private(c.URL):
		return "http"
	}
	return "on"
}

// moved tells whether the way to Dorack is another one now. A host may get its
// address only after the agent has started, or a new one later.
func moved(before, now string) bool { return now != "off" && now != before }

// updating is where the agent is with the last request.
type updating struct {
	updateInfo
	sent    string // what Dorack last received about it
	began   time.Time
	started bool
	outcome chan string
	config  config
}

func newUpdating(c config) updating {
	u := updating{updateInfo: updateInfo{State: c.updates()}, config: c}
	// It may be this very process that was put back.
	if last := readAttempts(); last.Version != version && last.Result != trying {
		u.Version, u.Result = last.Version, last.Result
	}
	return u
}

// asked takes a request. True means that it will be done.
func (u *updating) asked(wanted string) bool {
	if u.State != "on" || u.outcome != nil || !newer(wanted, version) || time.Since(u.began) < updateEvery {
		return false
	}
	log.Printf("Dorack asks to update to %s", wanted)
	u.Version, u.Result, u.began, u.started, u.outcome = wanted, trying, time.Now(), false, make(chan string, 1)
	return true
}

func (u *updating) waiting() bool { return u.outcome != nil && !u.started }

// start does what was asked, once Dorack knows that it was understood. If it
// goes well, this process ends before there is an outcome.
func (u *updating) start(ctx context.Context) {
	u.started = true
	go func(wanted string, began time.Time, outcome chan<- string) {
		result, err := pass(ctx, wanted)
		for wait := time.Now(); result == "" && time.Since(wait) < updateWait; {
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Second):
			}
			if last := readAttempts(); last.Version == wanted && last.Result != trying && !last.At.Before(began) {
				result = last.Result
			}
		}
		if err != nil {
			log.Println("the update failed:", err)
		}
		if result == "" {
			result = otherTrouble
		}
		outcome <- result
	}(u.Version, u.began, u.outcome)
}

func (u *updating) look() {
	if u.outcome == nil {
		if state := u.config.updates(); moved(u.State, state) {
			u.State = state
		}
	}
	select {
	case u.Result = <-u.outcome:
		log.Printf("the update to %s ended: %s", u.Version, u.Result)
		u.outcome = nil
	default:
	}
}
