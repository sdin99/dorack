package main

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// Who may release this program: public keys, separated by commas. The private
// ones are not on GitHub, so whoever takes over the account there still cannot
// put a program on a connected host. The second is a spare, kept elsewhere.
// See scripts/release-agent.mjs. Without a key nothing is ever accepted.
var releaseKeys = "mQ1EwPRPHV/5/CUkC/TbVINdciqjBiDm2y9oVoxGHRE=,9ykxqnpa4iVpHnXTOwnfI+0Fkn1eBh2G2rVv3GcYYHo="

// Where releases are. A test build has a place and a key of its own.
var releases = "https://github.com/sdin99/dorack/releases/download"

const (
	releaseFile  = "dorack-agent-release.txt"
	releaseBytes = 512 // the longest line that is read before the signature is checked
	programBytes = 64 << 20
)

// A release says what it consists of in one line, which is signed as a whole.
// A file alone would not do: an old one, and its flaws, could be passed off as
// a new version.
//
//	dorack-agent 0.5.0 linux-amd64=<sha256> windows-amd64=<sha256> <signature>
type release struct {
	version string
	sums    map[string]string
}

var (
	releaseLine = regexp.MustCompile(`^(dorack-agent (\d{1,4}\.\d{1,4}\.\d{1,4})((?: [a-z]{1,10}-[a-z0-9]{1,10}=[0-9a-f]{64}){1,6})) ([A-Za-z0-9+/]{86}==)$`)
	plainNumber = regexp.MustCompile(`^\d{1,4}\.\d{1,4}\.\d{1,4}$`)
	platform    = runtime.GOOS + "-" + runtime.GOARCH
)

func readRelease(line string) (release, error) {
	m := releaseLine.FindStringSubmatch(line)
	if len(line) > releaseBytes || m == nil {
		return release{}, errors.New("this is not a release")
	}
	signature, _ := base64.StdEncoding.DecodeString(m[4])
	if !releasedBy(m[1], signature) {
		return release{}, errors.New("the release is not signed with a known key")
	}
	r := release{m[2], map[string]string{}}
	for _, one := range strings.Fields(m[3]) {
		name, sum, _ := strings.Cut(one, "=")
		r.sums[name] = sum
	}
	return r, nil
}

func releasedBy(message string, signature []byte) bool {
	for key := range strings.SplitSeq(releaseKeys, ",") {
		public, err := base64.StdEncoding.DecodeString(key)
		if err == nil && len(public) == ed25519.PublicKeySize && ed25519.Verify(public, sshSigned(message), signature) {
			return true
		}
	}
	return false
}

// sshSigned is what "ssh-keygen -Y sign" puts its name to. It keeps the key
// under a passphrase, and asks for that itself.
func sshSigned(message string) []byte {
	sum := sha512.Sum512([]byte(message))
	signed := []byte("SSHSIG")
	for _, part := range [][]byte{[]byte("dorack-agent-release"), nil, []byte("sha512"), sum[:]} {
		signed = append(binary.BigEndian.AppendUint32(signed, uint32(len(part))), part...)
	}
	return signed
}

// A release of Dorack itself is signed in the same way. It is one script, which
// has everything else in it: the file for Docker Compose, and there the image
// by its digest. See packaging/update.sh and scripts/release-app.mjs.
//
//	dorack 0.23.0 update.sh=<sha256> <signature>
const (
	appReleaseFile = "dorack-release.txt"
	appScript      = "update.sh"
	appScriptBytes = 1 << 20
)

var appReleaseLine = regexp.MustCompile(`^(dorack (\d{1,4}\.\d{1,4}\.\d{1,4}) update\.sh=([0-9a-f]{64})) ([A-Za-z0-9+/]{86}==)$`)

type appRelease struct{ version, sum string }

func readAppRelease(line string) (appRelease, error) {
	m := appReleaseLine.FindStringSubmatch(line)
	if m == nil {
		return appRelease{}, errors.New("this is not a release of Dorack")
	}
	signature, _ := base64.StdEncoding.DecodeString(m[4])
	if !releasedBy(m[1], signature) {
		return appRelease{}, errors.New("the release is not signed with a known key")
	}
	return appRelease{m[2], m[3]}, nil
}

