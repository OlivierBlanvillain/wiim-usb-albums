const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {DOMParser} = require('@xmldom/xmldom');
const source = fs.readFileSync(path.join(__dirname, '../scripts/WiiM USB Core.js'), 'utf8');
const escape = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
class XMLParser {
  constructor(text) { this.text = text; }
  parse() {
    const doc = new DOMParser().parseFromString(this.text, 'text/xml');
    const walk = node => {
      if (node.nodeType === 1) {
        const attributes = {};
        for (let i = 0; i < node.attributes.length; i++) attributes[node.attributes[i].name] = node.attributes[i].value;
        this.didStartElement(node.nodeName, attributes);
        for (let child = node.firstChild; child; child = child.nextSibling) walk(child);
        this.didEndElement(node.nodeName);
      } else if (node.nodeType === 3) this.foundCharacters(node.nodeValue);
    };
    walk(doc.documentElement);
    return true;
  }
}
function setup({fail = false, changing = false, wrongDevice = false, config = {},
  albums, pageLimit = Infinity, incomplete = false, missingCategory = false,
  cached, albumCount, trackCount = 10, countsChange = false, cacheWriteFailure = false,
  descriptionFailures = 0, usbFailures = 0, usbOffline = false, soapFault = false, writeFailure = false, statusWrongDevice = false,
  wakeResponse = 'OK', wakeFailure = false, metadata = {}, extraListings = {}} = {}) {
  const calls = [];
  const requests = [];
  const delays = [];
  const reads = [];
  const files = new Map();
  const deviceId = 'uuid:00000000-1111-2222-3333-444444444444';
  const listings = {
    '0': [['1', 'Music']],
    '1': missingCategory ? [] : [['1$7', 'Album', null, null, null, String(albumCount ?? (albums || [1]).length)],
      ['1$4', 'All Music', null, null, null, String(trackCount)]],
    '1$7': albums || [['1$7$1', 'Example Album', null, 'Example Artist']],
    '1$6$1$1': [['1$6$1$1$0', 'Example Track', 'http://amp:8200/song.mp3', 'Example Artist', null, null, 'Example Album']],
    ...extraListings
  };
  class Request {
    constructor(url) { this.url = url; }
    // Scriptable exposes a copied header dictionary, not a mutable reference.
    get headers() { return {...this._headers}; }
    set headers(value) { this._headers = {...value}; }
    async loadString() {
      requests.push({url: this.url, headers: this.headers, body: this.body});
      if (fail) throw new Error('Amp offline');
      if (this.url.includes('getStatusEx')) {
        assert.equal(this.allowInsecureRequest, true);
        return JSON.stringify({upnp_uuid: statusWrongDevice ? 'uuid:other' : deviceId});
      }
      if (this.url.includes('setPlayerCmd:switchmode:wifi')) {
        assert.equal(this.allowInsecureRequest, true);
        if (wakeFailure) throw new Error('Lost wake response');
        return wakeResponse;
      }
      if (this.url.endsWith('/description.xml')) {
        if (descriptionFailures-- > 0) throw new Error('Renderer waking');
        return `<root><device><UDN>${wrongDevice ? 'uuid:other' : deviceId}</UDN></device></root>`;
      }
      if (this.url.includes(':49152/')) {
        if (writeFailure) throw new Error('Lost playback response');
        return '<Envelope><Body><PlayMode>NORMAL</PlayMode></Body></Envelope>';
      }
      assert.equal(this.headers.Host, '127.0.0.1:8200');
      const action = this.headers.SOAPAction.match(/#([^" ]+)/)[1];
      calls.push(action);
      if (usbOffline || usbFailures-- > 0) throw new Error('USB server waking');
      if (soapFault) return '<Envelope><Body><Fault><errorDescription>Invalid ObjectID</errorDescription></Fault></Body></Envelope>';
      assert.equal(action, 'Browse', 'Catalogue must not poll SystemUpdateID');
      const objectID = this.body.match(/<ObjectID>(.*?)<\/ObjectID>/)[1];
      const isMetadata = this.body.includes('<BrowseFlag>BrowseMetadata</BrowseFlag>');
      assert.ok(isMetadata || listings[objectID], `Unexpected browse: ${objectID}`);
      const start = Number(this.body.match(/<StartingIndex>(.*?)<\/StartingIndex>/)[1]);
      const count = Number(this.body.match(/<RequestedCount>(.*?)<\/RequestedCount>/)[1]);
      const all = isMetadata ? [metadata[objectID] || [objectID, 'Example Album', null, 'Example Artist']] : listings[objectID];
      const rows = incomplete ? [] : all.slice(start, start + Math.min(count, pageLimit));
      if (countsChange && objectID === '1' && requests.some(r => r.body?.includes('<ObjectID>1$7</ObjectID>'))) {
        rows.find(row => row[0] === '1$4')[5] = String(trackCount + 1);
      }
      const didl = `<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">${rows.map(([id, title, url, artist, creator, childCount, album]) => url
        ? `<item id="${id}"><dc:title>${escape(title)}</dc:title><upnp:album>${escape(album || '')}</upnp:album><upnp:artist>${escape(artist || '')}</upnp:artist><res>${escape(url)}</res></item>`
        : `<container id="${id}"${childCount === undefined ? '' : ` childCount="${childCount}"`}><dc:title>${escape(title)}</dc:title>${artist ? `<upnp:artist>${escape(artist)}</upnp:artist>` : ''}${creator ? `<dc:creator>${escape(creator)}</dc:creator>` : ''}</container>`).join('')}</DIDL-Lite>`;
      return `<Envelope><Body><BrowseResponse><Result>${escape(didl)}</Result><NumberReturned>${rows.length}</NumberReturned><TotalMatches>${all.length}</TotalMatches><UpdateID>${changing && start ? 2 : 1}</UpdateID></BrowseResponse></Body></Envelope>`;
    }
  }
  const manager = {
    documentsDirectory: () => '/local', joinPath: (a, b) => `${a}/${b}`,
    readString: file => {
      if (file.endsWith('wiim-usb-albums.json')) return JSON.stringify({deviceId, ...config});
      if (files.has(file)) return files.get(file);
      reads.push(file);
      return JSON.stringify(cached || {schema: 1, version: 'old', library: {'Stale Artist': {}}});
    },
    writeString: (file, text) => {
      if (cacheWriteFailure && file.endsWith('wiim-library-index.json')) throw new Error('Disk full');
      files.set(file, text);
    }
  };
  const FileManager = {
    local: () => manager,
    iCloud: () => { throw new Error('Catalogue must not access iCloud'); }
  };
  const module = {exports: {}};
  const Timer = {schedule: (ms, repeats, callback) => { assert.equal(repeats, false); delays.push(ms); callback(); }};
  new Function('XMLParser', 'Request', 'FileManager', 'module', 'Timer', source)(XMLParser, Request, FileManager, module, Timer);
  return {...module.exports, calls, requests, delays, reads, files};
}
(async () => {
  const fresh = setup();
  const expected = {'Example Artist': {'Example Album': '1$7$1'}};
  assert.deepEqual(await fresh.getLibrary(), expected);
  assert.deepEqual(await fresh.getLibrary(), expected);
  assert.deepEqual(fresh.calls, Array(5).fill('Browse'), 'Cold load discovers/reads/rechecks; warm load checks counts only');
  assert.equal(fresh.reads.length, 1, 'Legacy cache is read and migrated once');
  const cache = JSON.parse(fresh.files.get('/local/wiim-library-index.json'));
  assert.deepEqual(cache.counts, {albums: 1, tracks: 10});
  for (const options of [
    {cached: cache},
    {cached: {...cache, version: 'unrelated', createdAt: 0}, albums: [['1$7$2', 'Renamed', null, 'Other Artist']]}
  ]) {
    const warm = setup(options);
    assert.deepEqual(await warm.getLibrary(), expected, 'Equal counts deliberately reuse content, regardless of age/revision/renames');
    assert.deepEqual(warm.calls, ['Browse']);
    assert.equal(warm.requests.filter(r => r.url.endsWith('/description.xml')).length, 1);
    assert.ok(!warm.files.has('/local/wiim-library-index.json'), 'Cache hits need no rewrite');
  }
  for (const options of [
    {trackCount: 11},
    {albums: [['1$7$1', 'Example Album', null, 'Example Artist'], ['1$7$2', 'New Album', null, 'Example Artist']]},
    {cached: {...cache, deviceId: 'other'}},
    {cached: {...cache, schema: 2}}
  ]) {
    const changed = setup({cached: cache, ...options});
    await changed.getLibrary();
    assert.ok(changed.requests.some(r => r.body?.includes('<ObjectID>1$7</ObjectID>')), 'Changed counts or incompatible cache reload the flat list');
  }
  const forced = setup({cached: cache});
  await forced.getLibrary(true);
  assert.ok(forced.requests.some(r => r.body?.includes('<ObjectID>1$7</ObjectID>')));
  await assert.rejects(setup({cached: cache, trackCount: 'unknown'}).getLibrary(), /did not report/);
  await assert.rejects(setup({countsChange: true}).getLibrary(), /catalogue changed/);
  assert.deepEqual(await setup({cacheWriteFailure: true}).getLibrary(), expected, 'Caching failure must not block current contents');
  const grouped = setup({albums: [
    ['1$7$B', 'Album 10', null, 'Z Artist'],
    ['1$7$A', 'Album 2', null, 'Z Artist'],
    ['1$7$C', 'Other & <Album>', null, '', 'A Artist'],
    ['1$7$D', '__proto__', null, '__proto__']
  ], pageLimit: 2});
  const library = await grouped.getLibrary();
  assert.deepEqual(Object.keys(library), ['__proto__', 'A Artist', 'Z Artist']);
  assert.deepEqual(Object.keys(library['Z Artist']), ['Album 2', 'Album 10']);
  assert.equal(library['A Artist']['Other & <Album>'], '1$7$C');
  assert.equal(Object.getOwnPropertyDescriptor(library, '__proto__').value['__proto__'], '1$7$D');
  assert.deepEqual(grouped.requests.filter(r => r.body?.includes('<ObjectID>1$7</ObjectID>'))
    .map(r => r.body.match(/<StartingIndex>(.*?)<\/StartingIndex>/)[1]), ['0', '2']);
  await assert.rejects(setup({albums: []}).getLibrary(), /No USB albums/);
  await assert.rejects(setup({missingCategory: true}).getLibrary(), /Album list unavailable/);
  await assert.rejects(setup({albums: [['1$7$1', 'No artist']]}).getLibrary(), /without its artist/);
  await assert.rejects(setup({albums: [
    ['1$7$1', 'Same', null, 'Artist'], ['1$7$2', 'Same', null, 'Artist']
  ]}).getLibrary(), /ambiguous albums/);
  await assert.rejects(setup({incomplete: true}).getLibrary(), /incomplete USB catalogue/);
  await assert.rejects(setup({changing: true, pageLimit: 1, albums: [
    ['1$7$1', 'One', null, 'Artist'], ['1$7$2', 'Two', null, 'Artist']
  ]}).getLibrary(), /catalogue changed/);
  const phases = [];
  const instrumented = setup({usbFailures: 1});
  instrumented.setTiming({event: phase => phases.push(phase), measure: async (phase, operation) => {
    phases.push(phase);
    return operation();
  }});
  assert.deepEqual(await instrumented.getLibrary(), expected);
  assert.deepEqual(phases, ['renderer identity', 'USB/transport Browse', 'retry', 'amp status',
    'USB/transport Browse', 'USB/transport Browse', 'library counts', 'catalogue load',
    'USB/transport Browse', 'USB/transport Browse', 'catalogue loaded']);
  const migrated = setup({config: {host: '192.168.50.218'}});
  await migrated.getLibrary();
  assert.ok(migrated.requests.every(r => r.url.includes('WiiM-Amp.local:')));
  assert.equal(migrated.requests.filter(r => r.url.endsWith('/description.xml')).length, 1);
  const impostor = setup({wrongDevice: true});
  await assert.rejects(impostor.getLibrary(), /different amp/);
  assert.deepEqual(impostor.calls, [], 'Identity mismatch must prevent SOAP requests');
  const offline = setup({fail: true});
  await assert.rejects(offline.getLibrary(), /Amp offline/);
  assert.equal(offline.requests.filter(r => r.url.endsWith('/description.xml')).length, 3);
  for (const options of [{descriptionFailures: 2}, {usbFailures: 2}]) {
    const waking = setup(options);
    assert.deepEqual(await waking.getLibrary(), expected);
    assert.deepEqual(waking.delays, [500, 1500]);
    assert.equal(waking.requests.filter(r => r.url.includes('getStatusEx')).length, 1);
  }
  // Playback can browse directly using the album ID from Music's saved catalogue.
  const direct = setup({usbFailures: 1});
  await direct.browse('0');
  assert.deepEqual(direct.calls, ['Browse', 'Browse']);
  const unavailable = setup({usbOffline: true});
  await assert.rejects(unavailable.getLibrary(), /USB server waking/);
  assert.equal(unavailable.calls.length, 3);
  const rejected = setup({soapFault: true});
  await assert.rejects(rejected.browse('missing'), /Invalid ObjectID/);
  assert.equal(rejected.calls.length, 1, 'SOAP faults must not be retried');
  const wrongStatus = setup({usbFailures: 1, statusWrongDevice: true});
  await assert.rejects(wrongStatus.getLibrary(), /different amp/);
  assert.equal(wrongStatus.calls.length, 1);
  const lostWrite = setup({writeFailure: true});
  await assert.rejects(lostWrite.soap(49152, '/upnp/control/PlayQueue1', 'urn:schemas-wiimu-com:service:PlayQueue:1', 'CreateQueue', {}), /Lost playback response/);
  assert.equal(lostWrite.requests.filter(r => r.url.includes('/PlayQueue1')).length, 1, 'Never retry a queue mutation');
  assert.deepEqual(lostWrite.delays, []);
  for (const wakeResponse of ['OK', '{"status":"OK"}']) {
    const playback = setup({wakeResponse});
    assert.equal(await playback.playAlbum({id:'1$6$1$1'}), 1);
    const wakeAt = playback.requests.findIndex(r => r.url.includes('setPlayerCmd:switchmode:wifi'));
    const browseAt = playback.requests.findIndex(r => r.url.includes(':8200/'));
    assert.ok(browseAt > 0 && wakeAt > browseAt, 'Verify selection and tracks before changing the source');
    assert.equal(playback.requests.filter(r => r.url.includes('setPlayerCmd:')).length, 1);
    assert.equal(playback.requests.filter(r => r.body?.includes('<u:CreateQueue ')).length, 1);
    assert.equal(playback.requests.filter(r => r.body?.includes('<u:PlayQueueWithIndex ')).length, 1);
  }
  for (const options of [{wakeResponse:'unknown command'}, {wakeResponse:'{"status":"Failed"}'}, {wakeFailure:true}]) {
    const noWake = setup(options);
    await assert.rejects(noWake.playAlbum({id:'1$6$1$1'}), /wake/);
    assert.equal(noWake.requests.filter(r => r.url.includes('setPlayerCmd:')).length, 1, 'Do not repeat a source transition on a lost response');
    assert.ok(!noWake.requests.some(r => r.body?.includes('<u:CreateQueue ')), 'Do not create a queue after a failed wake');
  }
  const wrongWake = setup({wrongDevice:true});
  await assert.rejects(wrongWake.playAlbum({id:'1$6$1$1'}), /different amp/);
  assert.equal(wrongWake.requests.filter(r => r.url.includes('setPlayerCmd:')).length, 0);
  // Reproduce a saved Ray Charles ID now pointing at Rage Against The Machine.
  const selected = {id: '1$7$1', title: 'Ray Charles', artist: 'Ray Charles'};
  const replaced = {
    metadata: {
      '1$7$1': ['1$7$1', 'Evil Empire', null, 'Rage Against The Machine'],
      '1$7$2': ['1$7$2', 'Ray Charles', null, 'Ray Charles']
    },
    albums: [['1$7$1', 'Evil Empire', null, 'Rage Against The Machine'], ['1$7$2', 'Ray Charles', null, 'Ray Charles']],
    extraListings: {'1$7$2': [['track', 'A Ray Charles Song', 'http://amp/ray.mp3', 'Ray Charles', null, null, 'Ray Charles']]}
  };
  const repaired = setup(replaced);
  assert.equal(await repaired.playAlbum(selected), 1);
  const queue = repaired.requests.find(r => r.body?.includes('<u:CreateQueue ')).body;
  assert.ok(queue.includes('http://amp/ray.mp3'));
  assert.ok(!queue.includes('Evil Empire'));
  const sameTitle = setup({...replaced, metadata: {...replaced.metadata,
    '1$7$1': ['1$7$1', 'Ray Charles', null, 'Rage Against The Machine']}});
  assert.equal(await sameTitle.playAlbum(selected), 1, 'A matching title with the wrong artist also requires refreshing');
  for (const options of [
    {...replaced, albums: [['1$7$1', 'Evil Empire', null, 'Rage Against The Machine']]},
    {...replaced, metadata: {...replaced.metadata, '1$7$2': ['1$7$2', 'Ray Charles', null, 'Wrong Artist']}},
    {extraListings: {'1$6$1$1': [['wrong', 'Wrong Song', 'http://amp/wrong.mp3', 'Wrong Artist', null, null, 'Wrong Album']]}}
  ]) {
    const rejected = setup(options);
    await assert.rejects(rejected.playAlbum(options.metadata ? selected : {id:'1$6$1$1'}), /no longer available|selected album changed|different album/);
    assert.ok(!rejected.requests.some(r => r.url.includes('setPlayerCmd:') || r.body?.includes('<u:CreateQueue ')), 'A mismatch must not change source or queue');
  }
  const compilation = setup({extraListings: {'1$6$1$1': [
    ['track', 'Guest Song', 'http://amp/guest.mp3', 'Guest Artist', null, null, 'Example Album']
  ]}});
  assert.equal(await compilation.playAlbum({id:'1$6$1$1', title:'Example Album', artist:'Example Artist'}), 1, 'Album artist validation permits guest track artists');
  // Failed verification must not poison subsequent attempts in this invocation.
  await offline.getLibrary().catch(() => {});
  assert.equal(offline.requests.filter(r => r.url.endsWith('/description.xml')).length, 6);
  console.log('Catalogue and standby checks passed: count cache hits/invalidation, forced refresh, grouping, pagination, invalid/inconsistent data, identity checks, bounded recovery and single-attempt playback writes.');
})().catch(error => {console.error(error); process.exitCode = 1;});
