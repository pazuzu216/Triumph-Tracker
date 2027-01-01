# Triumph Tracker 2.0

[**Launch Tracker**](https://pazuzu216.github.io/Triumph-Tracker/) · [**Download Server ZIP**](https://github.com/pazuzu216/Triumph-Tracker/releases/download/v2.0.0/Triumph-Tracker-2.0-server.zip) · [Deployment guide](DEPLOYMENT.md) · [User manual](MANUAL.md) · [Release notes and checksums](https://github.com/pazuzu216/Triumph-Tracker/releases/tag/v2.0.0)

**943 built-in Amiga instruments** from the original Triumph music collection. Browse the TR0 sample library by category, preview sounds and use them offline.

![Four-channel pattern editor playing the built-in demo](docs/classic.png)

**Write Amiga MOD music in a browser.** Play samples on the computer keyboard or MIDI, edit a 64-row pattern, arrange a song and export a four-channel module. The editor, sample library and playback engine run locally. Install the PWA for offline sessions.

## First session

1. Open **Help → Demo**, then **Stop**. Choose sample 03 and press F1.
2. Play Z, X, C and V. Turn on Edit to write into the selected channel. Press Space to leave Edit.
3. Open **Disk Op.** to save a local copy on DH0 or export an Amiga MOD to a file. Back up your library before clearing site data.

## Choose a workspace

ProTracker 2.3D is the default. Change **Setup → Tracker UI** and choose whether shortcuts follow the layout. See the [keyboard guide](KEYBOARD.md).

| Soundtracker | NoiseTracker | StarTrekker |
| --- | --- | --- |
| ![Soundtracker layout](docs/soundtracker.png) | ![NoiseTracker layout](docs/noisetracker.png) | ![StarTrekker layout](docs/startrekker.png) |

| Sampler | Composer |
| --- | --- |
| ![Sample editor](docs/sampler.png) | ![Composer controls](docs/composer.png) |

Use the sampler to trim, tune, slice and loop sounds. Edit Op. → Tools also offers riff storage, channel diagnostics and an arranger. The optional [Composer and sample generator](COMPOSER.md) use local processing and separately downloaded models. The classic tracker needs no model.

## Run or host

For a website, upload the contents of the **server ZIP** to an HTTPS directory. See [deployment and updates](DEPLOYMENT.md). For development, clone the repository and use Node.js 22 and npm.

```sh
git clone https://github.com/pazuzu216/Triumph-Tracker.git
cd Triumph-Tracker
npm ci
npm run build:server
npm run preview
```

Open [localhost](http://localhost:4174/). For live editing, run `npm start` and open `/dev.html` on the displayed development port. See [Contributing](CONTRIBUTING.md) and [Changes](CHANGELOG.md).

## Optional Foundation sample generation

**Powered by Stability AI** · [RoyalCities Foundation-1](Foundation-LICENSE.md) · [Stability AI Community License](Stability-Community-License.txt) · [Notice](NOTICE.txt)

## Credits

Based on [BassoonTracker by Steffest](https://github.com/steffest/BassoonTracker/tree/b1ca6f20edd4da93a0dd26ade87812b688233dd5). Triumph adds classic workspaces, DH0, PWA support, musician tools and local composition features. The layout names refer to the original trackers that inspired the interfaces.

[MIT license](LICENSE) · [Sample and graphics permissions](ASSETS.md) · [Third-party notices](THIRD-PARTY.md)
