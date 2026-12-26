package main

import (
	"slices"
	"strings"
	"testing"
)

// What a host has mounted, and what the service sees of it.
const hostMounts = `22 1 8:2 / / rw,relatime shared:1 - ext4 /dev/sda2 rw
23 22 0:21 / /proc rw - proc proc rw
24 22 0:5 / /dev rw - devtmpfs udev rw
25 22 0:25 / /run rw - tmpfs tmpfs rw
26 22 8:1 / /boot/efi rw - vfat /dev/sda1 rw
27 22 8:3 / /boot rw - ext4 /dev/sda3 rw
28 22 253:0 / /home rw - xfs /dev/mapper/vg-home rw
29 22 8:17 / /srv/photo\040album rw - ext4 /dev/sdb1 rw
30 22 8:17 /shared /export/photo rw - ext4 /dev/sdb1 rw
31 22 7:0 / /snap/core/1 ro - squashfs /dev/loop0 ro
32 22 0:40 / /mnt/nas rw - nfs4 192.0.2.10:/share rw
33 22 0:41 / /var/lib/docker/overlay2/x/merged rw - overlay overlay rw
34 22 8:33 / /var/lib/kubelet/pods/x/volume rw - ext4 /dev/sdc1 rw
35 22 8:49 / /media/archive ro - ext4 /dev/sdd1 ro
36 22 8:65 / /media/stick rw - vfat /dev/sde1 rw
37 22 8:81 / /mnt/x rw - ext4 /dev/sdf1 rw
38 37 8:97 / /mnt/x rw - ext4 /dev/sdg1 rw
39 22 0:50 /@log /var/log rw - btrfs /dev/sdh1 rw,subvol=/@log
40 22 0:50 /@srv /srv/data rw - btrfs /dev/sdh1 rw,subvol=/@srv
41 22 8:2 /srv/www /var/www rw - ext4 /dev/sda2 rw
`

// Everything is read-only for the service, and /home is empty.
var serviceMounts = strings.NewReplacer("rw,relatime shared:1", "ro,relatime master:1", "/ /boot rw", "/ /boot ro",
	"28 22 253:0 / /home rw - xfs /dev/mapper/vg-home rw", "90 22 0:25 /systemd/inaccessible/dir /home ro - tmpfs tmpfs rw").Replace(hostMounts)

const kindsHere = "nodev\tproc\nnodev\ttmpfs\n\text4\n\txfs\n\tvfat\n\tbtrfs\n\tsquashfs\n\tfuseblk\nnodev\tnfs4\nnodev\toverlay\n"

func pathsOf(list []disk) string {
	var all []string
	for _, one := range list {
		all = append(all, strings.TrimSuffix(one.Path+"="+one.State, "="))
	}
	return strings.Join(all, " ")
}

func TestDisksAmongTheMounts(t *testing.T) {
	stick := func(m mount) bool { return m.device == "8:65" }
	list := disksOf(mountsOf(hostMounts), mountsOf(serviceMounts), onDisk(kindsHere), stick)
	if got, want := pathsOf(list), "/ /boot /home=hidden /srv/photo album /mnt/x /var/log"; got != want {
		t.Errorf("%s, want %s", got, want)
	}
	if !list[0].System || slices.ContainsFunc(list[1:], func(d disk) bool { return d.System }) {
		t.Error("only / is the disk of the system")
	}
	// After "home on" it is there, though read-only.
	seen := strings.Replace(serviceMounts, "90 22 0:25 /systemd/inaccessible/dir /home ro - tmpfs tmpfs rw", "90 22 253:0 / /home ro - xfs /dev/mapper/vg-home rw", 1)
	if got := pathsOf(disksOf(mountsOf(hostMounts), mountsOf(seen), onDisk(kindsHere), stick)); !strings.Contains(got, "/home ") {
		t.Error(got)
	}
}

func TestSmallHosts(t *testing.T) {
	for table, want := range map[string]string{
		"":                                       "/",
		"1 0 0:99 / / rw - overlay overlay rw\n": "/",
		"1 0 8:1 / / rw - ext4 /dev/sda1 rw\n2 1 8:1 / /srv rw - ext4 /dev/sda1 rw":     "/",
		"1 0 8:1 / / rw - ext4 /dev/sda1 rw\nbroken line\n2 1 8:2 / /srv rw - ext4 -\n": "/",
	} {
		own := mountsOf(table)
		if got := pathsOf(disksOf(own, own, onDisk(kindsHere), func(mount) bool { return false })); got != want {
			t.Errorf("%q: %s, want %s", table, got, want)
		}
	}
}

func TestDatasetsKnowTheirPool(t *testing.T) {
	own := mountsOf("1 0 0:30 / / rw - zfs rpool/ROOT/os rw\n2 1 0:31 / /tank rw - zfs tank rw\n3 1 0:32 / /tank/photo rw - zfs tank/photo rw\n" +
		"4 1 0:33 / /rpool/data/subvol-101-disk-0 rw - zfs rpool/data/subvol-101-disk-0 rw\n5 3 0:34 / /tank/photo/.zfs/snapshot/a ro - zfs tank/photo@a ro\n")
	list := disksOf(own, own, onDisk(kindsHere), func(mount) bool { return false })
	if got, want := pathsOf(list), "/ /tank /tank/photo"; got != want {
		t.Fatalf("%s, want %s", got, want)
	}
	if list[0].pool != "rpool" || list[1].pool != "tank" || list[2].pool != "tank" {
		t.Error(list)
	}
}

func TestSizeOfADisk(t *testing.T) {
	if d := measure(disk{Path: "/"}); d.State != "" || d.Total == 0 || d.Used > d.Total || d.free != d.Total-d.Used {
		t.Error(d)
	}
	if d := measure(disk{Path: "/not/here"}); d.State != "silent" || d.Total != 0 {
		t.Error(d)
	}
}

func TestTheServiceSeesHomeOnlyWhenAllowed(t *testing.T) {
	for _, one := range []struct {
		service
		want string
	}{{service{}, "ProtectHome=yes\n"}, {service{home: true}, "ProtectHome=read-only\n"}, {service{home: true, nvidia: true}, "ProtectHome=read-only\n"}} {
		if got := one.sandbox(); strings.Count(got, "ProtectHome=") != 1 || !strings.Contains(got, one.want) || !strings.Contains(got, "ProtectSystem=strict\n") {
			t.Errorf("%v: %s", one.service, got)
		}
	}
}
