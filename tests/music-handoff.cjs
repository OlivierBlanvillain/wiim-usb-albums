const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const picker = fs.readFileSync(path.join(__dirname, '../picker/index.html'), 'utf8');
const handler = fs.readFileSync(path.join(__dirname, '../scripts/WiiM Play from Music.js'), 'utf8');
const playbackURL = vm.runInNewContext(picker.match(/function playbackURL\(.*?\n  }/s)[0] + '\nplaybackURL');
const runScript = new Function('args', 'importModule', 'Safari', 'Script', 'return (async () => {\n' + handler + '\n})();');
const album = {id: '1$7$1', artist: 'Artiste & Band', title: '100% “Album”'};

async function test() {
  const url = new URL(playbackURL(album.id, album.artist, album.title));
  assert.equal(url.protocol, 'scriptable:');
  assert.equal(decodeURIComponent(url.pathname), '/run/WiiM Play from Music');
  const events = [];
  const run = (selection, playAlbum) => runScript(
    {queryParameters: {selection}},
    name => {
      assert.equal(name, 'WiiM USB Core');
      return {playAlbum};
    },
    {open: url => events.push(url)},
    {complete: () => events.push('complete')}
  );

  for (const invalid of [undefined, 'invalid JSON', JSON.stringify({...album, id: 'invalid'})]) {
    await assert.rejects(run(invalid, () => assert.fail('Invalid album was sent to the amp')), /valid WiiM album/);
  }
  await assert.rejects(run(url.searchParams.get('selection'), async () => { throw new Error('Amp unavailable'); }), /Amp unavailable/);
  assert.deepEqual(events, []);

  await run(url.searchParams.get('selection'), async selection => {
    assert.deepEqual(selection, album);
    events.push('played');
  });
  assert.deepEqual(events, ['played', 'wiimhome://', 'complete']);
  console.log('Music handoff checks passed: direct Scriptable URL, album validation, and WiiM Home opening after playback.');
}

test().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
