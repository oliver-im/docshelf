import { execFile } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { promisify } from 'node:util';

const run = promisify(execFile);
const volumes = new Map();

// Keep device numbers in live snapshots and preview guards. A remount during
// an edit must invalidate the open document even if the volume UUID matches.
export function directoryIdentity(info, uuid = '') {
  return [uuid ? 'volume:' + uuid : info.dev, info.ino, info.birthtimeNs].join(':');
}

// macOS can reassign st_dev on reboot. Cache the volume only while the same
// block device node exists, so polling and synchronous editor checks run no tools.
function deviceStamp(node, dev) {
  const info = lstatSync(node, { bigint: true, throwIfNoEntry: false });
  if (info?.isBlockDevice() && info.rdev === dev) return [info.ino, info.ctimeNs].join(':');
}

function cachedVolume(dev) {
  const entry = volumes.get(dev);
  if (entry && deviceStamp(entry.node, dev) === entry.stamp) return entry.uuid;
  volumes.delete(dev);
}

export async function attachmentIdentity(folder, info) {
  if (process.platform !== 'darwin') return directoryIdentity(info);
  const cached = cachedVolume(info.dev);
  if (cached) return directoryIdentity(info, cached);
  const options = { timeout: 3000, encoding: 'utf8' };
  try {
    const name = (await run('/usr/bin/stat', ['-f', '%Sd', folder], options)).stdout.trim();
    if (!/^disk\d+(?:s\d+)*$/.test(name)) return directoryIdentity(info);
    const node = '/dev/' + name;
    const stamp = deviceStamp(node, info.dev);
    if (!stamp) return directoryIdentity(info);
    const { stdout } = await run('/usr/sbin/diskutil', ['info', '-plist', node], options);
    const uuid = /<key>VolumeUUID<\/key>\s*<string>([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})<\/string>/i.exec(stdout)?.[1].toUpperCase();
    if (uuid && deviceStamp(node, info.dev) === stamp) {
      volumes.set(info.dev, { node, stamp, uuid });
      return directoryIdentity(info, uuid);
    }
  } catch {
    // A new approval can still use the original, device-bound format.
  }
  return directoryIdentity(info);
}

// Never accept a missing volume UUID or guess which volume a legacy ID meant.
export function matchesAttachment(info, identity) {
  if (!identity.startsWith('volume:')) return directoryIdentity(info) === identity;
  const uuid = cachedVolume(info.dev);
  return !!uuid && directoryIdentity(info, uuid) === identity;
}
