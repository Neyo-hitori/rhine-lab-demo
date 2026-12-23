'use strict';
const $=s=>document.querySelector(s);
const storage={get(k){try{return localStorage.getItem(k)}catch{return null}},set(k,v){try{localStorage.setItem(k,v)}catch{}},remove(k){try{localStorage.removeItem(k)}catch{}}};
const makeToken=()=>Array.from(globalThis.crypto.getRandomValues(new Uint8Array(24)),n=>n.toString(16).padStart(2,'0')).join('');
let token, myId, roomCode='', roomAction='join';
try { token=sessionStorage.getItem('rhine-room-token'); } catch {}
let socket=null,state=null,lastOutcome=null,lastRound=null,confirmAction=null,clockBase=0,clockAt=0,retry=null,toastTimeout=null,alertTimeout=null,lastFinished=false,joining=false;
const noteStorage={get(k){try{return sessionStorage.getItem(k)}catch{return null}},set(k,v){try{sessionStorage.setItem(k,v)}catch{}},remove(k){try{sessionStorage.removeItem(k)}catch{}}};
const notes=$('#private-notes');
notes.value=noteStorage.get('rhine-private-notes')||'';
notes.addEventListener('input',()=>noteStorage.set('rhine-private-notes',notes.value));
function clearNotes(){notes.value='';noteStorage.remove('rhine-private-notes')}
$('#clear-notes').onclick=clearNotes;
function syncNotes(roundId){if(noteStorage.get('rhine-notes-round')!==roundId){clearNotes();noteStorage.set('rhine-notes-round',roundId)}}
function toast(message){clearTimeout(toastTimeout);$('#toast').textContent=message;$('#toast').classList.remove('hidden');toastTimeout=setTimeout(()=>$('#toast').classList.add('hidden'),4000)}
function esc(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function fmt(seconds){const n=Math.max(0,Math.floor(seconds));return `${String(Math.floor(n/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`}
function send(msg){if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify(msg));else toast('连接暂时中断，正在尝试重新接入。')}
function connect(name,reconnect=false){
  clearTimeout(retry);joining=true;
  const ws=new WebSocket(`${location.protocol==='https:'?'wss':'ws'}://${location.host}/ws`);socket=ws;
  $('#login-form button').disabled=true;
  let admitted=false, enterAt=0;
  ws.onopen=()=>ws.send(JSON.stringify({action:roomAction,room:roomCode,token,name}));
  ws.onmessage=e=>{
    if(socket!==ws)return;
    const message=JSON.parse(e.data);
    if(message.type==='error'){joining=false;socket=null;ws.close();showLogin();toast(message.message);return}
    if(message.type==='notice'){
      if(notePending!==undefined) finishNoteSave(message.message);
      else if(poolPending) finishPoolSave(message.message);
      else toast(message.message);
      return;
    }
    if(message.type!=='state')return;
    state=message;
    myId=message.me;
    roomCode=message.room;
    roomAction='join';
    storage.set('rhine-seat:'+roomCode,token);
    try {
      sessionStorage.setItem('rhine-room-token',token);
      sessionStorage.setItem('rhine-room-code',roomCode);
      sessionStorage.setItem('rhine-seat:'+roomCode,token);
    } catch {}
    if(!admitted && !reconnect){playAlert('entry');enterAt=Date.now()+2800;}
    admitted=true;
    clearTimeout(ws.enterTimer);
    ws.enterTimer=setTimeout(()=>{
      if(socket!==ws)return;
      joining=false;
      $('#login').classList.add('hidden');$('#exit-screen').classList.add('hidden');$('#lobby').classList.remove('hidden');$('#notebook').classList.remove('hidden');
      render();
    },Math.max(0,enterAt-Date.now()));
  };
  ws.onclose=e=>{
    if(socket!==ws)return;
    clearTimeout(ws.enterTimer);
    if(poolPending) finishPoolSave('连接中断，请重新确认名单后再保存。');
    $('#login-form button').disabled=false;
    if(e.code===4003){
      socket=null;state=null;joining=false;
      showLogin();
      toast('你已被房主移出，3 分钟后可重新加入。');
      return;
    }
    if(e.code===4001){socket=null;state=null;showLogin();toast('此代号已在另一个标签页接入。');return}
    if(!admitted && !reconnect){joining=false;showLogin();toast('连接未建立，请重试。');return}
    $('#online-count').textContent='正在重连…';toast('连接中断，正在重新接入。');
    retry=setTimeout(()=>connect(name,true),2500);
  };
}
function showLogin(){
  if($('#confirm-dialog').open)$('#confirm-dialog').close();
  if($('#pool-dialog').open)$('#pool-dialog').close();
  if($('#room-note-dialog').open)$('#room-note-dialog').close();
  try {sessionStorage.removeItem('rhine-room-code');} catch {}
  $('#room-access').classList.remove('hidden');$('#callsign').classList.add('hidden');
  $('#identity-alert').classList.add('hidden');$('#lobby').classList.add('hidden');$('#notebook').classList.add('hidden');$('#login').classList.remove('hidden');$('#login-form button').disabled=false;
}
function chooseRoom(action, code=''){
  roomAction=action;
  roomCode=code;
  token=null;
  if(action==='join'){
    try {token=sessionStorage.getItem('rhine-seat:'+code)} catch {}
    token ||= storage.get('rhine-seat:'+code);
  }
  token ||= makeToken();
  $('#room-access').classList.add('hidden');
  $('#callsign').classList.remove('hidden');
  $('#player-name').focus();
}
$('#create').onclick=()=>chooseRoom('create');
$('#join').onsubmit=event=>{
  event.preventDefault();
  const code=$('#room-code').value.trim().toUpperCase();
  if(!/^RL-[A-Z2-9]{4}$/.test(code)){
    $('#demo-feedback').textContent='请输入许可 ID，例如 RL-7K2M。';
    return;
  }
  $('#demo-feedback').textContent='';
  chooseRoom('join',code);
};
$('#back-room').onclick=showLogin;
$('#player-name').value=storage.get('rhine-player-name')||'';
$('#login-form').addEventListener('submit',e=>{e.preventDefault();const name=$('#player-name').value.trim();if(!name||joining)return;storage.set('rhine-player-name',name);connect(name)});
function render(){
  if(!state)return;
  const own=state.players.find(p=>p.id===myId);
  if(lastRound!==state.round_id){
    lastRound=state.round_id;
    lastOutcome=null;
    lastFinished=false;
    syncNotes(state.round_id);
    $('#guess-name').value='';
  }
  const outcome=own?.spectator?null:own?.solved?'accept':own?.surrendered?'wrong':null;
  const newOutcome=outcome && outcome!==lastOutcome;
  const justFinished=state.finished && !lastFinished;
  lastOutcome=outcome;
  lastFinished=state.finished;
  if(newOutcome) playAlert(outcome, own.operator);
  if(justFinished){
    const finishedRound=state.round_id;
    setTimeout(()=>{
      if(state?.round_id!==finishedRound || !state.finished)return;
      const first=state.board[0];
      $('#round-end-summary').textContent=first?.solved
        ? `第一名 ${first.name} · ${first.title} · 总罚时 ${fmt(first.penalty)}`
        : '本轮无人猜对。';
      const banner=$('#finish-banner');
      banner.classList.add('hidden');
      void banner.offsetWidth;
      banner.classList.remove('hidden');
      setTimeout(()=>banner.classList.add('hidden'),2500);
    },newOutcome?2800:0);
  }
  $('#notebook').classList.toggle('hidden',!state.started);
  $('#investigation-dock').classList.toggle('hidden',!state.started);
  $('#match-room-note-text').textContent=state.note||'尚无备注。';
  syncRoomNote();
  if(!state.started){
    $('#surrender-button').classList.add('hidden');
    $('#notebook').open=false;
    $('#finish-banner').classList.add('hidden');
  }
  $('#copy-room').textContent=state.room;
  $('#copy-room').disabled=state.started;
  clockBase=state.elapsed;clockAt=Date.now();
  $('#online-count').textContent=`在线 ${state.players.filter(p=>p.connected).length} 人`;
  $('#waiting').classList.toggle('hidden',state.started);$('#game').classList.toggle('hidden',!state.started);
  if(state.started)renderGame(own);else renderWaiting(own);
  syncPoolDialog();
}
function renderWaiting(own){
  $('#seats').innerHTML=state.players.map((p,i)=>`<div class="seat ${p.ready?'ready':''}"><span class="seat-index">${p.ready?'READY':'SUBJECT'} / ${String(i+1).padStart(2,'0')}</span><b>${esc(p.name)}${p.id===myId?' · 我':''}</b><small>${p.ready?'已准备 ✓':'等待准备'}${p.id===state.host_id?' · 房主':''}</small>${state.host_id===myId && p.id!==myId?`<button class="seat-kick text-button" data-seat="${esc(p.id)}">移出房间</button>`:''}</div>`).join('');
  $('#waiting-description').textContent=`${state.players.length} 位识别员已接入 · ${state.players.filter(p=>p.ready).length} 位已准备 · 至少两人，全员准备后由房主开始`;
  const button=$('#ready-button');
  const startMode=state.host_id===myId && own?.ready;
  button.disabled=!own || (startMode && !state.can_start);
  $('#cancel-ready').classList.toggle('hidden',!startMode);
  $('#ready-button span').textContent=startMode?'开始游戏':own?.ready?'取消准备':'准备';
  $('#ready-button small').textContent=startMode?'START IDENTIFICATION':'READY FOR IDENTIFICATION';
}
$('#seats').onclick=event=>{
  const button=event.target.closest('.seat-kick');
  if(!button || !state || state.started || state.host_id!==myId)return;
  const target=state.players.find(player=>player.id===button.dataset.seat);
  if(!target || target.id===myId)return;
  const room=state.room;
  confirm('移出 '+target.name+'？','该成员 3 分钟内不能凭原席位重新加入，剩余成员需重新准备。',()=>{
    if(state?.room===room && !state.started && state.host_id===myId)send({action:'kick',target:target.id});
  },'确认移出');
};
function renderGame(own){
  const others=state.players.filter(p=>p.id!==myId),n=state.players.length;
  $('#table').classList.toggle('crowded',n>4);
  $('#nodes').innerHTML=state.players.map(p=>{
    const me=p.id===myId;let x=50,y=83;
    if(!me){const ix=others.findIndex(q=>q.id===p.id),angle=(90+360*(ix+1)/n)*Math.PI/180;x=50+37*Math.cos(angle);y=47+35*Math.sin(angle)}
    return `<div class="node ${me?'me':''} ${state.turn_id===p.id?'active':''}" style="left:${x}%;top:${y}%"><strong>${me?'我':esc(p.name)}</strong><span class="${me?(p.operator?'my-identity':'my-question'):''}">${esc(p.operator||'?')}</span>${me?(p.solved?'<small class="node-status">ACCEPTED</small>':p.surrendered?'<small class="node-status">DNF / 已放弃</small>':''):p.operator?`<a class="archive-link" href="https://prts.wiki/w/${encodeURIComponent(p.operator)}#干员档案" target="_blank" rel="noopener noreferrer">档案 ↗</a>`:'<small>旁观</small>'}${!p.connected?'<small class="node-status">已断线</small>':''}</div>`;
  }).join('');
  const turn=state.players.find(p=>p.id===state.turn_id),done=Boolean(own?.solved||own?.surrendered);
  $('#turn-label').textContent=state.finished?'识别结束':turn?`当前提问：${turn.id===myId?'我':turn.name}`:'等待识别员重新接入';
  $('#next-turn').classList.toggle('hidden',state.finished||state.turn_id!==myId);
  $('#guess-name').disabled=done||state.finished;$('#guess-submit').disabled=done||state.finished;
  $('#guess-form').classList.toggle('hidden',done||state.finished);
  $('#surrender-button').classList.toggle('hidden',done||state.finished);
  $('#self-status').textContent=own?.solved?`身份已确认 · ${own.operator} · 成绩已锁定`:own?.spectator?'正在旁观，可参加下一局':own?.surrendered?`已放弃 · ${own.operator} · 可以继续旁观`:'本人身份未确认 · 输入名称或近音词搜索';
  $('#round-result').classList.toggle('hidden',!state.finished);$('#rank-mode').textContent=state.finished?'FINAL':'LIVE';
  updateClock();renderBoard();renderTotalBoard();renderEvents();
}
function updateClock(){if(!state?.started)return;$('#timer').textContent=fmt(clockBase+(state.finished?0:(Date.now()-clockAt)/1000))}
setInterval(updateClock,500);
function renderBoard(){
  const container=$('#rank-rows'),previous=new Map([...container.querySelectorAll('[data-player]')].map(el=>[el.dataset.player,el.getBoundingClientRect().top]));
  container.innerHTML='<div class="rank-row head"><span>名次</span><span>识别员</span><span>状态</span><span>总罚时</span><span>WA</span></div>';
  state.board.forEach((p,i)=>{const el=document.createElement('div');el.className=`rank-row ${i===0?'first':''}`;el.dataset.player=p.id;el.innerHTML=`<span class="rank-position"><small>${String(i+1).padStart(2,'0')}</small><b>${p.title}</b></span><strong title="${esc(p.name)}">${esc(p.name)}${p.id===myId?' · 我':''}</strong><span class="status ${p.solved?'ac':p.surrendered?'dnf':'pending'}">${p.solved?'AC':p.surrendered?'DNF':'未完成'}</span><span class="rank-time">${p.penalty===null?'—':fmt(p.penalty)}</span><span>${p.wa}</span>`;container.append(el)});
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches)container.querySelectorAll('[data-player]').forEach(el=>{const before=previous.get(el.dataset.player);if(before!==undefined){const dy=before-el.getBoundingClientRect().top;if(dy)el.animate([{transform:`translateY(${dy}px)`},{transform:'translateY(0)'}],{duration:500,easing:'cubic-bezier(.2,.8,.2,1)'})}});
}
function renderEvents(){ $('#event-log').innerHTML=state.events.slice().reverse().map(e=>`<div class="event"><b>${esc(e.time)}</b><span>${e.kind==='guess'?`${esc(e.text)} 提交「${esc(e.guess)}」<strong class="${e.result==='AC'?'ac':'wa'}">${e.result}</strong>`:esc(e.text)}</span></div>`).join('')||'<div class="event">等待第一份识别提交。</div>' }
function playAlert(kind, operator=''){
  clearTimeout(alertTimeout);
  const alert=$('#identity-alert');
  alert.classList.add('hidden');
  alert.classList.toggle('accepted',kind==='accept');
  alert.dataset.kind=kind;
  $('#identity-alert .alert-triangle span').textContent=kind==='accept'?'✓':'!';
  $('#identity-alert strong').textContent=kind==='entry'?'姓名信息错误':kind==='accept'?'身份验证通过':'已放弃调查';
  $('#identity-alert b').textContent=kind==='entry'?'WHO ARE YOU?':kind==='accept'?'Accept':'Wrong';
  $('#identity-alert small').textContent=kind==='entry'?'IDENTITY VERIFICATION FAILED':operator;
  void alert.offsetWidth;
  alert.classList.remove('hidden');
  alertTimeout=setTimeout(()=>alert.classList.add('hidden'),2800);
}
function confirm(title,message,action,label='确认'){confirmAction=action;$('#confirm-title').textContent=title;$('#confirm-message').textContent=message;$('#confirm-action span').textContent=label;$('#confirm-dialog').showModal()}
document.querySelectorAll('[data-close]').forEach(el=>el.onclick=()=>document.getElementById(el.dataset.close).close());
$('#confirm-action').onclick=()=>{$('#confirm-dialog').close();confirmAction?.();confirmAction=null};
$('#surrender-button').onclick=()=>confirm('放弃本局识别？','确认后会显示你的干员身份，本局记为 DNF，不能继续猜测；你仍可旁观其他玩家。',()=>send({action:'surrender'}),'确认放弃');
$('#restart-button').onclick=()=>send({action:'restart'});
$('#ready-button').onclick=()=>{
  const ready=state?.players.find(p=>p.id===myId)?.ready;
  if(state?.host_id===myId && ready){send({action:'start'});return}
  const button=$('#ready-button');
  button.classList.remove('ready-flash');
  void button.offsetWidth;
  if(state?.host_id===myId)button.classList.add('ready-flash');
  send({action:'ready',value:!ready});
};
$('#cancel-ready').onclick=()=>send({action:'ready',value:false});
$('#next-turn').onclick=()=>send({action:'next'});
$('#guess-form').addEventListener('submit',e=>{e.preventDefault();const name=$('#guess-name').value.trim();if(name){send({action:'guess',name});$('#guess-name').value=''}});
$('#changelog-open').onclick=()=>$('#changelog').showModal();
$('#rules-open').onclick=()=>$('#rules').showModal();

