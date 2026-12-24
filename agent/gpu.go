package main

import (
	"bufio"
	"cmp"
	"context"
	"log"
	"maps"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

type gpu struct {
	Name string `json:"name,omitempty"`
	// Part of the processor, whose memory it uses. So it has none of its own.
	Integrated  bool     `json:"integrated,omitempty"`
	Percent     *float64 `json:"percent,omitempty"` // 0 is a reading too
	MemoryUsed  uint64   `json:"memoryUsed,omitempty"`
	MemoryTotal uint64   `json:"memoryTotal,omitempty"`
	Celsius     float64  `json:"celsius,omitempty"`
	Watts       float64  `json:"watts,omitempty"`
}

func readGPUs() []gpu { return append(nvidia.latest(), kernelGPUs()...) }

// NVIDIA cards are read with nvidia-smi, which comes with the driver. It is
// started once and stays: without a user Linux unloads much of the driver, and
// loading it again takes seconds. If a card hangs, only its values go missing.
type nvidiaReader struct {
	mu   sync.Mutex
	last map[int]nvidiaReading
}

type nvidiaReading struct {
	gpu
	at time.Time
}

var nvidia nvidiaReader

const (
	nvidiaFields = "index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw"
	nvidiaFresh  = 3 * reportEvery
	nvidiaRetry  = time.Minute
)

// watch keeps nvidia-smi running where there is one.
func (r *nvidiaReader) watch(ctx context.Context) {
	told := ""
	for {
		if program := nvidiaSMI(); program != "" {
			reason := r.follow(exec.CommandContext(ctx, program, "--query-gpu="+nvidiaFields,
				"--format=csv,noheader,nounits", "--loop="+strconv.Itoa(int(reportEvery.Seconds()))))
			if ctx.Err() == nil && reason != told {
				log.Println("the NVIDIA GPU cannot be read:", reason)
				told = reason
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(nvidiaRetry):
		}
	}
}

// follow takes in what the program prints until it ends, and returns why it did.
func (r *nvidiaReader) follow(command *exec.Cmd) string {
	endTogether()
	out, err := command.StdoutPipe()
	if err == nil {
		err = command.Start()
	}
	if err != nil {
		return err.Error()
	}
	said := ""
	for lines := bufio.NewScanner(out); lines.Scan(); {
		if index, found, ok := nvidiaLine(lines.Text()); ok {
			r.mu.Lock()
			if r.last == nil {
				r.last = map[int]nvidiaReading{}
			}
			r.last[index] = nvidiaReading{found, time.Now()}
			r.mu.Unlock()
		} else if text := strings.TrimSpace(lines.Text()); text != "" {
			said = text // it explains itself here, not on stderr
		}
	}
	err = command.Wait()
	if said == "" && err != nil {
		said = err.Error()
	}
	return cmp.Or(said, "nvidia-smi ended")
}

func (r *nvidiaReader) latest() []gpu {
	r.mu.Lock()
	defer r.mu.Unlock()
	var all []gpu
	for _, index := range slices.Sorted(maps.Keys(r.last)) {
		if time.Since(r.last[index].at) < nvidiaFresh {
			all = append(all, r.last[index].gpu)
		}
	}
	return all
}

// nvidiaLine reads a line such as
//
//	0, NVIDIA GeForce RTX 4070 Laptop GPU, 6, 6403, 8188, 50.81, 20.26
//
// What a card does not know is [N/A], such as the memory of a DGX Spark, whose
// GPU and processor share theirs.
func nvidiaLine(line string) (index int, g gpu, ok bool) {
	f := strings.Split(line, ",")
	if len(f) != strings.Count(nvidiaFields, ",")+1 {
		return 0, g, false
	}
	index, err := strconv.Atoi(strings.TrimSpace(f[0]))
	if err != nil {
		return 0, g, false
	}
	g.Name = strings.TrimSpace(f[1])
	g.Percent = reading(f[2])
	const mib = 1 << 20
	if used, total := reading(f[3]), reading(f[4]); used != nil && total != nil {
		g.MemoryUsed, g.MemoryTotal = uint64(*used*mib), uint64(*total*mib)
	}
	if v := reading(f[5]); v != nil {
		g.Celsius = *v
	}
	if v := reading(f[6]); v != nil {
		g.Watts = *v
	}
	return index, g, true
}

// reading leaves out what is no number, and what JSON has no number for.
func reading(text string) *float64 {
	v, err := strconv.ParseFloat(strings.TrimSpace(text), 64)
	if err != nil || !(v >= 0 && v < 1<<50) {
		return nil
	}
	return &v
}
