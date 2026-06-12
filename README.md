# Map Your Photos

A browser-based photo route animator. Drop in photos with GPS and capture-time metadata, and the app sorts them chronologically, draws the route, and animates through the trip.

## Run

Open `index.html` directly in a browser, or serve the folder locally:

```sh
python3 -m http.server 8000
```

Then visit `http://localhost:8000`.

## Deploy to Cloudflare Pages

Install dependencies and deploy:

```sh
npm install
CLOUDFLARE_API_TOKEN=your_token npm run deploy
```

The deploy script copies the static app into `public/` and uploads it to the Cloudflare Pages project `map-your-photos`.

## Notes

- Photos are processed locally in the browser.
- The app expects embedded EXIF GPS coordinates and a capture date.
- Map tiles load from OpenStreetMap, and metadata parsing uses `exifr` from a CDN.