$('#copy-room').onclick=async()=>{
  const code=state?.room;
  if(!code)return;
  try {
    if(navigator.clipboard?.writeText) await navigator.clipboard.writeText(code);
    else {
      const input=document.createElement('textarea');
      input.value=code;
      input.style.position='fixed';
      input.style.opacity='0';
      document.body.append(input);
      input.select();
      try {if(!document.execCommand('copy'))throw new Error('copy failed')}
      finally {input.remove()}
    }
    toast('已复制工程部编号 '+code);
  }catch{toast('请手动复制工程部编号 '+code)}
};
$('#login-exit').onclick=()=>{$('#login').classList.add('hidden');$('#exit-screen').classList.remove('hidden')};
$('#exit-return').onclick=()=>{$('#exit-screen').classList.add('hidden');showLogin()};
$('#game-exit').onclick=()=>confirm('退出当前识别？',state?.started && !state.finished
  ?'进行中的对局可暂离。90 秒内用同一浏览器重新输入房号可继续。'
  :'退出准备大厅。房间清空后，重新创建将使用默认设置。',()=>{
  clearTimeout(retry);
  const ws=socket;
  const inProgress=state?.started && !state.finished;
  socket=null;
  if(ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify({action:inProgress?'away':'leave'}));
  setTimeout(()=>ws?.close(),300);
  state=null;lastOutcome=null;lastRound=null;joining=false;myId=null;token=null;
  if(!inProgress)clearNotes();
  showLogin();
},'确认退出');


