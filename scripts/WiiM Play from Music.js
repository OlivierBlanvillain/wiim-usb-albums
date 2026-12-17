// Variables used by Scriptable.
// icon-color: gray; icon-glyph: play;
let selection;
try {
  selection = JSON.parse(args.queryParameters?.selection ?? "");
} catch (_) {}
const {id, artist, title} = selection ?? {};
if (typeof id !== "string" || !/^[0-9]+(?:\$[0-9A-Fa-f]+)+$/.test(id)
    || typeof artist !== "string" || !artist.trim()
    || typeof title !== "string" || !title.trim()) {
  throw new Error("Choose a valid WiiM album in the music picker.");
}
await importModule("WiiM USB Core").playAlbum({id, artist, title});
Safari.open("wiimhome://");
Script.complete();
