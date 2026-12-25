// Serves Sonoria on this computer only, and tells it which song Windows says is playing.
"use strict";
const http = require("http"), fs = require("fs"), path = require("path");
const { spawn } = require("child_process");
const { directSong } = require("./story.js");
const PORT = 8123, URL_HERE = `http://127.0.0.1:${PORT}`;

// Asks Windows once a second for the same details its volume pop-up shows.
const WATCHER = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' } | Select-Object -First 1
function Wait-For($operation, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($operation)); [void]$t.Wait(5000); $t.Result }
$managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$propsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
$manager = Wait-For ($managerType::RequestAsync()) $managerType
while ($true) {
  $song = $null
  try {
    $session = $manager.GetSessions() | Where-Object { $_.SourceAppUserModelId -match 'spotify' } | Select-Object -First 1
    if (-not $session) { $session = $manager.GetCurrentSession() }
    if ($session) {
      $p = Wait-For ($session.TryGetMediaPropertiesAsync()) $propsType
      $time = $session.GetTimelineProperties()
      $playing = "$($session.GetPlaybackInfo().PlaybackStatus)" -eq 'Playing'
      $at = $time.Position.TotalSeconds
      if ($playing -and $time.LastUpdatedTime.Year -gt 2000) { $at += ([DateTimeOffset]::Now - $time.LastUpdatedTime).TotalSeconds }
      if ($p.Title) { $song = @{ title = $p.Title; artist = $p.Artist; playing = $playing; position = $at; duration = $time.EndTime.TotalSeconds } }
    }
  } catch { }
  [Console]::Out.WriteLine((ConvertTo-Json -Compress @{ song = $song }))
  Start-Sleep -Seconds 1
}`;

let latest = { song: null }, seen = 0;
// Runs PowerShell code given as text. Encoding keeps multi-line code intact on its way through standard input.
function runPowerShell(code) {
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "-"], { windowsHide: true });
  const packed = Buffer.from(code, "utf8").toString("base64");
  child.stdin.end(`& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${packed}'))))\n`);
  return child;
}
const watcher = runPowerShell(WATCHER);
watcher.on("error", err => console.error("Can't read the playing song:", err.message));
watcher.stderr.on("data", d => console.error("Song watcher:", String(d).trim()));
let text = "";
watcher.stdout.setEncoding("utf8").on("data", chunk => {
  text += chunk;
  const lines = text.split(/\r?\n/); text = lines.pop();
  for (const line of lines) try { latest = JSON.parse(line); seen = Date.now(); } catch { /* not a song line */ }
});
process.on("exit", () => { watcher.kill(); listener?.kill(); });

// The computer's sound, passed to the page as it plays. It only runs while a page is listening, and is never saved.
let listener = null, header = null;
const ears = new Set();
function hear(res) {
  ears.add(res);
  res.on("close", () => { ears.delete(res); if (!ears.size) { listener?.kill(); listener = null; } });
  res.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" });
  if (listener) { if (header) res.write(header); return; }
  const mine = listener = runPowerShell(fs.readFileSync(path.join(__dirname, "listener.ps1"), "utf8"));
  header = null;
  mine.stderr.on("data", d => console.error("Listener:", String(d).trim()));
  mine.stdout.on("data", chunk => {
    if (listener !== mine) return;
    header ??= chunk.subarray(0, 4);     // the sample rate always arrives first, on its own
    for (const ear of ears) if (ear.writableLength < 200000) ear.write(chunk);
  });
  mine.on("close", () => { if (listener === mine) { listener = null; for (const ear of ears) ear.end(); } });
}
process.on("SIGINT", () => process.exit());

