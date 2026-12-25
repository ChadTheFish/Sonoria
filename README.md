# Sonoria

City of songs.

![Demi and Coda in the square while a song plays](docs/sonoria.jpg)

Sonoria is an island city that grows from the music you play in Spotify. It listens by itself while the page is open.

- Each song adds buildings to its genre's part of the city: pop, hip-hop, electronic, rock, soul or folk.
- The part that matches the song booms to the beat. Buildings hop, rings roll down the streets and people come out to dance.
- Two characters, Demi and Coda, act out a story picked to match the song.
- You can walk around as either of them, go inside rooms, look for lost memories, and spend coins in the shops.

## What you need

- Windows 10 or 11
- [Node.js](https://nodejs.org) (made with version 24)
- Spotify, or another music app that shows up in the Windows volume pop-up

## Run it

```
npm install
npm start
```

Your browser opens at http://127.0.0.1:8123. Play a song and the city starts building.

## Stories written by Claude (optional)

Without any setup, Sonoria picks the closest of its ready-made stories. It can also ask Claude to write one for each song. That uses the Claude API, which costs money for each new song.

```
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

## Privacy

Sonoria runs only on your own computer, and your city is saved in your browser. It hears the computer's sound to follow the beat, and never saves it.

It sends the title and artist of the song to Apple's music search (for the genre and album cover) and to LRCLIB (for the words). If Claude stories are set up, the title, artist, length and words also go to Claude.

## Files

| File | What it does |
| --- | --- |
| `index.html` | The whole city: drawing, characters, stories, shops and map |
| `server.js` | Serves the page and finds out which song is playing |
| `listener.ps1` | Passes the computer's sound to the page |
| `story.js` | Asks Claude for a story |

Sonoria is not connected with Spotify.
