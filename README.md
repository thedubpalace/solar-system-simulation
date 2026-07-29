# 3D Solar System Simulation

An interactive 3D solar system built with [Three.js](https://threejs.org/) and OrbitControls, rendered directly in the browser via WebGL.

## Features

- Real orbital mechanics — sidereal periods and axial tilts for all 8 planets
- Custom shaders for Earth (day/night cycle, city lights, atmosphere, clouds) and the Sun (plasma convection, sunspots, corona)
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
