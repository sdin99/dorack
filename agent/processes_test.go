package main

import (
	"reflect"
	"testing"
	"time"
)

func TestTheBusiestProcesses(t *testing.T) {
	const MB = 1 << 20
	start := time.Now()
	list := []running{
		{id: "1/1", name: "postgres", service: "postgresql", cpu: 10 * time.Second, private: 10 * MB, shared: 100 * MB},
		{id: "2/1", name: "postgres", service: "postgresql", cpu: 0, private: 20 * MB, shared: 90 * MB},
		{id: "3/1", name: "openvpn", service: "openvpn-client@somebody", cpu: time.Second, private: MB},
		{id: "4/1", name: "idle", private: 5 * MB},
	}
	var r ranking
	if top := r.top(list, start, 4); top != nil {
		t.Error("a ranking without a time to compare with:", top)
	}
	list[0].cpu += 12 * time.Second
	list[2].cpu += 6 * time.Second
	list = append(list, running{id: "3/9", name: "worker", container: true, cpu: 24 * time.Second, private: 2 * MB}) // new meanwhile
	want := []process{
		{Name: "worker", Container: true, Count: 1, CPU: 10, Memory: 2 * MB},
		{Name: "postgres", Service: "postgresql", Count: 2, CPU: 5, Memory: 130 * MB}, // what they share is there once
		{Name: "openvpn", Service: "openvpn-client", Count: 1, CPU: 2.5, Memory: MB},
		{Name: "idle", Count: 1, Memory: 5 * MB},
	}
	if got := r.top(list, start.Add(time.Minute), 4); !reflect.DeepEqual(got, want) {
		t.Errorf("got  %+v\nwant %+v", got, want)
	}
}

func TestBusyProgramsDoNotHideTheLargest(t *testing.T) {
	var r ranking
	list := []running{{id: "0/0", name: "database", private: 1 << 34}}
	for i := range 20 {
		list = append(list, running{id: string(rune('a' + i)), name: "busy-" + string(rune('a'+i)), private: 1})
	}
	now := time.Now()
	r.top(list, now, 1)
	for i := range list[1:] {
		list[i+1].cpu = time.Second
	}
	top := r.top(list, now.Add(time.Minute), 1)
	if len(top) != processesMost || top[len(top)-1].Name != "database" {
		t.Errorf("%+v", top)
	}
}

func TestProcessesOfThisHost(t *testing.T) {
	var r ranking
	r.read(1)
	for end := time.Now().Add(30 * time.Millisecond); time.Now().Before(end); {
	}
	got := r.read(1)
	if got.State != "on" || len(got.Top) == 0 || len(got.Top) > processesMost || got.Top[0].Name == "" {
		t.Errorf("%+v", got)
	}
}

func TestSpeeds(t *testing.T) {
	number := func(n uint64) *uint64 { return &n }
	now := time.Now()
	var m meter
	if in, _, _, _ := m.since(counters{netIn: number(1000)}, now); in != nil {
		t.Error("a speed without a time to compare with")
	}
	in, out, read, _ := m.since(counters{netIn: number(6000), netOut: number(5), diskRead: nil}, now.Add(5*time.Second))
	if in == nil || *in != 1000 || out != nil || read != nil {
		t.Error("wrong speeds", in, out, read)
	}
	if in, _, _, _ = m.since(counters{netIn: number(10)}, now.Add(10*time.Second)); in != nil {
		t.Error("a card that was replaced has a speed")
	}
}
