// Variables used by Scriptable.
// icon-color: deep-purple; icon-glyph: compact-disc;
// Runs entirely on the iPhone. Only the selected WiiM Amp receives requests.

const DEFAULT_HOST = "WiiM-Amp.local";
const DEFAULT_DEVICE_ID = "";
const QUEUE_NAME = "USB Album Picker";
const CONTENT_TYPE = "urn:schemas-upnp-org:service:ContentDirectory:1";
const QUEUE_TYPE = "urn:schemas-wiimu-com:service:PlayQueue:1";
const TRANSPORT_TYPE = "urn:schemas-upnp-org:service:AVTransport:1";
const fm = FileManager.local();
const configPath = fm.joinPath(fm.documentsDirectory(), "wiim-usb-albums.json");
let host = DEFAULT_HOST;
let deviceId = DEFAULT_DEVICE_ID;
try {
  const config = JSON.parse(fm.readString(configPath));
  // Migrate this installation's original fixed address to its Bonjour name.
  host = config.host === "192.168.50.218" ? DEFAULT_HOST : config.host || host;
  deviceId = config.deviceId || deviceId;
} catch (_) {}
let verifiedAmp;
// Helpers supply a per-invocation journal; legacy callers need no logger.
let timing = {event() {}, measure: async (_phase, operation) => operation()};
function setTiming(logger) { timing = logger; }
const loadResponse = (request, phase) => timing.measure(phase, () => request.loadString());
const wait = milliseconds => new Promise(resolve => Timer.schedule(milliseconds, false, resolve));
function identityError() {
  const error = new Error("The address belongs to a different amp. Check the WiiM device configuration.");
  error.identityMismatch = true;
  return error;
}

// Make the same read-only status contact used during app discovery when a
// sleeping device's UPnP/USB service is not ready. Never resume an old queue.
async function contactAmp() {
  const request = new Request(`https://${host}/httpapi.asp?command=getStatusEx`);
  request.timeoutInterval = 3;
  // WiiM's local HTTPS API uses a self-signed certificate. Identity remains
  // pinned below and in verifyAmp; no other requests relax TLS validation.
  request.allowInsecureRequest = true;
  let status;
  try { status = JSON.parse(await loadResponse(request, "amp status")); } catch (_) { return; }
  if (status.upnp_uuid && status.upnp_uuid.toLowerCase() !== deviceId.toLowerCase()) throw identityError();
}

async function retryRead(operation) {
  for (let attempt = 0; ; attempt++) {
    try { return await operation(); } catch (error) {
      if (error.identityMismatch || error.soapFault || attempt === 2) throw error;
      timing.event("retry", {attempt: attempt + 1, error: String(error).slice(0, 500)});
      if (attempt === 0) await contactAmp();
      await wait(attempt === 0 ? 500 : 1500);
    }
  }
}

async function verifyAmp() {
  if (!deviceId) throw new Error("Set DEFAULT_DEVICE_ID in WiiM USB Core to the amp's full UDN.");
  if (!verifiedAmp) verifiedAmp = retryRead(async () => {
    const request = new Request(`http://${host}:49152/description.xml`);
    request.timeoutInterval = 3;
    const description = parseXML(await loadResponse(request, "renderer identity"));
    if (textOf(description, "UDN").toLowerCase() !== deviceId.toLowerCase()) {
      throw identityError();
    }
  }).catch(error => { verifiedAmp = null; throw error; });
  return verifiedAmp;
}

