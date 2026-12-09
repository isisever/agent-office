// Google Drive for desktop as a backup location (next to iCloud). Pure helpers plus async detection; no Electron imports.
//
// Detection:
//  - macOS: ~/Library/CloudStorage/GoogleDrive-<account>/ (one per signed-in account). Its "My Drive" child is localized
//    ("My Drive", "Il mio Drive", "Mein Laufwerk", "Mi unidad"...), so the account folder is scanned for a child that is
//    NOT a known sibling (Shared drives, Computers, .shortcut-targets-by-id, .Trash...) and is a directory. Legacy installs:
//    ~/Google Drive (and ~/Google Drive/My Drive when present).
//  - Windows: scan drive letters C..Z (skipping nothing but unreadable ones). A letter is a Drive mount when it has a "My Drive"
//    child (English or known localized names) or, for any other localized name, a directory that sits next to
//    ".shortcut-targets-by-id" (Drive for desktop creates that hidden folder at the mount root).
//  - Linux: not supported by Google (returns []).
// Every filesystem call is async and raced against a timeout, so a sleeping network or virtual drive never blocks the app.
//
// Upload status: Drive for desktop exposes no per-file upload flag (iCloud has NSURLUbiquitous keys), and no stable local signal,
// so the UI never claims "uploaded"; it says the files are being synced by Google Drive and to check Drive first.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const DOWNLOAD_URL = 'https://www.google.com/drive/download/';
const TIMEOUT_MS = 1500;
const MY_DRIVE_NAMES = ['My Drive', 'Il mio Drive', 'Mein Laufwerk', 'Mi unidad', 'Mon Drive', 'Meu Drive', 'Мой диск', 'Mijn Drive', 'Min enhet', 'Drive Saya', 'マイドライブ', '我的云端硬盘', '내 드라이브', 'Mój Dysk', 'Drive\'ım', 'Drive\'ım'];
const NOT_MY_DRIVE = /^(shared drives?|computers|\.shortcut-targets-by-id|\.tmp\.driveupload|\.tmp\.drivedownload|\.trash|\$recycle\.bin|system volume information|\.ds_store|\.|google drive|\.file-revisions-by-id|\.Encrypted)/i;
const BACKUPS_SUB = ['Agent Office', 'backups'];

/** Resolves with `fn()`'s value, or `fallback` when it fails or takes longer than `ms`. */
function withTimeout(fn, fallback, ms = TIMEOUT_MS) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    Promise.resolve().then(fn).then((v) => { clearTimeout(timer); resolve(v); }, () => { clearTimeout(timer); resolve(fallback); });
  });
}
const readdir = (fsp, d, ms) => withTimeout(() => fsp.readdir(d, { withFileTypes: true }), null, ms);
const isDirEnt = (e) => e.isDirectory() || (e.isSymbolicLink && e.isSymbolicLink());

let winCache = null;
/**
 * Letters of network/remote drives to skip, from `DeviceID|VolumeName` lines (Win32_LogicalDisk with DriveType 4). A drive whose volume
 * name contains "Google Drive" is kept: Drive for desktop's virtual drive may report DriveType 4.
 * @param {string} stdout @returns {Set<string>}
 */
function parseNetworkDrives(stdout) {
  const out = new Set();
  for (const line of String(stdout).split(/\r?\n/)) {
    const [dev, ...rest] = line.split('|');
    const letter = String(dev || '').trim().charAt(0).toUpperCase();
    if (!letter || /google\s*drive/i.test(rest.join('|'))) continue;
    out.add(letter);
  }
  return out;
}
/** Network/remote drives that the Windows scan skips. Falls back to "none" when PowerShell is unavailable or slow (4 s). @returns {Promise<Set<string>>} */
function windowsDriveTypes() {
  return new Promise((resolve) => {
    try {
      require('child_process').execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DriveType -eq 4 } | ForEach-Object { $_.DeviceID + '|' + $_.VolumeName }"], { timeout: 4000, windowsHide: true }, (err, stdout) => {
        resolve(err ? new Set() : parseNetworkDrives(stdout));
      });
    } catch { resolve(new Set()); }
  });
}
/** The account's "My Drive" folder inside a Drive mount root, or '' when none is found. */
async function findMyDrive(fsp, root, ms) {
  const entries = await readdir(fsp, root, ms);
  if (!entries) return '';
  const dirs = entries.filter(isDirEnt).map((e) => e.name);
  const known = dirs.find((n) => MY_DRIVE_NAMES.includes(n));
  if (known) return path.join(root, known);
  if (!entries.some((e) => e.name === '.shortcut-targets-by-id')) return '';   // heuristic only with Drive's marker folder
  const other = dirs.filter((n) => !NOT_MY_DRIVE.test(n));
  return other.length === 1 ? path.join(root, other[0]) : '';
}

