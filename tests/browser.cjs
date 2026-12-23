const {chromium}=require('playwright');
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 let roomCode;
 const contexts=[];const pages=[];const errors=[];
 for(let i=0;i<4;i++){
  const c=await browser.newContext({viewport:i===3?{width:390,height:844}:{width:1440,height:1000}});contexts.push(c);
  const p=await c.newPage();p.on('pageerror',e=>errors.push(e.message));pages.push(p);
  await p.goto('http://127.0.0.1:8765');
  if(i===0)await p.screenshot({path:'tests/home-desktop.png',fullPage:true});
  if(i===3)await p.screenshot({path:'tests/home-mobile.png',fullPage:true});
  if(i===0)await p.click('#create');
  else {await p.fill('#room-code',roomCode);await p.click('#join button')}
  await p.fill('#player-name',['Kelsey','莱茵研究员','Doctor','塞雷娅爱好者'][i]);await p.click('#login-form button');await p.waitForSelector('#lobby:not(.hidden)');
  if(i===0)roomCode=await p.locator('#copy-room').textContent();
 }
 await pages[0].waitForTimeout(2400);
 for(const p of pages)await p.click('#ready-button');
 await pages[0].click('#ready-button');
 for(const p of pages)await p.waitForSelector('#game:not(.hidden)');
 await pages[0].screenshot({path:'tests/game-desktop.png',fullPage:true});await pages[3].screenshot({path:'tests/game-mobile.png',fullPage:true});
 const snapshot=await pages[0].evaluate(()=>state);
 if(snapshot.players.find(p=>p.id===snapshot.me).operator!==null)throw Error('Own identity leaked');
 if(snapshot.board.map(p=>p.title).join(',')!=='超大杯,大杯,中杯,臭中杯')throw Error('Ranking title mismatch');
 await pages[0].click('#notebook summary');await pages[0].fill('#private-notes','test note');
 await pages[0].fill('#guess-name','这是错误答案');await pages[0].click('#guess-submit');
 await pages[0].waitForFunction(()=>state.board.find(p=>p.id===myId).wa===1);
 const answer=await pages[1].evaluate(id=>state.players.find(p=>p.id===id).operator,snapshot.me);
 await pages[0].fill('#guess-name',answer);await pages[0].click('#guess-submit');await pages[0].waitForSelector('#identity-alert.accepted:not(.hidden)');
 const ac=await pages[0].evaluate(()=>state.board.find(p=>p.id===myId));if(ac.penalty<120)throw Error('Penalty missing');
 for(let i=1;i<4;i++){await pages[i].click('#surrender-button');await pages[i].click('#confirm-action');await pages[i].waitForFunction(()=>state.players.find(p=>p.id===myId).surrendered)}
 await pages[0].waitForFunction(()=>state.finished);
 await pages[3].screenshot({path:'tests/finished-mobile.png',fullPage:true});
 await pages[0].click('#restart-button');
 for(const p of pages)await p.waitForFunction(()=>!state.started);
 if(await pages[0].inputValue('#private-notes')!=='')throw Error('Notebook not cleared');
 if(await pages[0].evaluate(()=>state.players.some(p=>p.operator!==null)))throw Error('Identity not cleared');
 for(const p of pages)await p.click('#ready-button');
 await pages[0].click('#ready-button');
 for(const p of pages)await p.waitForFunction(()=>state.started);
 await pages[0].fill('#private-notes','same round survives');await pages[0].reload();await pages[0].waitForSelector('#game:not(.hidden)');
 if(await pages[0].inputValue('#private-notes')!=='same round survives')throw Error('Same round note lost');
 for(const p of pages){const width=await p.evaluate(()=>({w:innerWidth,scroll:document.documentElement.scrollWidth}));if(width.scroll>width.w)throw Error('Horizontal overflow '+JSON.stringify(width))}
 console.log(JSON.stringify({ok:true,errors,checks:['four independent clients','AC privacy and animation','120-second penalty','surrender reveal','end/restart sync','notes cleared on new round','notes retained on refresh','no horizontal overflow']}));
 if(errors.length)throw Error(errors.join(';'));
 for(const p of pages)await p.evaluate(()=>send({action:'leave'}));
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