// Finds a song's genre in Apple's public music catalogue. Only the title and artist are sent.
const plain = s => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "");
async function search(term, entity) {
  const query = new URLSearchParams({ term, entity, media: "music", limit: "10" });
  const reply = await fetch("https://itunes.apple.com/search?" + query, { signal: AbortSignal.timeout(5000) });
  if (!reply.ok) throw new Error("catalogue answered " + reply.status);
  return (await reply.json()).results;
}
// The genre and the album cover come from the same search, so they share it.
const facts = new Map();
function findFacts(title, artist) {
  const key = plain(title) + "|" + plain(artist);
  if (!facts.has(key)) { const job = lookUpFacts(title, artist); facts.set(key, job); job.catch(() => facts.delete(key)); }
  return facts.get(key);
}
async function lookUpFacts(title, artist) {
  const who = plain(artist);
  const sameArtist = r => { const name = plain(r.artistName || ""); return name && (name.includes(who) || who.includes(name)); };
  // Drop extras such as "(feat. X)" and " - Remastered 2011", which confuse the search.
  const short = title.replace(/\s*[([].*?[)\]]/g, "").replace(/\s+-\s+.*$/, "") || title;
  const match = (await search(short + " " + artist, "song")).find(sameArtist)
             || (await search(artist, "musicArtist")).find(sameArtist);
  const cover = match?.artworkUrl100 || "";
  return { genre: match?.primaryGenreName || null, cover: /^https:\/\/[\w.-]+\.mzstatic\.com\//.test(cover) ? cover : null };
}

// Finds a song's words and their timing on LRCLIB, a free public library. They become scenes, and only the latest few songs' words are remembered, until Sonoria closes.
const recent = new Map();
async function wordsFor(title, artist, length) {
  const key = plain(title) + "|" + plain(artist);
  if (!recent.has(key)) { const lines = await findWords(title, artist, length); if (!lines.length) return lines; recent.set(key, lines); if (recent.size > 5) recent.delete(recent.keys().next().value); }
  return recent.get(key);
}
async function findWords(title, artist, length) {
  const short = title.replace(/\s*[([].*?[)\]]/g, "").replace(/\s+-\s+.*$/, "") || title, who = plain(artist);
  const reply = await fetch("https://lrclib.net/api/search?" + new URLSearchParams({ track_name: short, artist_name: artist }),
    { signal: AbortSignal.timeout(15000), headers: { "User-Agent": "Sonoria" } });
  if (!reply.ok) throw new Error("library answered " + reply.status);
  const off = r => length ? Math.abs(r.duration - length) : 0;
  const found = (await reply.json()).filter(r => { const name = plain(r.artistName || ""); return name && (name.includes(who) || who.includes(name)) && (r.syncedLyrics || r.plainLyrics); })
    .sort((a, b) => (off(a) > 4) - (off(b) > 4) || !a.syncedLyrics - !b.syncedLyrics || off(a) - off(b))[0];
  if (!found) return [];
  if (found.syncedLyrics) return found.syncedLyrics.split("\n").map(l => l.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.+)/)).filter(Boolean).map(m => ({ at: m[1] * 60 + +m[2], text: m[3] }));
  // No timing: spread the lines evenly over the song.
  const lines = found.plainLyrics.split("\n").filter(l => l.trim()), end = length || found.duration || 180;
  return lines.map((text, i) => ({ at: end * (0.06 + 0.88 * i / lines.length), text }));
}

http.createServer((req, res) => {
  if (req.headers.host !== `127.0.0.1:${PORT}`) { res.writeHead(403).end(); return; }
  if (req.url === "/now") {
    const fresh = Date.now() - seen < 5000;
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ working: fresh, song: fresh ? latest.song : null }));
  } else if (req.url.startsWith("/words?")) {
    const q = new URL(req.url, URL_HERE).searchParams, title = q.get("title") || "", artist = q.get("artist") || "";
    const answer = (lines, failed = false) => { res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify({ lines, failed })); };
    if (!title || !plain(artist)) return answer([]);
    wordsFor(title, artist, +q.get("length") || 0).then(lines => answer(lines), err => { console.error("Story lookup failed:", err.message); answer([], true); });
  } else if (req.url.startsWith("/story?")) {
    // This one can cost money, so only Sonoria's own page may ask, not other websites open on this computer.
    if (req.headers["sec-fetch-site"] !== "same-origin") { res.writeHead(403).end(); return; }
    const q = new URL(req.url, URL_HERE).searchParams, title = (q.get("title") || "").slice(0, 200), artist = (q.get("artist") || "").slice(0, 200), length = +q.get("length") || 0;
    const answer = story => { res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(story)); };
    wordsFor(title, artist, length).then(lines => lines.length ? directSong(plain(title) + "|" + plain(artist), title, artist, length || lines.at(-1).at + 12, lines) : { problem: "nowords" })
      .then(answer, err => { console.error("Story failed:", err.message); answer({ problem: "failed" }); });
  } else if (req.url === "/audio") {
    hear(res);
  } else if (req.url.startsWith("/genre?")) {
    const q = new URL(req.url, URL_HERE).searchParams, title = q.get("title") || "", artist = q.get("artist") || "";
    const answer = genre => { res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify({ genre })); };
    if (!title || !plain(artist)) return answer(null);
    findFacts(title, artist).then(f => answer(f.genre), err => { console.error("Genre lookup failed:", err.message); answer(null); });
  } else if (req.url.startsWith("/cover?")) {
    // The page picks a song's colours from its album cover.
    const q = new URL(req.url, URL_HERE).searchParams, title = q.get("title") || "", artist = q.get("artist") || "", none = () => { if (!res.headersSent) res.writeHead(204, { "Cache-Control": "no-store" }); res.end(); };
    if (!title || !plain(artist)) return none();
    findFacts(title, artist).then(async f => { if (!f.cover) return none(); const reply = await fetch(f.cover, { signal: AbortSignal.timeout(5000) }), type = reply.headers.get("content-type") || ""; if (!reply.ok || !/^image\/(jpeg|png|webp)/.test(type)) return none(); const bytes = Buffer.from(await reply.arrayBuffer()); res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }); res.end(bytes); })
      .catch(err => { console.error("Cover lookup failed:", err.message); none(); });
  } else if (req.url === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    fs.createReadStream(path.join(__dirname, "index.html")).pipe(res);
  } else res.writeHead(404).end();
}).on("error", err => {
  console.error(err.code === "EADDRINUSE" ? `Sonoria is already running at ${URL_HERE}` : err.message);
  process.exit(1);
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Sonoria is at ${URL_HERE}. Press Ctrl+C to stop.`);
  if (!process.argv.includes("--quiet")) spawn("explorer.exe", [URL_HERE], { detached: true, stdio: "ignore" }).unref();
});
