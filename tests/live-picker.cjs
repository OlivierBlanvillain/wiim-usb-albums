const path = require('path');
const results = path.join(__dirname, 'results');
const fs=require('fs');const {execFileSync}=require('child_process');const {DOMParser}=require('@xmldom/xmldom');
const {WIIM_HOST: host, WIIM_DEVICE_ID: deviceId} = process.env;
const fixturePath = path.join(__dirname, 'fixtures/library.json');
if (!host || !deviceId || !fs.existsSync(fixturePath)) {
  console.error('Set WIIM_HOST and WIIM_DEVICE_ID and copy the reference catalogue to tests/fixtures/library.json.');
  process.exit(1);
}
fs.mkdirSync(results, {recursive: true});
class XMLParser {
 constructor(s){this.s=s;}
 parse(){try{const d=new DOMParser({onError:()=>{}}).parseFromString(this.s,'text/xml');const walk=n=>{if(n.nodeType===1){const a={};for(let i=0;i<n.attributes.length;i++)a[n.attributes[i].name]=n.attributes[i].value;this.didStartElement?.(n.nodeName,a);for(let c=n.firstChild;c;c=c.nextSibling)walk(c);this.didEndElement?.(n.nodeName);}else if(n.nodeType===3||n.nodeType===4)this.foundCharacters?.(n.nodeValue);};walk(d.documentElement);return true;}catch(e){this.parseErrorOccurred?.(e);return false;}}
}
const recoveryTest = process.argv.includes('--standby-recovery-test');
const simulatedFailures = new Set();
class Request {constructor(u){this.url=u;}async loadString(){
 if(recoveryTest){const service=this.url.endsWith('/description.xml')?'renderer':this.url.includes(':8200/')?'USB':null;if(service&&!simulatedFailures.has(service)){simulatedFailures.add(service);console.log(`Simulating first ${service} request unavailable`);throw new Error(`${service} not ready`);}}
 const a=['--noproxy','*','--max-time',String(this.timeoutInterval||15),'-sS',this.url];if(this.allowInsecureRequest)a.push('--insecure');if(this.method)a.push('-X',this.method);for(const [k,v]of Object.entries(this.headers||{}))a.push('-H',k+': '+v);if(this.body)a.push('--data-binary',this.body);return execFileSync('curl',a,{maxBuffer:8e6}).toString();}}
const Timer = {schedule: (ms, repeats, callback) => setTimeout(callback, ms)};
const localFiles=new Map();
const FileManager={local:()=>({documentsDirectory:()=>'/tmp',joinPath:(a,b)=>a+'/'+b,
 readString:file=>{if(file.endsWith('wiim-usb-albums.json'))return JSON.stringify({host,deviceId});if(localFiles.has(file))return localFiles.get(file);throw new Error('No test cache');},
 writeString:(file,text)=>localFiles.set(file,text)})};