/** `GoogleDrive-name@example.com` -> `name@example.com`. */
const accountOf = (dirName) => String(dirName).replace(/^GoogleDrive-/, '');
const backupsRootOf = (myDrive, pathMod = path) => pathMod.join(myDrive, ...BACKUPS_SUB);

/**
 * Detects Google Drive for desktop. Returns `[{ account, root, myDrive, backups }]` (empty when not installed).
 * @param {{ platform?: string, home?: string, fsp?: any, timeoutMs?: number, letters?: string[], refresh?: boolean, driveTypes?: () => Promise<Set<string>> }} [o]
 */
async function detectDrives({ platform = process.platform, home = os.homedir(), fsp = fs.promises, timeoutMs = TIMEOUT_MS, letters, refresh = false, driveTypes = windowsDriveTypes } = {}) {
  if (platform === 'win32' && !letters && !refresh && winCache) return winCache;
  const out = [];
  const add = (account, root, myDrive) => { if (myDrive && !out.some((d) => d.myDrive === myDrive)) out.push({ account, root, myDrive, backups: backupsRootOf(myDrive) }); };
  if (platform === 'darwin') {
    const cs = path.join(home, 'Library', 'CloudStorage');
    const ents = (await readdir(fsp, cs, timeoutMs)) || [];
    await Promise.all(ents.filter((e) => e.name.startsWith('GoogleDrive-')).map(async (e) => {
      const root = path.join(cs, e.name);
      add(accountOf(e.name), root, await findMyDrive(fsp, root, timeoutMs));
    }));
    out.sort((a, b) => a.account.localeCompare(b.account));
    const legacy = path.join(home, 'Google Drive');
    const md = await findMyDrive(fsp, legacy, timeoutMs);
    if (md) add('', legacy, md);
    else if (await withTimeout(async () => (await fsp.stat(legacy)).isDirectory(), false, timeoutMs)) add('', legacy, legacy);   // legacy "Backup and Sync"/stream folder
  } else if (platform === 'win32') {
    // Sequential on purpose: a readdir on a dead network drive can hold a libuv thread until the OS gives up, so 24 parallel scans could starve the pool.
    const net = letters ? new Set() : await driveTypes();
    const ls = (letters || 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('')).filter((l) => !net.has(l));
    for (const l of ls) { const root = `${l}:\\`; add(root.slice(0, 2), root, await findMyDrive(fsp, root, timeoutMs)); }
    if (!letters && out.length) winCache = out;   // only a non-empty result is cached (an empty scan retries); `refresh: true` always rescans
  }
  return out;
}

/** The detected drive that contains `folder` (or whose backups folder it is), else null. */
function driveOfFolder(folder, drives) {
  if (!folder) return null;
  const r = path.resolve(folder);
  return (drives || []).find((d) => { const rel = path.relative(d.myDrive, r); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); }) || null;
}

/**
 * Backup location model for the UI: `{ provider: 'icloud'|'gdrive'|'folder', drive }`. A configured folder inside a detected
 * Drive is 'gdrive'; any other configured folder is 'folder'; none is iCloud (unchanged behavior).
 */
function providerFor(folder, drives) {
  if (!folder) return { provider: 'icloud', drive: null };
  const drive = driveOfFolder(folder, drives);
  return drive ? { provider: 'gdrive', drive } : { provider: 'folder', drive: null };
}

/** Options for the UI: one entry per detected account, or the install hint when none. */
function driveOptions(drives) {
  return drives.length
    ? { installed: true, options: drives.map((d) => ({ account: d.account, myDrive: d.myDrive, folder: d.backups })) }
    : { installed: false, options: [], downloadUrl: DOWNLOAD_URL };
}

/** Validates a folder the renderer asks to use as a Drive backup folder: it must be one of the detected backups folders. */
function pickDriveFolder(folder, drives) {
  const d = (drives || []).find((x) => path.resolve(x.backups) === path.resolve(String(folder || '')));
  return d ? d.backups : '';
}

module.exports = { parseNetworkDrives, DOWNLOAD_URL, MY_DRIVE_NAMES, detectDrives, findMyDrive, driveOfFolder, providerFor, driveOptions, pickDriveFolder, backupsRootOf, withTimeout };
