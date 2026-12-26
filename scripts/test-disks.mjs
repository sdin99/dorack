// Pure rules only: run after the api build. Which disks count, which one speaks
// for all of them, and when one is worth a look.
import assert from "node:assert/strict";
import { DiskTimes, disksOf, freshDisks, fullestOf, leftOf, MOST_DISKS, worthALook } from "../api/dist/usage/disks.js";
import { diskOf, observedFrom, readReport } from "../api/dist/agents/report.js";
import { buildObserved } from "../api/dist/health/adapters/system.js";
import { causesOf } from "../api/dist/usage/causes.js";

const GIB = 2 ** 30, TIB = 1024, MIN = 60_000, T = Date.parse("2026-12-27T03:00:00Z");
const disk = (path, used, total = 500, more = {}) => ({ path, used, total, ...more });

// The fullest one speaks for all. A small partition only when it is nearly full.
{
  const system = disk("/", 38, 80, { system: true });
  assert.equal(fullestOf([system, disk("/srv/photo", 94)]).path, "/srv/photo");
  assert.equal(fullestOf([system, disk("/boot", 60, 1)]).path, "/", "a small partition is soon half full");
  assert.equal(fullestOf([system, disk("/boot", 91, 1)]).path, "/boot");
  assert.equal(fullestOf([system, disk("/data", 38)]).path, "/", "equally full: the one of the system");
  assert.equal(fullestOf([{ ...system, total: 1 }]).path, "/", "the system counts however small it is");
  assert.equal(fullestOf([{ path: "/home", state: "hidden" }]), undefined);
  assert.equal(fullestOf(undefined), undefined);
}
// Worth a look: always from 95, before that only with little left or an end in sight.
{
  assert.equal(Math.round(leftOf(disk("/", 91, 14 * TIB))), 1290);
  for (const [used, total, fullAt, want] of [[89.9, 10, T, false], [91, 14 * TIB, null, false], [91, 14 * TIB, T, true], [91, 500, null, true], [95, 14 * TIB, null, true], [90, 1, null, true]])
    assert.equal(worthALook(disk("/x", used, total), fullAt), want, `${used}% of ${total}`);
  assert.equal(worthALook({ path: "/x", state: "silent" }, null), false);
}
// What node_exporter lists, down to the disks.
{
  const file = (path, device, kind, size, available, more) => ({ path, device, kind, size: size && size * GIB, available: available * GIB, ...more });
  const list = disksOf([
    file("/", "/dev/sda2", "ext4", 100, 60), file("/boot", "/dev/sda3", "ext4", 1, 0.5), file("/boot/efi", "/dev/sda1", "vfat", 1, 1),
    file("/run", "tmpfs", "tmpfs", 2, 2), file("/mnt/nas", "192.0.2.10:/share", "nfs4", 900, 10), file("/export/photo", "/dev/sdb1", "ext4", 1000, 60), file("/srv/photos", "/dev/sdb1", "ext4", 1000, 60),
    file("/var/lib/docker/volumes/x", "/dev/sdc1", "ext4", 9, 1), file("/var/lib/kubelet/pods/x", "/dev/sdd1", "ext4", 9, 1), file("/snap/core/1", "/dev/loop0", "squashfs", 1, 0),
    file("/media/old", "/dev/sde1", "ext4", 9, 1, { readOnly: true }), file("/var/www", "/dev/sda2", "ext4", 100, 60), file("/data", "/dev/sdf1", "xfs", 0, 0, { error: "permission denied" }), file("/broken", "/dev/sdg1", "xfs", 0, 0, { error: "input/output error" }),
  ]);
  assert.deepEqual(list.map(one => [one.path, one.state ?? Math.round(one.used)]), [["/", 40], ["/boot", 50], ["/broken", "silent"], ["/data", "denied"], ["/srv/photos", 94]]);
  assert.equal(list[0].system, true);
  // ZFS: every file system of a pool says that all of what is left is its own. One with a quota has less.
  const zfs = disksOf([file("/", "rpool/ROOT/os", "zfs", 100, 90), file("/rpool", "rpool", "zfs", 91, 90), file("/tank", "tank", "zfs", 500, 500), file("/tank/photo", "tank/photo", "zfs", 800, 500), file("/tank/mail", "tank/mail", "zfs", 25, 20),
    file("/rpool/data/subvol-101-disk-0", "rpool/data/subvol-101-disk-0", "zfs", 8, 1)]);
  assert.deepEqual(zfs.map(one => [one.path, Math.round(one.total), Math.round(one.used)]), [["/", 101, 11], ["/tank", 800, 38], ["/tank/mail", 25, 20]]);
  assert.equal(disksOf(Array.from({ length: 50 }, (_, i) => file("/d" + i, "/dev/x" + i, "ext4", i + 1, 0))).length, MOST_DISKS);
}
// The node's detail names it, unless it is the one of the system.
{
  assert.deepEqual(diskOf([disk("/", 40, 100, { system: true }), disk("/srv", 90, 200), { path: "/home", state: "hidden" }]), { used: 180, total: 200, unit: "GB", name: "/srv", more: 2 });
  assert.deepEqual(diskOf([disk("/", 40, 100, { system: true })]), { used: 40, total: 100, unit: "GB" });
  assert.deepEqual(buildObserved({ files: new Map(), cpuIdleSec: 0, cpuTotalSec: 0 }, [disk("/", 40, 100, { system: true })]).metrics, { disk: { used: 40, total: 100, unit: "GB" } });
}
// What an agent may say. The names come from that host, so they are cut and cleaned.
{
  const base = { instance: "abcdefgh", version: "0.5.0", metrics: { diskUsed: 50 * GIB, diskTotal: 100 * GIB } };
  assert.equal(readReport(base).disks, undefined, "an older agent");
  const { disks } = readReport({ ...base, disks: [{ path: "/", system: true, used: 40 * GIB, total: 100 * GIB }, { path: "/srv/\u202eevil" + "x".repeat(300), label: "a\nb", used: 9 * GIB, total: 10 * GIB, extra: 1 },
    { path: "/home", state: "hidden", total: 5 }, { path: "/x", state: "nonsense" }, { path: "/", used: 1, total: 2 }, { path: 5 }, null, { path: "/more", used: 30, total: 10 }] });
  assert.deepEqual(disks.map(one => [one.path.length, one.state ?? Math.round(one.used)]), [[1, 40], [5, "hidden"], [5, 100], [128, 90], [2, "silent"]]);
  assert.equal(disks[3].label, "ab");
  assert.ok(!/\u202e/.test(disks[3].path) && !("extra" in disks[3]));
  assert.equal(readReport({ ...base, disks: Array.from({ length: 99 }, (_, i) => ({ path: "/" + i, used: 1, total: 2 })) }).disks.length, MOST_DISKS);
  assert.equal(readReport({ ...base, disks: "all" }).disks, undefined);
  // The disk of the system is in every reading, the list comes once a minute.
  assert.deepEqual(freshDisks(disks, { disk: 51, diskTotal: 100 }).slice(0, 2).map(one => one.used), [51, undefined]);
  assert.deepEqual(observedFrom({ metrics: base.metrics }).metrics.disk, { used: 50, total: 100, unit: "GB" });
  assert.equal(observedFrom({ metrics: base.metrics, disks }).metrics.disk.more, 4);
}
// One row in ten minutes, with what was said last.
{
  const times = new DiskTimes();
  for (const [m, used] of [[1, 10], [9, 30]]) times.add("a", [disk("/srv", used), { path: "/home", state: "hidden" }], T + m * MIN);
  assert.deepEqual(times.take(T + 9.9 * MIN), [], "ten minutes that are not over");
  assert.deepEqual(times.take(T + 10 * MIN), [{ node_uid: "a", path: "/srv", label: null, system: false, at: "2026-12-27T03:00:00.000Z", seen: "2026-12-27T03:09:00.000Z", used: 30, total: 500 }]);
  times.add("a", [disk("/srv", 40)], T + 11 * MIN);
  times.add("a", [disk("/srv", 50)], T + 21 * MIN);
  const rows = times.take();
  assert.deepEqual(rows.map(row => row.used), [40, 50]);
  times.giveBack(rows);
  assert.equal(times.take(0).length, 2, "kept for the next try");
}
// A cause names the disk.
{
  const [cause] = causesOf({ kind: "lost", last: { disk: 100 }, usual: { disk: 80 }, disk: "/var/lib/data" });
  assert.deepEqual([cause.key, cause.why[0]], ["disk", { key: "disk", value: 100, usual: 80, name: "/var/lib/data" }]);
  assert.equal("name" in causesOf({ kind: "lost", last: { disk: 100 }, usual: { disk: 80 } })[0].why[0], false);
}
console.log("ok");
