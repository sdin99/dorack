package main

import (
	"context"
	"log"
	"time"
)

// Dorack cannot replace its own container. If it runs on this host, and somebody
// allowed it here, the agent can have that done. It is asked like it is asked to
// update itself: by the number of a release and nothing else. The agent fetches
// that release and passes it on to a service of its own, which accepts only what
// the owner of the key has signed. See dorack_linux.go.
type dorackInfo struct {
	State string `json:"state"` // as in updateInfo
	// Which Dorack it is. It must be the one that asks.
	ID      string `json:"id,omitempty"`
	Version string `json:"version,omitempty"` // the last one tried
	Result  string `json:"result,omitempty"`
	Step    int    `json:"step,omitempty"` // of four, while it goes on
}

const (
	takenWithin = 30 * time.Second // by the other service
	dorackLimit = 2 * time.Hour    // for all of it; a slow download may take long
)

// dorackUpdate is where the agent is with the last request.
type dorackUpdate struct {
	dorackInfo
	sent    string
	began   time.Time
	given   time.Time // when it was passed on
	started bool
	outcome chan string // of passing it on: empty when it was taken
	config  config
}

func newDorackUpdate(c config) dorackUpdate {
	u := dorackUpdate{dorackInfo: dorackInfo{State: c.may(c.Dorack != "")}, given: time.Now(), config: c}
	if u.State != "on" {
		return u
	}
	u.ID = dorackID()
	last := attemptsIn(dorackAttempts)
	u.Version, u.Result, u.Step = last.Version, last.Result, last.Step
	return u
}

// asked takes a request. True means that it will be done.
func (u *dorackUpdate) asked(wanted string) bool {
	if u.State != "on" || u.Result == trying || !plainNumber.MatchString(wanted) || time.Since(u.began) < updateEvery {
		return false
	}
	log.Printf("Dorack asks to be updated to %s", wanted)
	u.Version, u.Result, u.Step, u.began, u.started, u.outcome = wanted, trying, 0, time.Now(), false, make(chan string, 1)
	return true
}

func (u *dorackUpdate) waiting() bool { return u.outcome != nil && !u.started }

func (u *dorackUpdate) start(ctx context.Context) {
	u.started = true
	go func(wanted string, outcome chan<- string) {
		result, err := passDorack(ctx, wanted)
		if err != nil {
			log.Println("the update of Dorack failed:", err)
		}
		outcome <- result
	}(u.Version, u.outcome)
}

// look reads how far it is. Dorack is not there for a part of the time, and
// learns the rest when it is back.
func (u *dorackUpdate) look() {
	if u.Result != trying {
		if state := u.config.may(u.config.Dorack != ""); moved(u.State, state) {
			*u = newDorackUpdate(u.config)
		}
		return
	}
	if u.outcome != nil {
		select {
		case result := <-u.outcome:
			u.outcome, u.given = nil, time.Now()
			if result != "" {
				u.Result = result
				return
			}
		default:
			return
		}
	}
	switch last := attemptsIn(dorackAttempts); {
	case last.Version == u.Version && !last.At.Before(u.began):
		u.Result, u.Step = last.Result, last.Step
		if last.Result == trying && time.Since(last.At) > dorackLimit+10*time.Minute {
			u.Result = otherTrouble
		}
	case time.Since(u.given) > takenWithin:
		u.Result = otherTrouble
	}
	if u.Result != trying {
		u.Step = 0
		log.Printf("the update of Dorack to %s ended: %s", u.Version, u.Result)
	}
}
