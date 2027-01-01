package main

import (
	"context"
	"errors"
)

// With Docker Desktop, Dorack runs in a virtual machine that this service has
// no business in. There it is updated with the commands of the guide.
const updatesDorack = false

var dorackAttempts string

func dorackID() string { return "" }

func passDorack(context.Context, string) (string, error) {
	return otherTrouble, errors.New("not on Windows")
}

func settleDorack(config) error { return nil }
