# 3D Solar System Simulation

An interactive 3D solar system built with [Three.js](https://threejs.org/) and OrbitControls, rendered directly in the browser via WebGL.

## Features

- Real orbital mechanics — sidereal periods and axial tilts for all 8 planets
- Custom shaders for Earth (day/night cycle, city lights, atmosphere, clouds) and the Sun (plasma convection, sunspots, corona)
- Photographic planet, moon, ring and Milky Way textures, with relief shading on rocky bodies
- Cinematic lighting: the Sun as the only light source, ring shadows on Saturn and Uranus and the planet's shadow across its rings, thin atmospheric halos, plus a lens pass (anamorphic flare that is hidden when a planet blocks the Sun, film grade, vignette, grain) that can be turned off with the "Cinematic Lens" switch
- True Scale mode — toggle between designed proportions and real relative sizes/distances
- Moons (Moon, Phobos, Deimos) with labels
- Adjustable simulation speed with presets, play/pause, and deep-link support via URL params
- Persistent settings via localStorage

## Running locally

Serve the directory with any static file server, e.g.:

```bash
npx serve .
```

Then open the served URL in a browser. No build step required — Three.js is loaded via CDN import map.

## Stack

- HTML / CSS / vanilla JavaScript (ES modules)
- Three.js r160

## Credits

Planet, moon, Saturn ring and Milky Way textures in `textures/` are by
[Solar System Scope](https://www.solarsystemscope.com/textures/), based on
NASA imagery, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
Earth's maps come from the three.js example textures (NASA Blue Marble).
