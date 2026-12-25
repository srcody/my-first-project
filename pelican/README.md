# Pelican Plunge

A one-thumb arcade game for phones. No build step and no dependencies.

- **Hold** anywhere to dive, **let go** to fly. On a computer, use the mouse, space or the down arrow.
- Each extra fish in one dive is worth more: 1 fish is 1 point, 5 fish are 15, 10 fish are 55. A striped fish counts as three. Points only land when you surface.
- You have 3.5 seconds of air. Run out and the pelican heads up, whatever is above it.
- Dodge sailboats, buoys and their chains, storm clouds, sharks and jellyfish. A life ring saves you from one hit.

## Run it

    cd pelican && python3 -m http.server 8000

Then open http://localhost:8000. It uses JavaScript modules, so opening `index.html` as a file won't work.

On a phone, open the hosted page and choose **Add to Home Screen** to play full screen, offline too.

## Files

- `sim.js`: the rules (movement, air, scoring, hazards, difficulty)
- `art.js`: all the drawing
- `game.js`: input, sound, screens and the main loop
- `sw.js`, `manifest.webmanifest`: home screen and offline support
- `tests/`: run with `npm test`. A bot plays 12 seeded games for 150 seconds each to check that layouts can be survived.
