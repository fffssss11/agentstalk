// Group-chat home view: bubbles, quote reply, @mention, read state, group info, controls and narrow layout.
'use strict';
const fs=require('fs'),os=require('os'),path=require('path'),assert=require('assert/strict');
const {spawn,spawnSync}=require('child_process');
const {chromium,python,launchOptions,waitForServer,stopServer}=require('./support.cjs');
const root=path.resolve(__dirname,'..'),data=fs.mkdtempSync(path.join(os.tmpdir(),'agents-talk-groupchat-'));
const env={...process.env,AGENTS_TALK_DATA:data,AGENTS_TALK_CONFIG:path.join(root,'config.example.json'),PYTHONUTF8:'1'};
const base='http://127.0.0.1:18775',shots=path.join(root,'.runtime');let server,browser;
function run(args){const r=spawnSync(python,args,{cwd:root,env,encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);}
function post(who,type,...args){return run(['hub.py','post','--session','main','--from',who,'--type',type,...args]);}
const state=async()=>(await fetch(base+'/api/state')).json();
(async()=>{try{
  const plan=post('claude','plan','--body','分工：Codex 实现入口，Reasonix 验收。\n完成后在群里同步。');
  post('claude','decision','--body','本轮先交付聊天视图，再补文档。');
  post('claude','task','--task','CHAT','--to','codex','--body','实现群聊视图');
  post('codex','claim','--task','CHAT','--body','开始实现');post('codex','done','--task','CHAT','--body','已完成，待验收');
  post('codex','say','--body','我这边好了 <b>不应渲染</b>');
  server=spawn(python,['hub.py','serve','--port','18775','--no-open'],{cwd:root,env,windowsHide:true,stdio:'pipe'});
  await waitForServer(server,base);browser=await chromium.launch(launchOptions);
  const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base);await page.waitForFunction(()=>!document.querySelector('#send-button').disabled);

  // Home view is the group chat: no screen wall, conversation plus group info.
  assert.equal(await page.locator('#app').getAttribute('data-view'),'chat');
  assert.equal(await page.locator('#stage').isVisible(),false);
  assert(await page.locator('#group-info').isVisible());
  assert((await page.locator('#gi-notice').textContent()).includes('本轮先交付聊天视图'),'the lead decision is the group notice');
  assert((await page.locator('#gi-todo').textContent()).includes('待验收'),'delivered work shows as awaiting review');
  assert((await page.locator('#gi-progress').textContent()).includes('0 / 1'));
  assert(await page.locator('#gi-members [data-gi-mention="codex"]').isVisible());
  assert(await page.locator('#chat-controls #pause-resume').isVisible(),'session controls are reachable from the chat view');

  // Bubbles: agent talk on the left, escaped text, protocol events stay compact rows.
  const codexBubble=page.locator('#messages .message.bubble-msg[data-sender="codex"]').last();
  assert(await codexBubble.isVisible());assert.equal(await codexBubble.locator('b').count(),0,'message text is escaped');
  assert.equal(await page.locator('#messages .message.bubble-msg.mine').count(),0);
  assert(await page.locator('#messages article[data-type="claim"]:not(.bubble-msg)').count()>0);

  // Quote reply on the plan, then send: reply_to is published and the quote renders.
  const planBubble=page.locator(`#messages .message[data-id="${plan.id}"]`);
  await planBubble.hover();await planBubble.locator('[data-msg-act="reply"]').click();
  assert((await page.locator('#reply-preview').textContent()).includes('分工'));
  await page.locator('#message-body').fill('收到分工，按这个推进');await page.locator('#send-button').click();
  await page.waitForFunction(()=>document.querySelector('#messages .message.mine .quote'));
  assert.equal(await page.locator('#reply-preview').isVisible(),false,'the quote clears after sending');
  let st=await state();const mine=st.messages.filter(m=>m.from==='human').at(-1);
  assert.equal(mine.reply_to,plan.id);
  await page.locator('#messages .message.mine .quote').click();
  await page.waitForFunction(id=>document.querySelector(`#messages .message[data-id="${id}"]`).classList.contains('flash'),plan.id);

  // Read state follows each listener's cursor.
  assert.equal((await page.locator('#messages .message.mine .read-state').textContent()).trim(),'未读');
  fs.mkdirSync(path.join(data,'.seen'),{recursive:true});fs.writeFileSync(path.join(data,'.seen','main.codex.txt'),String(mine._i));
  post('codex','say','--body','看到了');
  await page.waitForFunction(()=>document.querySelector('#messages .message.mine .read-state')?.textContent.includes('1 人已读'));

  // @mention picker: filter, keyboard pick, recipient follows.
  await page.locator('#message-body').fill('');await page.locator('#message-body').type('请 @Cod');
  await page.waitForSelector('#mention-pop:not([hidden]) [data-mention="codex"]');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#mention-pop').isVisible(),false);
  assert.equal(await page.locator('#message-body').inputValue(),'请 @Codex ');
  assert.equal(await page.locator('#recipient-select').inputValue(),'codex');
  await page.locator('#message-body').type('@');await page.waitForSelector('#mention-pop:not([hidden])');
  await page.keyboard.press('Escape');assert.equal(await page.locator('#mention-pop').isVisible(),false,'Escape closes only the picker');
  assert.equal(await page.locator('#message-body').inputValue(),'请 @Codex @');
  await page.locator('#message-body').fill('');
  await codexBubble.hover();await codexBubble.locator('[data-msg-act="mention"]').click();
  assert.equal(await page.locator('#message-body').inputValue(),'@Codex ');

  // Group info links into the task panel; 现场 still holds the window wall and its dock.
  await page.locator('#gi-todo [data-gi-task="CHAT"]').click();
  assert(await page.locator('#task-panel').isVisible());assert.equal(await page.locator('#app').getAttribute('data-view'),'chat');
  await page.locator('#conversation-nav').click();
  await page.screenshot({path:path.join(shots,'groupchat-desktop.png')});
  await page.locator('#live-open').click();
  assert(await page.locator('#stage').isVisible());assert(await page.locator('.dock #pause-resume').isVisible(),'controls return to the dock in 现场');
  await page.reload();await page.waitForFunction(()=>!document.querySelector('#send-button').disabled);
  assert.equal(await page.locator('#app').getAttribute('data-view'),'live','the chosen home view is remembered');
  await page.locator('#chat-open').click();
  await page.locator('#group-info-close').click();assert.equal(await page.locator('#group-info').isVisible(),false);
  await page.locator('#side-toggle').click();assert(await page.locator('#group-info').isVisible());

  // Narrow screens: the chat fills the column, no horizontal scroll, mobile tab 群聊 first.
  await page.setViewportSize({width:390,height:844});
  // The drawer closes on the media-query change and slides out; wait until it is off-canvas.
  await page.waitForFunction(()=>!document.querySelector('main').inert&&document.querySelector('#sidebar').getBoundingClientRect().right<=1,null,{timeout:5000});
  assert(await page.locator('#messages .message.bubble-msg').first().isVisible());
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal page scroll at 390px');
  assert.equal(await page.locator('#mobile-tabs [data-m="chat"]').getAttribute('aria-current'),'page');
  await page.screenshot({path:path.join(shots,'groupchat-mobile.png')});
  await page.locator('#mobile-tabs [data-m="live"]').click();assert(await page.locator('#stage').isVisible());
  await page.locator('#mobile-tabs [data-m="chat"]').click();assert(await page.locator('#message-body').isVisible());
  await page.setViewportSize({width:900,height:800});
  assert(await page.locator('#message-body').isVisible(),'tablet width keeps the chat column');
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));

  // Reconnect keeps the chat view and the draft.
  await page.locator('#message-body').fill('断线时的草稿');
  await stopServer(server);await page.waitForFunction(()=>document.querySelector('#connection-status').classList.contains('disconnected'));
  server=spawn(python,['hub.py','serve','--port','18775','--no-open'],{cwd:root,env,windowsHide:true,stdio:'pipe'});await waitForServer(server,base);
  await page.waitForFunction(()=>!document.querySelector('#connection-status').classList.contains('disconnected'),null,{timeout:20000});
  assert.equal(await page.locator('#message-body').inputValue(),'断线时的草稿');
  assert.equal(await page.locator('#app').getAttribute('data-view'),'chat');
  assert.deepEqual(errors,[]);
  console.log('PASS groupchat: home view, bubbles, quote reply, read state, @mention, group info, controls, view memory, narrow layout, reconnect');
}catch(e){console.error(e);process.exitCode=1;}finally{if(browser)await browser.close();await stopServer(server);fs.rmSync(data,{recursive:true,force:true});}})();
