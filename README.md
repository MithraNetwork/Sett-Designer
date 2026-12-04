# Sett Designer

De Sett-studio: 3D-scènes, renders en presentatieslides in de stijl van [sett.nl](https://www.sett.nl).

## Starten

Je hebt [Node.js](https://nodejs.org) 18 of nieuwer nodig, en internet (React en three.js komen van een CDN; de componenten bundelt de server met esbuild via `npx`).

```bash
node studio/server.mjs
```

Open daarna http://localhost:8936/studio/.

## Wat zit erin

De startpagina (http://localhost:8936/studio/) leidt naar de vier onderdelen:

| Onderdeel | Wat je ermee doet |
|---|---|
| [**Slides**](studio/slide.html) | Kies een scène (de slide-scènes, de pagina-hero's of een van de dioramas), kadreer hem (formaat, licht, zoom, draai, hoogte, slepen om te verschuiven), zet zwevende labels met icoon en kleur, en download een PNG op twee keer het formaat. Alles wordt per scène in je browser onthouden. |
| [**Interactieve Sett-box**](studio/box.html) | De Sett 96 om rond te draaien en open te klappen, met uitleg bij de onderdelen. |
| [**Jouw huis**](studio/generate.html) | Typ een adres: de studio haalt het huis en de buren op uit de [3DBAG](https://3dbag.nl) (met de echte dakvormen), de straat, stoepen, tuinen, het water en de bomen uit de BGT, en bouwt er een scène van in de stijl van de pagina-hero's, met ramen, een deur, zonnepanelen op het beste dakvlak en een Sett met laadpaal en auto ervoor. Kies het aantal panelen met een schuif of leg ze zelf: klik op een vak op het dak om een paneel te leggen of weg te halen, sleep een paneel naar een ander vak. Pas de ramen en de deur aan: klik op een raam of een leeg vak in de gevel (raam → deur → dicht). Zet de Sett op een raster van 1 m neer: onder de muis licht het blok vakjes op waar hij precies in valt (groen waar hij past, rood waar niet); draai hem per kwartslag. Bekijk alles vrij met de muis. Download als PNG of als GLB voor de hero-component. Alles draait in de browser, op open data via PDOK. |
| [**Assetbibliotheek**](studio/assets.html) | Alle kant-en-klare beelden uit `framer/assets/`: scène-renders, kaartbeelden, foto's, video's en documenten, om te bekijken en te downloaden. Een nieuwe render staat er meteen in. |

## Mappen

- `studio/`: de studio zelf: de server, de scènes (`core.js`, `heroes.js`, `scroll.js`, `home.js` voor Jouw huis) en de pagina's.
- `framer/`: de Framer-componenten van de site (`.tsx`), de 3D-scènes (`.glb`) en de beelden in `framer/assets/`. De studio gebruikt dezelfde componenten als de site, zodat wat je hier ziet gelijk is aan sett.nl.
- `sett-v9.obj`, `sett-v9.mtl`, `tesla-y2.stl`: het Sett-model en de auto waar de scènes van gemaakt worden.

Opslaan vanuit de studio (zoals **Scène opnieuw maken** bij de slides) schrijft naar `framer/`.
