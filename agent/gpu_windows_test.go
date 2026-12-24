package main

import (
	"fmt"
	"os"
	"os/exec"
	"testing"

	"golang.org/x/sys/windows"
)

// Nobody would end nvidia-smi after a crash. It does not even notice that its
// output goes nowhere.
func TestNothingIsLeftBehind(t *testing.T) {
	agent := exec.Command(os.Args[0])
	agent.Env = append(os.Environ(), "STAND_IN_AGENT=1")
	out, err := agent.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := agent.Start(); err != nil {
		t.Fatal(err)
	}
	defer agent.Wait()
	defer agent.Process.Kill()
	var id uint32
	if _, err := fmt.Fscan(out, &id); err != nil {
		t.Fatal(err)
	}
	child, err := windows.OpenProcess(windows.SYNCHRONIZE, false, id)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(child)
	if state, _ := windows.WaitForSingleObject(child, 0); state != uint32(windows.WAIT_TIMEOUT) {
		t.Fatal("the child ended on its own")
	}
	agent.Process.Kill()
	if state, err := windows.WaitForSingleObject(child, 10_000); state != windows.WAIT_OBJECT_0 {
		t.Errorf("the child still runs: %d %v", state, err)
	}
}
