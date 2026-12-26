package main

import (
	"cmp"
	"slices"
	"strings"
	"time"
)

const (
	processesEvery = time.Minute
	processesMost  = 8
)

// Which programs use this host the most. Their names only: what they were
// started with can hold a password, so that is not even read.
type processes struct {
	State string    `json:"state"` // on, hidden: this host shows an account only its own
	Top   []process `json:"top,omitempty"`
}

type process struct {
	Name      string  `json:"name"`
	Service   string  `json:"service,omitempty"`
	Container bool    `json:"container,omitempty"`
	Count     int     `json:"count"`
	CPU       float64 `json:"cpu"` // percent of all processors
	Memory    uint64  `json:"memory"`
}

// running is one process, as the system lists it.
type running struct {
	id              string // with its start, as numbers are used again
	name, service   string
	container       bool
	cpu             time.Duration
	private, shared uint64
}

type ranking struct {
	at  time.Time
	cpu map[string]time.Duration
}

// top needs an earlier look to tell how busy a program was meanwhile.
func (r *ranking) top(list []running, now time.Time, cpus int) []process {
	before, elapsed := r.cpu, now.Sub(r.at)
	r.at, r.cpu = now, make(map[string]time.Duration, len(list))
	type group struct {
		process
		cpu             time.Duration
		private, shared uint64
	}
	groups := map[process]*group{}
	for _, p := range list {
		r.cpu[p.id] = p.cpu
		key := process{Name: clip(p.name, 64), Service: clip(ownService(p.service), 64), Container: p.container}
		g := groups[key]
		if g == nil {
			g = &group{process: key}
			groups[key] = g
		}
		g.Count++
		g.cpu += max(0, p.cpu-before[p.id])
		g.private += p.private
		// Memory that several share is there once, however many use it.
		g.shared = max(g.shared, p.shared)
	}
	if before == nil || elapsed <= 0 || cpus < 1 {
		return nil
	}
	var all []process
	for _, g := range groups {
		g.CPU = min(100, float64(g.cpu)/float64(elapsed)/float64(cpus)*100)
		g.CPU = float64(int(g.CPU*10+0.5)) / 10
		g.Memory = g.private + g.shared
		all = append(all, g.process)
	}
	byMemory := func(a, b process) int { return cmp.Or(cmp.Compare(b.Memory, a.Memory), cmp.Compare(a.Name, b.Name)) }
	byCPU := func(a, b process) int { return cmp.Or(cmp.Compare(b.CPU, a.CPU), byMemory(a, b)) }
	slices.SortFunc(all, byMemory)
	memory := slices.Clone(all)
	slices.SortFunc(all, byCPU)
	// In turns from both lists, or a host with many busy programs would never
	// show the one that holds its memory.
	var top []process
	add := func(p process) {
		if len(top) < processesMost && (p.CPU > 0 || p.Memory > 0) && !slices.Contains(top, p) {
			top = append(top, p)
		}
	}
	for i := range all {
		if all[i].CPU > 0 {
			add(all[i])
		}
		add(memory[i])
	}
	slices.SortStableFunc(top, byCPU)
	return top
}

// openvpn-client@somebody and MSSQL$SOMETHING are named after whom they are for.
func ownService(name string) string {
	if at := strings.IndexAny(name, "@$"); at >= 0 {
		return name[:at]
	}
	return name
}

func clip(text string, most int) string {
	if letters := []rune(text); len(letters) > most {
		return string(letters[:most])
	}
	return text
}

func (r *ranking) read(cpus int) processes {
	list, hidden := listProcesses()
	if hidden {
		return processes{State: "hidden"}
	}
	return processes{State: "on", Top: r.top(list, time.Now(), cpus)}
}
