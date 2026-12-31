package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// The key is made on this host and never leaves it.
type config struct {
	URL     string `json:"url"`
	AgentID string `json:"agentId"`
	Key     []byte `json:"key"` // Ed25519 seed
	NoGPU   bool   `json:"noGpu,omitempty"`
	// Both off unless somebody turned them on here. Dorack cannot.
	Processes bool `json:"processes,omitempty"`
	Updates   bool `json:"updates,omitempty"`
	Home      bool `json:"home,omitempty"` // measure /home as well, on Linux
	// The folder of the Dorack on this host, if it may be updated from its page.
	Dorack string `json:"dorack,omitempty"`
}

func readConfig(path string) (config, error) {
	var c config
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return c, errors.New("this host is not connected yet; run the install command from Dorack")
	}
	if err != nil {
		return c, err
	}
	if json.Unmarshal(raw, &c) != nil || c.URL == "" || c.AgentID == "" || len(c.Key) != ed25519.SeedSize {
		return c, fmt.Errorf("%s is damaged; connect again with a new code from Dorack", path)
	}
	return c, nil
}

func newInstance() string { return rand.Text() }

// Accept what people paste, but nothing that would hide where reports go.
func checkURL(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", errors.New("--url must be the address of Dorack, such as https://dorack.example.com")
	}
	return strings.TrimRight(u.String(), "/"), nil
}

type client struct {
	url  string
	key  ed25519.PrivateKey
	http *http.Client
}

