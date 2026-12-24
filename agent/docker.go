package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Whoever may ask Docker for a list may also give it orders, and Docker does
// what root can do. So the service that talks to Dorack has no access to it.
// A second one, off unless somebody turns it on, asks three fixed questions and
// leaves the answers in a file. It has no network and reads no instructions.
const (
	dockerSocket = "/var/run/docker.sock"
	dockerFile   = "/run/dorack-agent-docker/containers.json"
	dockerEvery  = 15 * time.Second
	dockerStale  = time.Minute
	// A report may not exceed 64 KB, or none would arrive any more.
	containersMax   = 200
	containersBytes = 40 << 10
)

type dockerInfo struct {
	// none: no Docker here, off: not turned on, on, down: Docker does not
	// answer, stopped: the service that asks it is not running
	State      string      `json:"state"`
	Engine     string      `json:"engine,omitempty"`
	Total      int         `json:"total,omitempty"`
	Containers []container `json:"containers,omitempty"`
}

type container struct {
	Name     string `json:"name"`
	Project  string `json:"project,omitempty"`
	Image    string `json:"image,omitempty"`
	Label    string `json:"label,omitempty"` // the version its image claims
	State    string `json:"state"`
	Health   string `json:"health,omitempty"`
	ExitCode *int   `json:"exitCode,omitempty"`
}

type docker struct {
	http   *http.Client
	images map[string]string // names of images that lost their tag
}

func newDocker(socket string) *docker {
	return &docker{&http.Client{
		Timeout: 10 * time.Second,
		Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return new(net.Dialer).DialContext(ctx, "unix", socket)
		}},
	}, map[string]string{}}
}

// get is the only way this program speaks to Docker.
func (d *docker) get(ctx context.Context, path string, into any) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://docker"+path, nil)
	if err != nil {
		return err
	}
	response, err := d.http.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("Docker answered %s with status %d", path, response.StatusCode)
	}
	return json.NewDecoder(response.Body).Decode(into)
}

var (
	imageID   = regexp.MustCompile(`^(sha256:)?[0-9a-f]{12,64}$`)
	healthIn  = regexp.MustCompile(`\((?:health: )?(healthy|unhealthy|starting)\)`)
	exitIn    = regexp.MustCompile(`^(?:Exited|Restarting) \((\d+)\)`)
	labelName = "org.opencontainers.image."
)

func (d *docker) read(ctx context.Context) (dockerInfo, error) {
	// Settings, environment and commands are part of other answers, or left
	// out here: what has no field is never kept.
	var engine struct{ Version string }
	var list []struct {
		Names                         []string
		Image, ImageID, State, Status string
		Labels                        map[string]string
	}
	err := d.get(ctx, "/version", &engine)
	if err == nil {
		err = d.get(ctx, "/containers/json?all=1", &list)
	}
	if err != nil {
		return dockerInfo{State: "down"}, err
	}
	info := dockerInfo{State: "on", Engine: plainVersion(engine.Version), Total: len(list)}
	images := map[string]string{}
	for _, c := range list {
		if imageID.MatchString(c.Image) {
			images[c.ImageID] = d.nameOf(ctx, c.ImageID)
			c.Image = images[c.ImageID]
		}
		one := container{
			Name: clip(ownName(c.Names), 128), Project: clip(c.Labels["com.docker.compose.project"], 64),
			Image: clip(withoutDigest(c.Image), 200), State: clip(c.State, 16),
		}
		// Images built on Ubuntu's inherit the label with Ubuntu's version.
		if c.Labels[labelName+"ref.name"] != "ubuntu" {
			one.Label = clip(c.Labels[labelName+"version"], 64)
		}
		if m := healthIn.FindStringSubmatch(c.Status); m != nil {
			one.Health = m[1]
		}
		if m := exitIn.FindStringSubmatch(c.Status); m != nil {
			code, _ := strconv.Atoi(m[1])
			one.ExitCode = &code
		}
		info.Containers = append(info.Containers, one)
	}
	d.images = images
	slices.SortFunc(info.Containers, func(a, b container) int { return cmp.Compare(a.Name, b.Name) })
	info.Containers = info.Containers[:fitting(info.Containers)]
	return info, nil
}

// An image that a newer one took the tag from only shows its ID.
func (d *docker) nameOf(ctx context.Context, id string) string {
	if name, known := d.images[id]; known {
		return name
	}
	var image struct{ RepoTags, RepoDigests []string }
	if d.get(ctx, "/images/"+url.PathEscape(id)+"/json", &image) != nil {
		return ""
	}
	for _, name := range append(image.RepoTags, image.RepoDigests...) {
		return name
	}
	return ""
}

// Links add names such as /other/alias.
func ownName(names []string) string {
	for _, name := range names {
		if name = strings.TrimPrefix(name, "/"); !strings.Contains(name, "/") {
			return name
		}
	}
	return ""
}

func withoutDigest(image string) string {
	name, _, _ := strings.Cut(image, "@")
	return name
}

func clip(text string, most int) string {
	if letters := []rune(text); len(letters) > most {
		return string(letters[:most])
	}
	return text
}

func fitting(all []container) int {
	size := 0
	for i, c := range all {
		raw, _ := json.Marshal(c)
		if size += len(raw) + 1; i == containersMax || size > containersBytes {
			return i
		}
	}
	return len(all)
}

// listContainers is all the second service does.
func listContainers(ctx context.Context) error {
	d, last := newDocker(dockerSocket), ""
	for {
		info, err := d.read(ctx)
		if ctx.Err() != nil {
			return nil
		}
		raw, _ := json.Marshal(info)
		if err := replace(dockerFile, raw, 0o640); err != nil {
			return err
		}
		if info.State != last {
			last = info.State
			if err != nil {
				log.Println("Docker does not answer:", err)
			} else {
				log.Printf("Docker %s, %d containers", info.Engine, info.Total)
			}
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(dockerEvery):
		}
	}
}

// readDocker takes what the second service left. The error only matters to
// somebody who runs "show" without the right to read it.
func readDocker() (dockerInfo, error) {
	return dockerFrom(dockerFile, lister.file(), dockerSocket)
}

func dockerFrom(file, unit, socket string) (dockerInfo, error) {
	if _, err := os.Stat(unit); err != nil {
		if _, err := os.Stat(socket); err != nil {
			return dockerInfo{State: "none"}, nil
		}
		return dockerInfo{State: "off"}, nil
	}
	info := dockerInfo{}
	about, err := os.Stat(file)
	if err == nil && time.Since(about.ModTime()) < dockerStale {
		var raw []byte
		if raw, err = os.ReadFile(file); err == nil && json.Unmarshal(raw, &info) == nil && info.State != "" {
			return info, nil
		}
	}
	if !errors.Is(err, fs.ErrPermission) {
		err = nil
	}
	return dockerInfo{State: "stopped"}, err
}