(async()=>{let src=fs.readFileSync(path.join(__dirname, '../scripts/WiiM USB Core.js'),'utf8');src=src.replace(/module\.exports = [^\n]+/, '');const loadAPI=()=>new Function('XMLParser','Request','FileManager','Timer',src+';return {browse,albumOrder,queueXML,playAlbum,soap,textOf,getLibrary};')(XMLParser,Request,FileManager,Timer);const api=loadAPI();
const began=Date.now();
const library=await api.getLibrary();
const catalogueMs=Date.now()-began;
const warmBegan=Date.now();
require('node:assert/strict').deepEqual(await loadAPI().getLibrary(),library,'Equal counts must reuse the cached library');
const warmCatalogueMs=Date.now()-warmBegan;
const saved=JSON.parse(fs.readFileSync(fixturePath,'utf8'));
const pairs=value=>Object.entries(value).flatMap(([artist,albums])=>Object.keys(albums).map(title=>JSON.stringify([artist,title]))).sort();
const savedCatalogueMatches=JSON.stringify(pairs(library))===JSON.stringify(pairs(saved));
if(!process.argv.includes('--allow-library-changes'))require('node:assert/strict').deepEqual(pairs(library),pairs(saved),'Live catalogue differs from the saved library; inspect additions/removals');
else console.log(JSON.stringify({added:pairs(library).filter(x=>!pairs(saved).includes(x)),removed:pairs(saved).filter(x=>!pairs(library).includes(x))}));
console.log(JSON.stringify({catalogueMs,warmCatalogueMs,artists:Object.keys(library).length,albums:pairs(library).length,savedCatalogueMatches}));
// Read-only regression check for the reported Ray Charles / RATM mix-up.
for (const artist of ['Ray Charles', 'Rage Against The Machine']) {
 for (const [title,id] of Object.entries(library[artist] || {})) {
  const [identity]=await api.browse(id,true,true);
  require('node:assert/strict').equal(identity.artist,artist);
  require('node:assert/strict').equal(identity.title,title);
  const tracks=(await api.browse(id)).filter(x=>x.type==='item'&&x.url);
  require('node:assert/strict').ok(tracks.length>0);
  require('node:assert/strict').ok(tracks.every(x=>x.album===title),`${artist} / ${title}: track album mismatch`);
  console.log(JSON.stringify({verifiedArtist:artist,verifiedAlbum:title,id,tracks:tracks.length}));
 }
}
const artists=await api.browse('1$6');const artist=artists.find(x=>x.title==='MF Doom');const albums=await api.browse(artist.id);const originalAlbum=albums.find(x=>x.title==='Madvillainy');const album={id:library['MF Doom']['Madvillainy'],title:'Madvillainy'};const tracks=api.albumOrder((await api.browse(album.id)).filter(x=>x.type==='item'));console.log(JSON.stringify({artists:artists.length,artist:artist.title,albums:albums.length-1,album:album.title,tracks:tracks.length,first:tracks[0].title,last:tracks.at(-1).title,order:tracks.map(x=>x.track)},null,2));
const originalTracks=api.albumOrder((await api.browse(originalAlbum.id)).filter(x=>x.type==='item'));
require('node:assert/strict').deepEqual(tracks.map(x=>[x.title,x.url,x.track]),originalTracks.map(x=>[x.title,x.url,x.track]),'Flat album alias must resolve the same ordered tracks');
fs.writeFileSync(path.join(results, 'test-queue.xml'),api.queueXML(album,tracks));
const wakeTest = process.argv.includes('--wake-test');
const idleWakeTest = process.argv.includes('--idle-wake-test');
if(process.argv.includes('--play-test') || wakeTest || idleWakeTest){
const av=(action,args)=>api.soap(49152,'/upnp/control/rendertransport1','urn:schemas-upnp-org:service:AVTransport:1',action,args);
const q=(action,args)=>api.soap(49152,'/upnp/control/PlayQueue1','urn:schemas-wiimu-com:service:PlayQueue:1',action,args);
if(api.textOf(await av('GetTransportInfo',{InstanceID:0}),'CurrentTransportState')==='PLAYING')throw new Error('Amp is playing; skipping interruption.');
const original = api.textOf(await q('BrowseQueue', {QueueName:'CurrentQueue'}), 'QueueContext');
if (!original) throw new Error('Cannot snapshot current queue; refusing playback test.');
const command = async value => {
 const request = new Request(`https://${host}/httpapi.asp?command=${encodeURIComponent(value)}`);
 request.timeoutInterval = 6;
 request.allowInsecureRequest = true;
 return (await request.loadString()).trim();
};
let originalIdle;
let idleChanged = false;
let interrupted = false;
const interrupt = () => { interrupted = true; };
if(idleWakeTest){
 const settings=JSON.parse(await command('getPowerModeTime'));
 originalIdle=String(settings.idleInterval);
 if(!/^-?\d+$/.test(originalIdle))throw new Error('Cannot preserve original standby timer');
 fs.writeFileSync(path.join(results,'idle-wake-original.json'),JSON.stringify({settings,queue:original}));
 process.on('SIGINT',interrupt);
 process.on('SIGTERM',interrupt);
}
try{
 if(idleWakeTest){
   idleChanged=true;
   const response=await command('setPowerModeTime:'+JSON.stringify({idleInterval:'30'}));
   if(response!=='OK'&&JSON.parse(response).status!=='OK')throw new Error('Standby timer was rejected');
   const confirmed=JSON.parse(await command('getPowerModeTime'));
   if(String(confirmed.idleInterval)!=='30')throw new Error('Standby timer change was not confirmed');
   console.log('Temporary idle timer confirmed: 30 seconds. Leaving the amp untouched for 240 seconds.');
   for(let elapsed=0;elapsed<240;elapsed+=30){
     await new Promise(r=>setTimeout(r,30000));
     if(interrupted)throw new Error('Idle wake test interrupted; restoring settings');
     console.log(`Quiet idle period: ${elapsed+30}/240 seconds (no amp requests)`);
   }
 }
 console.log('Playing album with production function',await api.playAlbum(album));
 await new Promise(r=>setTimeout(r,4000));
 const first=await av('GetPositionInfo',{InstanceID:0}); console.log('First track',api.textOf(first,'TrackMetaData').match(/<dc:title>(.*?)<\/dc:title>/)?.[1], 'state',api.textOf(await av('GetTransportInfo',{InstanceID:0}),'CurrentTransportState'),'duration',api.textOf(first,'TrackDuration'));
 const mode=api.textOf(await av('GetTransportSettings',{InstanceID:0}),'PlayMode');
 console.log('Mode',mode);
 if(mode!=='NORMAL')throw new Error('Sequential playback was not confirmed');
 if(wakeTest || idleWakeTest){
   const state=api.textOf(await av('GetTransportInfo',{InstanceID:0}),'CurrentTransportState');
   if(state!=='PLAYING')throw new Error(`Expected PLAYING, got ${state}`);
   const initial=api.textOf(first,'RelTime');
   await new Promise(r=>setTimeout(r,2000));
   const later=api.textOf(await av('GetPositionInfo',{InstanceID:0}),'RelTime');
   const seconds=value=>/^\d+:\d{2}:\d{2}$/.test(value)?value.split(':').reduce((sum,part)=>sum*60+Number(part),0):NaN;
   if(!(seconds(later)>seconds(initial)))throw new Error('Playback position did not advance');
   console.log(`Album-start test passed: PLAYING, NORMAL, position advanced ${initial} -> ${later}.`);
   if(idleWakeTest)fs.writeFileSync(path.join(results,'idle-wake-passed.json'),JSON.stringify({date:new Date().toISOString(),quietSeconds:240,temporaryIdleSeconds:30,state,mode,initial,later}));
   return;
 }
 await q('PlayQueueWithIndex',{QueueName:'USB Album Picker',Index:tracks.length});
 await new Promise(r=>setTimeout(r,4000));
 let pos=await av('GetPositionInfo',{InstanceID:0});let duration=api.textOf(pos,'TrackDuration'); console.log('Last track',api.textOf(pos,'TrackMetaData').match(/<dc:title>(.*?)<\/dc:title>/)?.[1],'state',api.textOf(await av('GetTransportInfo',{InstanceID:0}),'CurrentTransportState'),'duration',duration);fs.writeFileSync(path.join(results, 'last-position.xml'),JSON.stringify(pos));
 let [h,m,s]=duration.split(':').map(Number);let end=h*3600+m*60+s-2;if(!(end>0))throw new Error('No duration');let fmt=n=>[Math.floor(n/3600),Math.floor(n%3600/60),Math.floor(n%60)].map(x=>String(x).padStart(2,'0')).join(':');
 await av('Seek',{InstanceID:0,Unit:'REL_TIME',Target:fmt(end)});
 await new Promise(r=>setTimeout(r,6500));
 const state=api.textOf(await av('GetTransportInfo',{InstanceID:0}),'CurrentTransportState');console.log('After album ended',state);if(state!=='STOPPED')throw new Error('End-of-album stop failed.');
 fs.writeFileSync(path.join(results, 'playback-test-passed.txt'),'Production picker queued '+tracks.length+' tracks; NORMAL mode; stopped at the end.\n');
}finally{
 try {
   try { await av('Stop',{InstanceID:0});await q('CreateQueue',{QueueContext:original});await new Promise(r=>setTimeout(r,500)); }
   finally { await av('Stop',{InstanceID:0}); }
   await av('SetPlayMode',{InstanceID:0,NewPlayMode:'NORMAL'});
 } finally {
   if(idleChanged){
     await command('setPowerModeTime:'+JSON.stringify({idleInterval:originalIdle}));
     const restored=JSON.parse(await command('getPowerModeTime'));
     if(String(restored.idleInterval)!==originalIdle)throw new Error('Original standby timer was not restored');
     console.log(`Original idle timer restored: ${originalIdle} seconds`);
   }
   if(idleWakeTest){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}
 }
}
}
})().catch(e=>{console.error(e);process.exitCode=1;});
