(ai slop below)

# WiiM Music picker

**Music** is an iPhone Home Screen web app for browsing a WiiM Amp’s USB library. Tap **Music**, choose an artist, then choose an album. Scriptable starts playback and opens WiiM Home for volume control.

The page and catalogue are saved on the iPhone for offline browsing. Playback and catalogue export use the amp over the local network. Artists stay in alphabetical order. Tap an artist to expand its albums inline, or tap again to collapse them. When Music reloads, it reopens the artist and restores the position of the last album tapped.

## Set up on an iPhone

1. Install **Scriptable** and **WiiM Home**. Copy the three scripts into Scriptable with their original filenames. [WiiM Export Catalogue.js](scripts/WiiM%20Export%20Catalogue.js), [WiiM Play from Music.js](scripts/WiiM%20Play%20from%20Music.js), [WiiM USB Core.js](scripts/WiiM%20USB%20Core.js)
2. In your Scriptable copy of **WiiM USB Core**, set `DEFAULT_HOST` to your amp's host name or IP address. On the same network, open `http://AMP_HOST:49152/description.xml` and copy the full `<UDN>` value, including `uuid:`, into `DEFAULT_DEVICE_ID`.
3. Open [Music on GitHub Pages](https://olivierblanvillain.github.io/wiim-usb-albums/) in Safari. Choose **Add to Home Screen**, enable **Open as Web App**, and name it **Music**. Launch it online once so it can cache the page.
4. Import the catalogue from inside the installed **Music** web app using the steps below. Allow local network access when Scriptable requests it, and allow Music to open Scriptable on the first album tap if prompted.

The playback script checks the album against the amp’s live metadata before starting its tracks in order. Scriptable may appear in the app switcher after playback starts.

## Publish to GitHub Pages

1. In the GitHub repository, go to **Settings → Pages** and select **GitHub Actions** as the publishing source. [GitHub Pages setup](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site#publishing-with-a-custom-github-actions-workflow)
2. After the workflow is on GitHub, run **Deploy Music picker to GitHub Pages** from **Actions** and open the URL shown in the deployment. Changes to the picker on `main` will deploy automatically.

Pages gives Music a stable HTTPS address for installation and updates. The workflow publishes only [`picker/`](picker/). The catalogue is imported from Files and stored on the iPhone. The cached app can open without reaching GitHub, and playback uses your local network.

## Refresh the catalogue

1. Wait for the WiiM Amp to finish indexing the USB drive.
2. On the iPhone, run **WiiM Export Catalogue** in Scriptable. Save `wiim-library.json` under **On My iPhone** in Files.
3. In **Music**, press and hold the **Music** title, tap **Choose catalogue file**, and select the new export.

The export reads the full USB catalogue even when the album and track counts stay the same.

## Development

The HTML, CSS, and picker logic are in [picker/index.html](picker/index.html). Bump the cache version in [picker/sw.js](picker/sw.js) whenever the HTML changes. After deployment, open Music while online so the service worker can fetch the update, then reopen it to load the new page.

```sh
npm ci
npm run check
npm test
```

`npm run test:live` uses the reference USB library to check catalogue and track ordering. Set `WIIM_HOST` and `WIIM_DEVICE_ID` for the test amp and copy the reference catalogue export to `tests/fixtures/library.json`. Pass `-- --allow-library-changes` to report changes to that snapshot. `npm run test:playback` also starts an album on the amp and checks that it stops at the end. It requires an idle amp and a queue it can snapshot and restore.