function escapeXML(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function parseXML(text) {
  const root = {name: "document", attributes: {}, children: [], text: ""};
  const stack = [root];
  const parser = new XMLParser(text);
  let error = null;
  parser.didStartElement = (name, attributes) => {
    const node = {name, attributes, children: [], text: ""};
    stack[stack.length - 1].children.push(node);
    stack.push(node);
  };
  parser.foundCharacters = text => { stack[stack.length - 1].text += text; };
  parser.didEndElement = () => { stack.pop(); };
  parser.parseErrorOccurred = message => { error = String(message); };
  if (!parser.parse() || error) throw new Error("The amp returned unreadable XML.");
  return root.children[0];
}

const localName = node => node.name.split(":").pop();
function find(node, name) {
  if (localName(node) === name) return node;
  for (const child of node.children) { const match = find(child, name); if (match) return match; }
  return null;
}
const textOf = (node, name) => find(node, name)?.text || "";
function serialize(node) {
  const attributes = Object.entries(node.attributes).map(([k, v]) => ` ${k}="${escapeXML(v)}"`).join("");
  return `<${node.name}${attributes}>${escapeXML(node.text)}${node.children.map(serialize).join("")}</${node.name}>`;
}

async function soap(port, path, service, action, values) {
  await verifyAmp();
  const readOnlyUSB = port === 8200 && service === CONTENT_TYPE && ["Browse", "GetSystemUpdateID"].includes(action);
  const perform = async () => {
    const request = new Request(`http://${host}:${port}${path}`);
    request.method = "POST";
    request.timeoutInterval = readOnlyUSB ? 3 : 12;
    request.headers = {"Content-Type": "text/xml; charset=utf-8", SOAPAction: `"${service}#${action}"`};
    // The USB server rejects hostname Host headers. iOS still resolves the URL's
    // Bonjour name; this numeric header only satisfies the server's HTTP parser.
    if (port === 8200) request.headers = {...request.headers, Host: "127.0.0.1:8200"};
    request.body = `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:${action} xmlns:u="${service}">${Object.entries(values).map(([k, v]) => `<${k}>${escapeXML(v)}</${k}>`).join("")}</u:${action}></s:Body></s:Envelope>`;
    const response = parseXML(await loadResponse(request, `USB/transport ${action}`));
    const fault = find(response, "Fault");
    if (fault) {
      const error = new Error(textOf(fault, "errorDescription") || textOf(fault, "faultstring") || "The amp rejected the request.");
      error.soapFault = true;
      throw error;
    }
    return response;
  };
  return readOnlyUSB ? retryRead(perform) : perform();
}

async function browse(id, catalogue = false, metadata = false) {
  const entries = [];
  let start = 0;
  let total = Infinity;
  let updateID;
  while (start < total) {
    const response = await soap(8200, "/ctl/ContentDir", CONTENT_TYPE, "Browse", {
      ObjectID: id, BrowseFlag: metadata ? "BrowseMetadata" : "BrowseDirectChildren",
      Filter: catalogue ? "dc:title,upnp:artist,dc:creator,@childCount" : "*",
      StartingIndex: start, RequestedCount: catalogue ? 1000 : 300, SortCriteria: ""
    });
    if (catalogue) {
      const revision = textOf(response, "UpdateID");
      const matches = Number(textOf(response, "TotalMatches"));
      if (!Number.isInteger(matches) || matches < 0 || (start > 0 && (revision !== updateID || matches !== total))) {
        throw new Error("The USB catalogue changed while loading. Try again.");
      }
      updateID = revision;
      total = matches;
    }
    const didl = parseXML(textOf(response, "Result"));
    const page = didl.children.filter(x => ["container", "item"].includes(localName(x)));
    const namespaces = `xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:dlna="urn:schemas-dlna-org:metadata-1-0/" xmlns:song="www.wiimu.com/song"`;
    for (const node of page) {
      if (catalogue) {
        entries.push({id: node.attributes.id, title: textOf(node, "title"),
          type: localName(node), count: node.attributes.childCount,
          artist: textOf(node, "artist") || textOf(node, "creator")});
        continue;
      }
      const resource = node.children.find(x => localName(x) === "res" && /^http/.test(x.text));
      entries.push({
        id: node.attributes.id, title: textOf(node, "title"), type: localName(node),
        count: node.attributes.childCount, url: resource?.text || "",
        artist: textOf(node, "artist"), album: textOf(node, "album"),
        track: Number(textOf(node, "originalTrackNumber")) || 0,
        disc: Number(textOf(node, "originalDiscNumber") || textOf(node, "discNumber")) || 0,
        art: textOf(node, "albumArtURI"),
        metadata: `<?xml version="1.0"?><DIDL-Lite ${namespaces}>${serialize(node)}</DIDL-Lite>`
      });
    }
    const returned = Number(textOf(response, "NumberReturned")) || page.length;
    if (catalogue && ((page.length === 0 && start < total) || returned !== page.length || start + returned > total)) {
      throw new Error("The amp returned an incomplete USB catalogue. Try again.");
    }
    if (!catalogue) total = Number(textOf(response, "TotalMatches")) || entries.length;
    if (!returned) break;
    start += returned;
  }
  return entries;
}

function albumOrder(tracks) {
  // Without disc tags and unique track numbers, retain the server's album order.
  if (tracks.some(x => x.disc)) return tracks.slice().sort((a, b) => (a.disc || 1) - (b.disc || 1) || a.track - b.track);
  if (tracks.every(x => x.track > 0) && new Set(tracks.map(x => x.track)).size === tracks.length) {
    return tracks.slice().sort((a, b) => a.track - b.track);
  }
  return tracks;
}

function queueXML(album, tracks) {
  return `<?xml version="1.0"?><PlayList><ListName>${QUEUE_NAME}</ListName><ListInfo><QueueVersion>2.0</QueueVersion><SourceName>UPnPServer</SourceName><Radio>0</Radio><PicUrl>${escapeXML(tracks[0]?.art || "")}</PicUrl><TotalNumber>${tracks.length}</TotalNumber><TrackNumber>${tracks.length}</TrackNumber></ListInfo><Tracks>${tracks.map((track, index) => `<Track${index + 1}><Id>${escapeXML(track.id)}</Id><URL>${escapeXML(track.url)}</URL><Metadata>${escapeXML(track.metadata)}</Metadata><Source>UPnPServer</Source></Track${index + 1}>`).join("")}</Tracks></PlayList>`;
}

async function activateNetworkSource() {
  await verifyAmp();
  // Android WiiM Home's network-source selection uses this command before
  // browsing. USB DLNA queues are network playback (UPnPServer), not the
  // separate legacy udisk input. Explicitly activate this source rather than
  // relying on USB reads or queue creation to bring the amp out of standby.
  const request = new Request(`https://${host}/httpapi.asp?command=setPlayerCmd:switchmode:wifi`);
  request.timeoutInterval = 6;
  request.allowInsecureRequest = true; // The amp's local self-signed certificate.
  const response = (await loadResponse(request, "activate network source")).trim();
  let accepted = response === "OK";
  try { accepted = accepted || JSON.parse(response).status === "OK"; } catch (_) {}
  if ((request.response?.statusCode || 200) >= 400 || !accepted) {
    throw new Error("The amp did not accept the network-source wake command.");
  }
  // Let the source/amp transition settle before starting the selected album.
  await wait(500);
}

async function playAlbum(album) {
  // Container IDs can be reassigned after USB indexing without count changes.
  // Check album-level artist metadata: compilations may have different track artists.
  const matches = entry => entry?.type === "container" && entry.id === album.id
    && (!album.title || entry.title === album.title) && (!album.artist || entry.artist === album.artist);
  let identity = (await browse(album.id, true, true))[0];
  if (!matches(identity) && album.title && album.artist) {
    timing.event("selected album ID changed", {artist: album.artist, title: album.title, id: album.id});
    const library = await getLibrary(true);
    const id = library[album.artist]?.[album.title];
    if (!id) throw new Error("The selected album is no longer available. Choose an artist and album again.");
    album = {...album, id};
    identity = (await browse(album.id, true, true))[0];
  }
  if (!matches(identity)) throw new Error("The selected album changed. Choose an artist and album again.");
  const tracks = albumOrder((await browse(album.id)).filter(x => x.type === "item" && x.url));
  if (!tracks.length) throw new Error("No playable tracks were found in this album.");
  if (tracks.some(track => track.album !== identity.title)) {
    throw new Error("The amp returned tracks from a different album. Choose an artist and album again.");
  }
  await activateNetworkSource();
  await soap(49152, "/upnp/control/PlayQueue1", QUEUE_TYPE, "CreateQueue", {QueueContext: queueXML(album, tracks)});
  // NORMAL means sequential playback without shuffle or repeat.
  await soap(49152, "/upnp/control/rendertransport1", TRANSPORT_TYPE, "SetPlayMode", {InstanceID: 0, NewPlayMode: "NORMAL"});
  await soap(49152, "/upnp/control/PlayQueue1", QUEUE_TYPE, "PlayQueueWithIndex", {QueueName: QUEUE_NAME, Index: 1});
  // Reapply after starting in case the source transition restores an old mode.
  await soap(49152, "/upnp/control/rendertransport1", TRANSPORT_TYPE, "SetPlayMode", {InstanceID: 0, NewPlayMode: "NORMAL"});
  const settings = await soap(49152, "/upnp/control/rendertransport1", TRANSPORT_TYPE, "GetTransportSettings", {InstanceID: 0});
  if (textOf(settings, "PlayMode") !== "NORMAL") {
    await soap(49152, "/upnp/control/rendertransport1", TRANSPORT_TYPE, "Stop", {InstanceID: 0});
    throw new Error("Playback was stopped because the amp did not confirm sequential playback.");
  }
  return tracks.length;
}


// Equal album/track counts deliberately mean equal content for this picker.
// No expiry or SystemUpdateID check; refreshes still use the flat catalogue.
const libraryCachePath = fm.joinPath(fm.documentsDirectory(), "wiim-library-index.json");
function catalogueCounts(categories) {
  const category = categories.find(x => x.type === "container" && /^albums?$/i.test(x.title));
  if (!category) throw new Error("Album list unavailable.");
  const tracks = categories.find(x => x.type === "container" && /^all music$/i.test(x.title));
  if (!/^\d+$/.test(category.count) || !tracks || !/^\d+$/.test(tracks.count)) {
    throw new Error("The amp did not report its album and track counts.");
  }
  const counts = {albums: Number(category.count), tracks: Number(tracks.count)};
  if (!Object.values(counts).every(Number.isSafeInteger)) throw new Error("The amp returned invalid USB counts.");
  return {category, counts};
}
const sameCounts = (a, b) => a?.albums === b.albums && a?.tracks === b.tracks;
async function getLibrary(forceRefresh = false) {
  let cached;
  try { cached = JSON.parse(fm.readString(libraryCachePath)); }
  catch (error) { timing.event("library cache unavailable", {error: String(error).slice(0, 500)}); }
  const usable = cached?.schema === 3 && cached.deviceId === deviceId && typeof cached.musicId === "string"
    && cached.musicId && cached.library && typeof cached.library === "object"
    && !Array.isArray(cached.library) && Object.keys(cached.library).length > 0;
  let musicId = usable ? cached.musicId : null;
  if (!musicId) {
    const root = await browse("0", true);
    const music = root.find(x => x.type === "container" && x.title.toLowerCase() === "music");
    if (!music) throw new Error("USB library unavailable. Connect to the amp’s Wi-Fi.");
    musicId = music.id;
  }
  const {category, counts} = catalogueCounts(await browse(musicId, true));
  timing.event("library counts", counts);
  if (!forceRefresh && usable && sameCounts(cached.counts, counts)) {
    timing.event("library cache hit", {...counts, artists: Object.keys(cached.library).length});
    return cached.library;
  }
  const reason = forceRefresh ? "forced" : !usable ? "missing or incompatible cache" : "counts changed";
  timing.event("catalogue load", {reason, previousCounts: cached?.counts, ...counts});
  const albums = (await browse(category.id, true)).filter(x => x.type === "container");
  const artists = new Map();
  for (const album of albums) {
    if (!album.artist || !album.title || !album.id) {
      throw new Error("The amp returned an album without its artist, title or ID.");
    }
    if (!artists.has(album.artist)) artists.set(album.artist, new Map());
    const items = artists.get(album.artist);
    if (items.has(album.title) && items.get(album.title) !== album.id) {
      throw new Error(`The USB catalogue contains ambiguous albums: ${album.artist} — ${album.title}.`);
    }
    items.set(album.title, album.id);
  }
  if (!artists.size) throw new Error("No USB albums were found.");
  const compare = ([a], [b]) => a.localeCompare(b, undefined, {sensitivity: "base", numeric: true});
  const library = Object.fromEntries([...artists].sort(compare).map(([artist, items]) =>
    [artist, Object.fromEntries([...items].sort(compare))]));
  const after = catalogueCounts(await browse(musicId, true));
  if (albums.length !== counts.albums || !sameCounts(after.counts, counts)) {
    throw new Error("The USB catalogue changed while loading. Try again.");
  }
  try {
    fm.writeString(libraryCachePath, JSON.stringify({schema: 3, deviceId, musicId, counts, library}));
  } catch (error) {
    timing.event("library cache write failed", {error: String(error).slice(0, 500)});
  }
  timing.event("catalogue loaded", {artists: artists.size, ...counts});
  return library;
}

module.exports = {browse, playAlbum, getLibrary, soap, setTiming};