const guessInput = $('#guess-name');
const suggestions = $('#guess-suggestions');
let suggestionTimer;

function hideSuggestions(){
  clearTimeout(suggestionTimer);
  suggestions.classList.add('hidden');
  suggestions.replaceChildren();
  $('#search-feedback').classList.add('hidden');
}

guessInput.addEventListener('input',()=>{
  hideSuggestions();
  const query=guessInput.value.trim();
  if(!query)return;
  suggestionTimer=setTimeout(async()=>{
    try{
      const response=await fetch('/suggestions?'+new URLSearchParams({q:query}));
      if(!response.ok)return;
      const names=await response.json();
      if(guessInput.value.trim()!==query || guessInput.disabled)return;
      for(const name of names){
        const option=document.createElement('button');
        option.type='button';
        option.textContent=name;
        option.onclick=()=>{guessInput.value=name;hideSuggestions();guessInput.focus()};
        suggestions.append(option);
      }
      suggestions.classList.toggle('hidden',!names.length);
      const feedback=$('#search-feedback');
      feedback.textContent=names.length?'':'未找到匹配干员';
      feedback.classList.toggle('hidden',Boolean(names.length));
    }catch{
      // Manual guess submission remains available during a search failure.
    }
  },180);
});

$('#guess-form').addEventListener('submit',hideSuggestions);
guessInput.addEventListener('keydown',event=>{
  if(event.key==='Escape')hideSuggestions();
});


