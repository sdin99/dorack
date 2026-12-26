package main

import "time"

// counters only ever grow. What cannot be read is nil.
type counters struct{ netIn, netOut, diskRead, diskWrite *uint64 }

var flow meter

type meter struct {
	at   time.Time
	last counters
}

func (m *meter) since(now counters, at time.Time) (netIn, netOut, diskRead, diskWrite *float64) {
	before, seconds := m.last, at.Sub(m.at).Seconds()
	first := m.at.IsZero()
	m.at, m.last = at, now
	rate := func(a, b *uint64) *float64 {
		// A card or disk that is gone takes its count along.
		if first || seconds <= 0 || a == nil || b == nil || *b < *a {
			return nil
		}
		perSecond := float64(int64(float64(*b-*a) / seconds))
		return &perSecond
	}
	return rate(before.netIn, now.netIn), rate(before.netOut, now.netOut),
		rate(before.diskRead, now.diskRead), rate(before.diskWrite, now.diskWrite)
}

func total(in, out uint64, any bool) (*uint64, *uint64) {
	if !any {
		return nil, nil
	}
	return &in, &out
}