func (r appRelease) matches(script []byte) bool {
	sum := sha256.Sum256(script)
	return r.sum == hex.EncodeToString(sum[:])
}

func (r release) matches(program []byte) bool {
	sum := sha256.Sum256(program)
	return r.sums[platform] == hex.EncodeToString(sum[:])
}

// newer also says no when one of them is not a number, as in a build of one's own.
func newer(a, b string) bool {
	if !plainNumber.MatchString(a) || !plainNumber.MatchString(b) {
		return false
	}
	x, y := strings.Split(a, "."), strings.Split(b, ".")
	for i := range x {
		m, _ := strconv.Atoi(x[i])
		n, _ := strconv.Atoi(y[i])
		if m != n {
			return m > n
		}
	}
	return false
}

// How a try to update ended. Dorack has words for these.
const (
	trying       = "trying"
	updated      = "updated"
	badDownload  = "download"
	badSignature = "signature"
	notNewer     = "older"
	failedBefore = "failed_before"
	doesNotRun   = "stopped" // so the version before runs again
	doesNotReach = "silent"  // likewise
	otherTrouble = "error"
	// Only for Dorack itself, see dorack.go.
	changedByHand = "changed"
	diskFull      = "disk"
	needsPostgres = "postgres"
	notPutBack    = "lost" // neither version runs
)

// fetch gets a release from the one place it can come from, and checks it.
func fetch(ctx context.Context, wanted string) (line string, program []byte, result string, err error) {
	ctx, stop := context.WithTimeout(ctx, 5*time.Minute)
	defer stop()
	from := releases + "/agent-v" + wanted + "/"
	raw, err := download(ctx, from+releaseFile, releaseBytes+1)
	if err != nil {
		return "", nil, badDownload, err
	}
	line = strings.TrimSuffix(string(raw), "\n")
	r, err := readRelease(line)
	if err == nil && r.version != wanted {
		err = fmt.Errorf("asked for %s, got %s", wanted, r.version)
	}
	if err == nil && r.sums[platform] == "" {
		err = errors.New("the release has no program for " + platform)
	}
	if err != nil {
		return "", nil, badSignature, err
	}
	name := "dorack-agent-" + platform
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	if program, err = download(ctx, from+name, programBytes); err != nil {
		return "", nil, badDownload, err
	}
	if !r.matches(program) {
		return "", nil, badSignature, errors.New("the program is not the one that was signed")
	}
	return line, program, "", nil
}

// fetchApp does the same for a release of Dorack.
func fetchApp(ctx context.Context, wanted string) (line string, script []byte, result string, err error) {
	ctx, stop := context.WithTimeout(ctx, 2*time.Minute)
	defer stop()
	from := releases + "/v" + wanted + "/"
	raw, err := download(ctx, from+appReleaseFile, releaseBytes)
	if err != nil {
		return "", nil, badDownload, err
	}
	line = strings.TrimSuffix(string(raw), "\n")
	r, err := readAppRelease(line)
	if err == nil && r.version != wanted {
		err = fmt.Errorf("asked for %s, got %s", wanted, r.version)
	}
	if err != nil {
		return "", nil, badSignature, err
	}
	if script, err = download(ctx, from+appScript, appScriptBytes); err != nil {
		return "", nil, badDownload, err
	}
	if !r.matches(script) {
		return "", nil, badSignature, errors.New("the script is not the one that was signed")
	}
	return line, script, "", nil
}

func download(ctx context.Context, address string, most int64) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("User-Agent", "dorack-agent")
	client := http.Client{CheckRedirect: func(next *http.Request, before []*http.Request) error {
		if len(before) > 5 || next.URL.Scheme != request.URL.Scheme {
			return errors.New("the download leads elsewhere")
		}
		return nil
	}}
	response, err := client.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s answered with status %d", address, response.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(bufio.NewReader(response.Body), most+1))
	if err == nil && int64(len(raw)) > most {
		err = errors.New("the download is too large")
	}
	return raw, err
}