try { roomCode=sessionStorage.getItem('rhine-room-code')||''; } catch {}
if(roomCode && token && $('#player-name').value.trim()) connect($('#player-name').value,true);


let operatorCatalog, poolDraft, poolEditable, poolSource, poolScope, poolPending, poolSaveTimer;
const poolDialog=$('#pool-dialog');

function finishPoolSave(error){
  clearTimeout(poolSaveTimer);
  poolPending=null;
  const button=$('#save-pool');
  button.disabled=false;
  button.textContent='确定修改';
  if(error){$('#pool-feedback').textContent=error;return}
  poolDialog.close();
  toast('干员池已确认');
}

$('#close-pool').onsubmit=event=>{if(poolPending)event.preventDefault()};
poolDialog.addEventListener('cancel',event=>{
  if(poolPending)event.preventDefault();
});

function syncPoolDialog(){
  if(!poolDialog.open)return;
  if(!state || state.started || poolScope!==state.room){
    if(poolPending)finishPoolSave('房间状态已变更，请重新打开干员池。');
    poolDialog.close();
    return;
  }
  if(poolPending){
    if(state.pool.length===poolPending.size && state.pool.every(name=>poolPending.has(name))){
      finishPoolSave();
      return;
    }
    if(state.host_id!==myId)finishPoolSave('房主已变更，当前名单只读。');
    else return;
  }
  const editable=state.host_id===myId;
  if(editable===poolEditable && JSON.stringify(state.pool)===poolSource)return;
  poolEditable=editable;
  poolSource=JSON.stringify(state.pool);
  poolDraft=new Set(state.pool);
  $('#pool-role').textContent=editable?'房主可编辑，保存改动后全员重新准备。':'仅房主可编辑，你可以查看当前名单。';
  $('#save-pool').classList.toggle('hidden',!editable);
  renderPool();
}

