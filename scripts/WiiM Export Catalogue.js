// Variables used by Scriptable.
// icon-color: gray; icon-glyph: sync;
const api = importModule("WiiM USB Core");
const library = await api.getLibrary(true);
await DocumentPicker.exportString(JSON.stringify(library), "wiim-library.json");
Script.complete();