func newClient(address string, key ed25519.PrivateKey) *client {
	return &client{address, key, &http.Client{
		Timeout: 10 * time.Second,
		// Following would turn a report into a page visit, or send it elsewhere.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

// The only fields read from an answer. There is no place for a command: Update
// is the number of a release, and see update.go for what becomes of it.
type answer struct {
	status  int
	place   string
	AgentID string `json:"agentId"`
	Next    string `json:"next"`
	Full    bool   `json:"full"`
	Update  string `json:"update"`
	Dorack  string `json:"dorack"` // likewise, for Dorack itself
	Error   string `json:"error"`
}

func (c *client) post(ctx context.Context, path, purpose string, message any, headers map[string]string) (answer, error) {
	var a answer
	body, err := json.Marshal(message)
	if err != nil {
		return a, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, c.url+"/api/agent/"+path, bytes.NewReader(body))
	if err != nil {
		return a, err
	}
	signature := ed25519.Sign(c.key, append([]byte(purpose+"\n"), body...))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("User-Agent", "dorack-agent/"+version)
	request.Header.Set("X-Dorack-Signature", base64.StdEncoding.EncodeToString(signature))
	// Sending a message twice is harmless: a used number or code gets its own
	// answer. So let Go repeat it when the server just closed an idle connection.
	request.Header["Idempotency-Key"] = []string{}
	for name, value := range headers {
		request.Header.Set(name, value)
	}
	response, err := c.http.Do(request)
	if err != nil {
		return a, err
	}
	defer response.Body.Close()
	a.status, a.place = response.StatusCode, response.Header.Get("Location")
	raw, err := io.ReadAll(io.LimitReader(response.Body, 64<<10))
	if err != nil {
		return a, err
	}
	if json.Unmarshal(raw, &a) != nil {
		a = answer{status: a.status, place: a.place} // a login or error page
	}
	return a, nil
}

// enroll trades a one-time code for a connection.
func enroll(ctx context.Context, address, code string) (config, error) {
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return config{}, err
	}
	host := readHost()
	message := struct {
		report
		Code      string `json:"code"`
		PublicKey []byte `json:"publicKey"`
	}{report{Instance: newInstance(), Version: version, Host: &host}, code, public}
	c := newClient(address, private)
	var a answer
	// If only the answer was lost, Dorack gives it again to the same key.
	for try := 1; ; try++ {
		a, err = c.post(ctx, "enroll", "dorack-agent-enroll", message, nil)
		if err == nil || try == 3 {
			break
		}
		select {
		case <-ctx.Done():
			return config{}, ctx.Err()
		case <-time.After(2 * time.Second):
		}
	}
	if err != nil {
		return config{}, fmt.Errorf("Dorack could not be reached: %w", err)
	}
	if a.status == http.StatusOK && a.AgentID != "" {
		return config{URL: address, AgentID: a.AgentID, Key: private.Seed()}, nil
	}
	return config{}, errors.New(refusal(a))
}

func refusal(a answer) string {
	const again = " Make a new one in the node's monitoring settings."
	switch a.Error {
	case "code_used":
		return "this code has already been used." + again
	case "code_expired":
		return "this code has expired." + again
	case "code_unknown":
		return "Dorack does not know this code." + again
	case "invalid_request":
		return "Dorack could not read the code. Copy the whole command again."
	case "rate_limited":
		return "too many attempts. Wait a minute and try again."
	}
	if a.place != "" {
		return fmt.Sprintf("this address leads to %s. Use the address Dorack itself answers on, and let /api/agent/ through if a login page stands in front of it.", a.place)
	}
	return fmt.Sprintf("this address did not answer as Dorack (status %d). Check it, update Dorack if it is older than this agent, and let /api/agent/ through if a login page stands in front of it.", a.status)
}

const (
	reportEvery = 5 * time.Second
	hostEvery   = 10 * time.Minute
	// Still well within the shortest time after which Dorack reports a loss.
	refusedEvery = 15 * time.Second
	refusedTimes = 3
)

type agent struct {
	client   *client
	id       string
	gpus     bool
	instance string
	number   string
	hostAt   time.Time // when Dorack last received the host's details
	docker   string    // what it last received about Docker
	state    string    // what the journal last said
	refused  int
	update   updating
	dorack   dorackUpdate
	// nil: nobody allowed the list of processes here
	busiest     *ranking
	processesAt time.Time
	cpus        int
	disks       disks
	disksAt     time.Time
}

func newAgent(c config) *agent {
	a := &agent{client: newClient(c.URL, ed25519.NewKeyFromSeed(c.Key)), id: c.AgentID, gpus: !c.NoGPU, instance: newInstance(), update: newUpdating(c), dorack: newDorackUpdate(c)}
	if c.Processes {
		a.busiest = &ranking{}
	}
	return a
}

func (a *agent) run(ctx context.Context) error {
	if a.gpus {
		go nvidia.watch(ctx)
	}
	readMetrics(false)
	for wait := time.Second; ; { // the first second is what CPU use is measured over
		select {
		case <-ctx.Done():
			a.leave(ctx)
			return nil
		case <-time.After(wait):
		}
		began := time.Now()
		pause, connected := a.beat(ctx)
		if !connected {
			return nil
		}
		wait = max(0, pause-time.Since(began))
	}
}

// beat sends one report. It returns the time until the next one, and whether
// this host is still connected.
func (a *agent) beat(ctx context.Context) (time.Duration, bool) {
	message := report{Instance: a.instance, Version: version, Metrics: readMetrics(a.gpus)}
	if a.hostAt.IsZero() || time.Since(a.hostAt) >= hostEvery {
		host := readHost()
		message.Host = &host
		a.cpus = host.CPUs
	}
	if a.busiest != nil && time.Since(a.processesAt) >= processesEvery {
		a.processesAt = time.Now()
		list := a.busiest.read(a.cpus) // the first has no names, as there is nothing to compare with
		message.Processes = &list
	}
	if time.Since(a.disksAt) >= disksEvery {
		a.disksAt = time.Now()
		message.Disks = a.disks.read()
	}
	a.update.look()
	update, _ := json.Marshal(a.update.updateInfo)
	if message.Host != nil || string(update) != a.update.sent {
		state := a.update.updateInfo
		message.Update = &state
	}
	a.dorack.look()
	dorack, _ := json.Marshal(a.dorack.dorackInfo)
	if updatesDorack && (message.Host != nil || string(dorack) != a.dorack.sent) {
		state := a.dorack.dorackInfo
		message.Dorack = &state
	}
	containers, _ := readDocker()
	raw, _ := json.Marshal(containers)
	if message.Host != nil || string(raw) != a.docker {
		message.Docker = &containers
	}
	r, err := a.send(ctx, message)
	// Dorack was restarted, or its last answer was lost. It names the number to use.
	if err == nil && r.status == http.StatusConflict && r.Next != "" {
		a.number = r.Next
		r, err = a.send(ctx, message)
	}
	if ctx.Err() != nil {
		return 0, true
	}
	if r.Error != "disconnected" {
		a.refused = 0
	}
	switch {
	case err != nil:
		a.say("unreachable", "Dorack cannot be reached: "+err.Error())
	case r.status == http.StatusOK && r.Next != "":
		a.number = r.Next
		if message.Host != nil {
			a.hostAt = time.Now()
		}
		a.docker = string(raw)
		a.update.sent, a.dorack.sent = string(update), string(dorack)
		if r.Full {
			a.hostAt, a.disksAt = time.Time{}, time.Time{}
		}
		if a.say("ok", "reports arrive") {
			arrived()
		}
		if a.update.waiting() {
			a.update.start(ctx)
		} else if a.update.asked(r.Update) {
			return 0, true // say so at once
		}
		if a.dorack.waiting() {
			a.dorack.start(ctx)
		} else if a.dorack.asked(r.Dorack) {
			return 0, true
		}
	case r.Error == "disconnected":
		// Asked again before giving up: over http anyone on the way could say this.
		if a.refused++; a.refused == refusedTimes {
			a.say("disconnected", "this host was disconnected in Dorack; stopping")
			return 0, false
		}
		return refusedEvery, true
	case r.Error == "unauthorized":
		a.say("unauthorized", "Dorack does not know this agent; connect again with a new code")
		return refusedEvery, true
	default:
		a.say(fmt.Sprint(r.status), fmt.Sprintf("the address does not answer as Dorack (status %d)", r.status))
	}
	return reportEvery, true
}

func (a *agent) send(ctx context.Context, message report) (answer, error) {
	return a.client.post(ctx, "report", "dorack-agent-report\n"+a.id+"\n"+a.number, message,
		map[string]string{"X-Dorack-Agent": a.id, "X-Dorack-Number": a.number})
}

// leave tells Dorack that this was meant to happen, and whether only this
// service was stopped or the whole host.
func (a *agent) leave(stopped context.Context) {
	if a.state != "ok" {
		return
	}
	ctx, stop := context.WithTimeout(context.Background(), 3*time.Second)
	defer stop()
	message := report{Instance: a.instance, Version: version, Stopping: whatStops(stopped)}
	// The answer to the last report may not have been waited for.
	if r, err := a.send(ctx, message); err == nil && r.status == http.StatusConflict && r.Next != "" {
		a.number = r.Next
		a.send(ctx, message)
	}
}

// say writes to the journal when something changed, not every five seconds.
func (a *agent) say(state, text string) bool {
	if state == a.state {
		return false
	}
	log.Println(text)
	a.state = state
	return true
}