function renderPool(){
  const query=$('#pool-search').value.trim().toLowerCase();
  const rows=$('#pool-rows');
  rows.replaceChildren();
  for(const [region, groups] of Object.entries(operatorCatalog)){
    const visible=groups.filter(group=>group.some(name=>name.toLowerCase().includes(query)));
    if(!visible.length)continue;
    const row=document.createElement('tr');
    const title=document.createElement('th');title.scope='row';title.textContent=region;
    const cell=document.createElement('td');
    const options=document.createElement('div');options.className='pool-options';
    for(const group of visible){
      const family=document.createElement('div');
      family.className=group.length>1?'pool-family variants':'pool-family';
      const selected=group.find(name=>poolDraft.has(name));
      for(const name of group){
        const label=document.createElement('label'),input=document.createElement('input');
        input.type='checkbox';input.checked=poolDraft.has(name);
        input.disabled=!poolEditable || Boolean(selected && selected!==name);
        if(selected && selected!==name)label.title='先取消 '+selected;
        input.onchange=()=>{
          if(poolPending){input.checked=poolDraft.has(name);return}
          if((input.checked && poolDraft.size>=150) || (!input.checked && poolDraft.size<=50)){
            input.checked=poolDraft.has(name);
            $('#pool-feedback').textContent='干员池须保持在 50～150 位。';
            return;
          }
          if(input.checked)poolDraft.add(name);else poolDraft.delete(name);
          $('#pool-feedback').textContent='';
          $('#pool-count').textContent='已选 '+poolDraft.size+' / 150';
          for(const other of family.querySelectorAll('input')){
            other.disabled=!poolEditable || (input.checked && other!==input);
            other.parentElement.title=other.disabled && input.checked?'先取消 '+name:'';
          }
        };
        label.append(input,document.createTextNode(name));family.append(label);
      }
      options.append(family);
    }
    cell.append(options);row.append(title,cell);rows.append(row);
  }
  $('#pool-count').textContent='已选 '+poolDraft.size+' / 150';
}

