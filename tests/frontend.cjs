// Minimal DOM harness for state-dependent UI logic. Browser rendering is tested separately.
const vm=require('vm'),fs=require('fs'),assert=require('assert');
const elements=new Map(),saved=new Map();
function element(key){if(!elements.has(key)){const classes=new Set();elements.set(key,{value:'',textContent:'',innerHTML:'',disabled:false,open:false,dataset:{},className:'',style:{},classList:{add(k){classes.add(k)},remove(k){classes.delete(k)},toggle(k,v){v?classes.add(k):classes.delete(k)},contains(k){return classes.has(k)}},addEventListener(){},querySelectorAll(){return []},append(){},showModal(){this.open=true},close(){this.open=false}})}return elements.get(key)}
const context={console,document:{querySelector:element,querySelectorAll:()=>[],createElement:()=>element(Math.random()),getElementById:id=>element('#'+id)},localStorage:{getItem:k=>saved.get(k)||null,setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k)},setTimeout:()=>1,clearTimeout(){},setInterval(){},Date,Math,matchMedia:()=>({matches:true}),location:{protocol:'http:',host:'example.test',href:'http://example.test/'},navigator:{},WebSocket:{OPEN:1}};
context.sessionStorage=context.localStorage;
vm.createContext(context);vm.runInContext(fs.readFileSync('static/app.js','utf8'),context);
vm.runInContext(`
notes.value='old';storage.set('rhine-private-notes','old');storage.set('rhine-notes-round','round-a');
syncNotes('round-a');if(notes.value!=='old')throw Error('Same-round notes lost');
syncNotes('round-b');if(notes.value!=='')throw Error('New-round notes retained');
if(storage.get('rhine-private-notes'))throw Error('Storage not cleared');
state={round_id:'round-b',started:true,finished:false,elapsed:3,players:[{id:myId,name:'Me',operator:null,solved:false,surrendered:false,connected:true},{id:'other',name:'Other',operator:'陈',solved:false,surrendered:false,connected:true}],board:[],events:[],turn_id:myId};render();
if($('#guess-name').disabled)throw Error('Guess disabled early');
state.players[0].surrendered=true;state.players[0].operator='能天使';render();
if(!$('#guess-name').disabled)throw Error('Surrender allows guessing');
if(!$('#nodes').innerHTML.includes('能天使'))throw Error('Surrender identity not revealed');
if($('#nodes').innerHTML.includes('my-question'))throw Error('Question mark retained');
state.round_id='round-c';state.started=false;state.players.forEach(p=>{p.operator=null;p.surrendered=false;p.ready=false});render();
if(notes.value!=='')throw Error('Restart note reset failed');
`,context);
assert(element('#ready-button span').textContent==='准备');
console.log('PASS: room UI, note lifecycle, surrender controls/reveal, round reset');
vm.runInContext(`
state={room:'RL-TEST',host_id:myId,started:false,pool:['陈']};
poolScope=state.room;
poolEditable=true;
poolDraft=new Set(['赤刃明霄陈']);
poolDialog.open=true;
socket={readyState:WebSocket.OPEN,send(){}};
$('#save-pool').onclick();
syncPoolDialog();
if(!poolDialog.open || !poolPending)throw Error('Closed before server confirmation');
state.pool=['赤刃明霄陈'];
syncPoolDialog();
if(poolDialog.open || poolPending)throw Error('Saved pool not confirmed');
if(state.pool[0]!=='赤刃明霄陈')throw Error('Confirmed pool lost');
`,context);
console.log('PASS: pool stays open until server confirms edited roster');