$('#open-pool').onclick=async()=>{
  if(!state || state.started)return;
  const room=state.room;
  try{
    if(!operatorCatalog){
      const response=await fetch('/operator-catalog');
      if(!response.ok)throw new Error('catalog unavailable');
      operatorCatalog=await response.json();
    }
    if(state?.room!==room || state.started || poolDialog.open)return;
    poolScope=room;
    poolSource=null;
    $('#pool-search').value='';
    $('#pool-feedback').textContent='';
    poolDialog.showModal();
    syncPoolDialog();
  }catch{toast('干员目录暂时无法加载，请重试。')}
};
$('#pool-search').oninput=renderPool;
$('#save-pool').onclick=()=>{
  if(state?.host_id!==myId || state.started || !poolEditable || poolPending)return;
  if(socket?.readyState!==WebSocket.OPEN){
    $('#pool-feedback').textContent='连接未就绪，请重连后再试。';
    return;
  }
  poolPending=new Set(poolDraft);
  $('#save-pool').disabled=true;
  $('#save-pool').textContent='确认中…';
  $('#pool-feedback').textContent='';
  poolSaveTimer=setTimeout(()=>finishPoolSave('未收到确认，请核对名单后重试。'),5000);
  send({action:'set_pool',pool:[...poolPending]});
};


function selectBoard(total){
  $('#round-tab').setAttribute('aria-pressed',!total);
  $('#total-tab').setAttribute('aria-pressed',total);
  $('#rank-rows').classList.toggle('hidden',total);
  $('#total-board').classList.toggle('hidden',!total);
}
$('#round-tab').onclick=()=>selectBoard(false);
$('#total-tab').onclick=()=>selectBoard(true);

function renderTotalBoard(){
  const rows=state.total_board||[];
  $('#total-board').innerHTML=rows.length
    ? '<div class="rank-row head"><span>名次</span><span>识别员</span><span>AC 局数</span><span>累计罚时</span><span></span></div>'
      +rows.map((row,i)=>`<div class="rank-row"><b>${i+1}</b><strong>${esc(row.name)}</strong><span>${row.ac}</span><span class="rank-time">${fmt(row.penalty)}</span><span></span></div>`).join('')
    : '<p class="total-empty">本房间结算后显示累计成绩。</p>';
}

let notePending, noteTimer, noteEditable, noteSource;
const noteDialog=$('#room-note-dialog');
function finishNoteSave(message){
  clearTimeout(noteTimer);
  notePending=undefined;
  $('#save-room-note').disabled=false;
  $('#save-room-note').textContent='确认';
  if(message){toast(message);return}
  noteDialog.close();
  toast('本局备注已确认');
}
function syncRoomNote(){
  if(!noteDialog.open)return;
  if(!state || state.started){
    if(notePending!==undefined)finishNoteSave('房间状态已变更。');
    noteDialog.close();
    return;
  }
  if(notePending!==undefined){
    if(state.note===notePending){finishNoteSave();return}
    if(state.host_id!==myId)finishNoteSave('房主已变更。');
    else return;
  }
  const editable=state.host_id===myId;
  if(editable!==noteEditable || state.note!==noteSource){
    noteEditable=editable;
    noteSource=state.note;
    $('#room-note-input').value=noteSource||'';
  }
  $('#room-note-input').readOnly=!editable;
  $('#save-room-note').classList.toggle('hidden',!editable);
  $('#room-note-role').textContent=editable?'仅房主可编辑。确认后在本房间跨局保留。':'仅房主可编辑，你可以查看已确认的备注。';
}
$('#open-room-note').onclick=()=>{
  if(!state || state.started)return;
  noteSource=undefined;
  noteDialog.showModal();
  syncRoomNote();
};
$('#save-room-note').onclick=()=>{
  if(!state || state.started || state.host_id!==myId || notePending!==undefined)return;
  if(socket?.readyState!==WebSocket.OPEN){toast('连接未就绪，请重连后再试。');return}
  notePending=$('#room-note-input').value.trim();
  $('#save-room-note').disabled=true;
  $('#save-room-note').textContent='确认中…';
  noteTimer=setTimeout(()=>finishNoteSave('未收到服务器确认，请重试。'),5000);
  send({action:'set_note',note:notePending});
};
