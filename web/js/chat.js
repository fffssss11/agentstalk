'use strict';
// Conversation: every board event is shown. "概要" keeps each to its gist; "详细" expands all.
const TASK_TYPES=new Set(['task','claim','progress','done','review','blocked','reassign','workflow']);
const TALK_TYPES=new Set(['say','plan','question','answer','decision']);
// Conversation turns render as group-chat bubbles; protocol events stay compact rows.
const BUBBLE_TYPES=new Set([...TALK_TYPES,'intervention']);
let replyTo=null;
let detailMode=readStorage('agents-talk.detail')==='full'?'full':'summary', chatFilter='all', intervene=false;
const openOverrides=new Map(), messageNodes=new Map();
let chatBaseline=null, newFlash=readStorage('agents-talk.flash')!=='off';

function messageKind(m) {
  // Protocol chatter (including the human's own setting changes) renders as compact event rows.
  if(SYSTEM_TYPES.has(m.type))return 'system';
  if(m.from==='human')return 'human';
  if(TASK_TYPES.has(m.type))return 'task';
  return 'talk';
}
function bodyHTML(text) {
  return String(text).split(/```/).map((part,i)=>{
    if(i%2===0) return part?`<span class="body-text">${esc(part)}</span>`:'';
    const newline=part.indexOf('\n'); const language=newline>=0?part.slice(0,newline):'';
    const code=newline>=0?part.slice(newline+1):part;
    return `<details class="code-block" open><summary>${esc(language||'代码')}<button type="button" class="copy-code">复制</button></summary><pre><code>${esc(code)}</code></pre></details>`;
  }).join('');
}
function mediaHTML(a) {
  const url='/media/'+encodeURIComponent(a.id);
  let view='';
  if(a.mime?.startsWith('image/')) view=`<img class="attachment-media" src="${url}" alt="${esc(a.name)}" loading="lazy">`;
  if(a.mime?.startsWith('video/')) view=`<video class="attachment-media" src="${url}" controls preload="metadata"></video>`;
  return `<div class="message-attachment">${view}<a class="attachment-link" href="${url}" download="${esc(a.name)}">${esc(a.name)}<small>${(a.size/1024).toFixed(1)} KB · 下载附件</small></a></div>`;
}
const firstLine=text=>String(text||'').replace(/```[\s\S]*?```/g,' [代码] ').replace(/\s+/g,' ').trim();
// One short line per event: who did what to which task, plus the most useful text.
function eventSummary(m) {
  const t=m.task?`<b class="mono">${esc(m.task)}</b>`:'';
  const to=m.to?.[0];
  const usageTotal=m.usage?(m.usage.input||0)+(m.usage.output||0):null;
  switch(m.type){
    case 'task':return {verb:`派发 ${t} → ${esc(name(to))}${m.reviewer?` · 验收 ${esc(name(m.reviewer))}`:''}${m.stage==='integration'?' · 整合':''}`,gist:m.summary||firstLine(m.body)};
    case 'claim':return {verb:`认领 ${t}`,gist:firstLine(m.body)};
    case 'progress':return {verb:`进展 ${t}`,gist:m.summary||firstLine(m.body)};
    case 'done':return {verb:`提交 ${t} 待审查`,gist:m.summary||m.result||firstLine(m.body)};
    case 'review':return {verb:`审查 ${t} · ${m.verdict==='pass'?'通过':'退回'}`,gist:m.summary||firstLine(m.body)};
    case 'blocked':return {verb:`受阻 ${t}`,gist:m.blockers||m.summary||firstLine(m.body)};
    case 'reassign':return {verb:`转交 ${t} → ${esc(name(to))}`,gist:firstLine(m.body)};
    case 'workflow':return {verb:`调整 ${t} 协作安排`,gist:firstLine(m.body)};
    case 'join':return {verb:'已接入',gist:firstLine(m.body)};
    case 'leave':return {verb:'退出读取',gist:firstLine(m.body)};
    case 'lock':return {verb:`占用 ${m.files?.length||0} 个文件${m.task?' · '+esc(m.task):''}`,gist:(m.files||[]).join('、')};
    case 'unlock':return {verb:`释放${m.files?.length?` ${m.files.length} 个`:'全部'}文件${m.task?' · '+esc(m.task):''}`,gist:(m.files||[]).join('、')};
    case 'idle':return {verb:'等待中',gist:firstLine(m.body)};
    case 'ack':return {verb:'已确认人工要求',gist:firstLine(m.body)};
    case 'usage':return {verb:`上报用量 ${usageTotal==null?'':fmt(usageTotal)+' tokens'}`,gist:m.usage?`${m.usage.provider} / ${m.usage.model}`:''};
    case 'capability':return {verb:`能力报告 · ${esc(kinds[m.kind]||m.kind||'')} ${esc(availability[m.availability]||m.availability||'')}`,gist:firstLine(m.body)};
    default:return {verb:'',gist:firstLine(m.body||m.summary||'')};
  }
}
function badgeFor(m) {
  const map={plan:['方案',''],decision:['定案','accent'],question:['提问',''],answer:['回答',''],intervention:['⚡ 优先干预','warn'],control:['人工控制','warn'],settings:['设置',''],instance:['实例设置',''],session:['新会话','']};
  const b=map[m.type];return b?`<span class="badge message-type ${b[1]}">${b[0]}</span>`:'';
}
function receiptTargets(m) {
  return ((m.to||['all']).includes('all')?Object.keys(state.agents):m.to).filter(a=>(state.session.participants||Object.keys(state.agents)).includes(a));
}
// ACKs may be outside the loaded window, so the server supplies receipts.
function ackedBy(m) {return state.receipts?.[m.id]||state.messages.filter(a=>a.type==='ack'&&a.reply_to===m.id).map(a=>a.from);}
function receiptsHTML(m) {
  if(!['intervention','control'].includes(m.type))return '';
  const acked=ackedBy(m);
  return `<div class="receipts">${receiptTargets(m).map(a=>`<span class="receipt ${acked.includes(a)?'ok':'wait'}">${avatar(a)}${esc(name(a))}${acked.includes(a)?' 已确认':' 待确认'}</span>`).join('')}</div>`;
}
function detailHTML(m) {
  const u=m.usage;
  const fields=[['结论',m.summary],['交付',m.result],['验证',m.verification],['遗留',m.blockers,'warn'],['整合方式',m.integration_plan],
    ...(u?[['用量',`输入 ${fmt(u.input)} · 输出 ${fmt(u.output)}${u.cached_input!=null?` · 缓存输入 ${fmt(u.cached_input)}`:''}${u.reasoning_output!=null?` · 推理输出 ${fmt(u.reasoning_output)}`:''}`],['来源',`${u.provider} / ${u.model} · ${u.source}`]]:[])].filter(r=>r[1]);
  const meta=[m.task?`任务 ${esc(m.task)}${m.verdict?' · '+esc(m.verdict==='pass'?'通过':m.verdict):''}`:'',m.reviewer&&m.type!=='task'?`验收 ${esc(name(m.reviewer))}`:'',m.depends_on?.length?`依赖 ${esc(m.depends_on.join('、'))}`:'',m.reply_to?`回复 <code>${esc(m.reply_to)}</code>`:'',`编号 <code>${esc(m.id)}</code>`].filter(Boolean);
  return `${m.body?`<div class="message-body">${bodyHTML(m.body)}</div>`:''}${fields.length?`<dl class="fields">${fields.map(([k,v,c])=>`<dt>${k}</dt><dd class="${c||''}">${esc(v)}</dd>`).join('')}</dl>`:''}${m.files?.length?'<div class="message-files">'+m.files.map(f=>`<span class="file-chip">${esc(f)}</span>`).join('')+'</div>':''}<div class="meta-row">${meta.join('<span aria-hidden="true">·</span>')}</div>`;
}
function messageSig(m) {return JSON.stringify([name(m.from),state.agents[m.from]?.model||'',(m.to||[]).map(instanceLabel),m.reply_to?quoteText(m.reply_to):'']);}
const isBubble=m=>BUBBLE_TYPES.has(m.type)&&messageKind(m)!=='system';
// Bubble preview keeps line breaks (unlike the one-line event gist) and folds code blocks.
const bubbleText=text=>String(text||'').replace(/```[\s\S]*?```/g,' [代码] ').replace(/\n{3,}/g,'\n\n').trim();
function findMessage(id) {return state.messages.find(m=>m.id===id);}
function quoteText(id) {const q=findMessage(id);return q?`${name(q.from)}：${firstLine(q.body||q.summary||'')}`:'引用的消息不在已加载范围';}
function quoteHTML(m) {return m.reply_to?`<button class="quote" type="button" data-jump="${esc(m.reply_to)}" title="跳到被引用的消息">${esc(quoteText(m.reply_to))}</button>`:'';}
// Display-only read state from each listener's cursor; interventions keep explicit ACK receipts.
function readersOf(m) {const cursors=state.read_cursors||{};return receiptTargets(m).filter(a=>a!==m.from&&cursors[a]>=m._i);}
function readStateHTML(m) {
  if(m.from!=='human'||m.type!=='say')return '';
  const targets=receiptTargets(m), readers=readersOf(m);
  if(!targets.length)return '';
  const text=readers.length>=targets.length?'全部已读':readers.length?`${readers.length} 人已读`:'未读';
  const title=targets.map(a=>name(a)+(readers.includes(a)?' 已读取':' 尚未读取')).join('，');
  return `<span class="read-state ${readers.length>=targets.length?'all':readers.length?'some':''}" title="${esc(title)}。依据成员读取游标，仅供参考。">${text}</span>`;
}
function bubbleHTML(m) {
  const instance=[state.agents[m.from]?.model||'',isExtraInstance(m.from)?m.from:''].filter(Boolean).join(' · ');
  const recipients=(m.to||['all']).filter(x=>x!=='all');
  const role=m.from!=='human'&&state.agents[m.from]?`<span class="role-tag" data-role="${esc(instanceRole(m.from))}">${esc(instanceRole(m.from))}</span>`:'';
  const actions=`<div class="bubble-actions" role="group" aria-label="消息操作"><button type="button" data-msg-act="reply" title="引用回复">${icon('message','xs')}<span>回复</span></button>${m.from!=='human'&&state.agents[m.from]?`<button type="button" data-msg-act="mention" title="@ ${esc(name(m.from))}"><span>@</span></button>`:''}<button type="button" data-msg-act="copy" title="复制文字">${icon('copy','xs')}<span>复制</span></button></div>`;
  return `<div class="bubble-row">${avatar(m.from,'md')}<div class="bubble-col"><div class="bubble-meta"><span class="message-author">${esc(name(m.from))}</span>${role}${instance?`<span class="message-instance" title="当前实例编号和模型标注；实际调用模型以 usage 来源为准">${esc(instance)}</span>`:''}${recipients.length?`<span class="message-recipient">→ ${esc(recipients.map(instanceLabel).join('、'))}</span>`:''}${badgeFor(m)}<span class="message-time" title="${esc(m.ts)}">${esc(clockTime(m.ts))}</span></div>${quoteHTML(m)}<div class="bubble"><button class="msg-line" type="button" aria-expanded="false" title="点击展开或收起"><span class="msg-gist">${esc(bubbleText(m.body))}</span></button><div class="msg-detail">${detailHTML(m)}</div></div>${m.attachments?.length?'<div class="message-attachments">'+m.attachments.map(mediaHTML).join('')+'</div>':''}${receiptsHTML(m)}${readStateHTML(m)}</div>${actions}</div>`;
}
function messageHTML(m) {
  if(isBubble(m))return bubbleHTML(m);
  const kind=messageKind(m), {verb,gist}=eventSummary(m);
  const instance=[state.agents[m.from]?.model?'标注 '+state.agents[m.from].model:'',isExtraInstance(m.from)?m.from:''].filter(Boolean).join(' · ');
  const recipients=(m.to||['all']).filter(x=>x!=='all');
  return `<button class="msg-line" type="button" aria-expanded="false">${avatar(m.from)}<span class="msg-head"><span class="message-author">${esc(name(m.from))}</span>${instance?`<span class="message-instance" title="当前实例编号和模型标注；实际调用模型以 usage 来源为准">${esc(instance)}</span>`:''}${recipients.length&&m.type!=='task'&&m.type!=='reassign'?`<span class="message-recipient">→ ${esc(recipients.map(instanceLabel).join('、'))}</span>`:m.from==='human'&&kind==='human'&&m.type!=='settings'?'<span class="message-recipient">→ 所有成员</span>':''}${badgeFor(m)}${verb?`<span class="msg-verb">${verb}</span>`:''}</span><span class="message-time" title="${esc(m.ts)}">${esc(clockTime(m.ts))}</span>${gist?`<span class="msg-gist">${esc(gist)}</span>`:''}</button>${receiptsHTML(m)}${m.attachments?.length?'<div class="message-attachments">'+m.attachments.map(mediaHTML).join('')+'</div>':''}<div class="msg-detail">${detailHTML(m)}</div>`;
}
function isOpen(m) {return openOverrides.has(m.id)?openOverrides.get(m.id):detailMode==='full';}
function matchesFilter(m) {
  const kind=messageKind(m);
  if(chatFilter==='talk'&&!(kind==='talk'))return false;
  if(chatFilter==='task'&&!TASK_TYPES.has(m.type))return false;
  if(chatFilter==='human'&&m.from!=='human')return false;
  const filter=$('agent-filter').value, search=$('search-input').value.toLocaleLowerCase();
  if(filter!=='all'&&m.from!==filter)return false;
  if(search&&![m.body,m.summary,m.result,m.task,name(m.from),types[m.type],...(m.files||[])].join(' ').toLocaleLowerCase().includes(search))return false;
  return true;
}
function renderMessages() {
  const scroll=$('message-scroll'), container=$('messages');
  const nearBottom=scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<90;
  const visible=state.messages.filter(matchesFilter);
  const filtered=chatFilter!=='all'||$('agent-filter').value!=='all'||!!$('search-input').value;
  $('clear-filters').hidden=!filtered;
  $('empty-conversation').hidden=state.total>0;
  $('no-results').hidden=visible.length>0||state.total===0;
  $('load-older').hidden=state.messages.length>=state.total||limit>=10000;
  container.dataset.detail=detailMode;
  const anchor=[...container.children].find(n=>n.getBoundingClientRect().bottom>scroll.getBoundingClientRect().top);
  const anchorTop=anchor?.getBoundingClientRect().top;
  const baseline=chatBaseline===null;chatBaseline??=new Set();
  const nextNodes=[];
  for(const m of visible) {
    let el=messageNodes.get(m.id);
    const sig=messageSig(m);
    if(!el||el.dataset.sig!==sig) {
      const kind=messageKind(m);
      const fresh=!el&&!baseline&&!chatBaseline.has(m.id);
      el=document.createElement('article');
      el.className=`message ${kind}${isBubble(m)?' bubble-msg':''}${m.from==='human'?' mine':''}${m.type==='intervention'||m.type==='control'?' intervention':''}${fresh&&newFlash?' fresh':''}`;
      el.dataset.id=m.id;el.dataset.sender=m.from;el.dataset.type=m.type;el.dataset.client=m.from==='human'?'human':clientId(m.from);el.dataset.sig=sig;
      el.innerHTML=messageHTML(m);
      messageNodes.set(m.id,el);
    } else if(['intervention','control'].includes(m.type)) {
      const receipts=el.querySelector('.receipts'), html=receiptsHTML(m);
      if(receipts&&receipts.outerHTML!==html)receipts.outerHTML=html;
    } else if(m.from==='human'&&m.type==='say') {
      // Read state changes without a new board event; patch it in place.
      const current=el.querySelector('.read-state'), html=readStateHTML(m);
      if(current&&current.outerHTML!==html)current.outerHTML=html;
      else if(!current&&html)el.querySelector('.bubble-col')?.insertAdjacentHTML('beforeend',html);
    }
    chatBaseline.add(m.id);
    const open=isOpen(m);
    if(el.dataset.open!==String(open)){el.dataset.open=String(open);el.querySelector('.msg-line').setAttribute('aria-expanded',String(open));}
    nextNodes.push(el);
  }
  // Keep unchanged nodes attached so a new message does not interrupt video playback.
  const wanted=new Set(nextNodes);
  for(const node of [...container.children]) if(!wanted.has(node)) node.remove();
  nextNodes.forEach((node,index)=>{const current=container.children[index];if(current!==node)container.insertBefore(node,current||null);});
  if(!nearBottom&&anchor?.isConnected) scroll.scrollTop+=anchor.getBoundingClientRect().top-anchorTop;
  const view=snapshot();
  if(nearBottom) requestAnimationFrame(()=>{if(!isCurrent(view))return;scroll.scrollTop=scroll.scrollHeight;$('jump-latest').hidden=true;});
  else if(visible.length&&!baseline) $('jump-latest').hidden=false;
  renderPinned();
}
function renderPinned() {
  // Newest human intervention still waiting for acknowledgements stays pinned on top.
  const pending=[...state.messages].reverse().find(m=>m.type==='intervention'&&receiptTargets(m).some(a=>!ackedBy(m).includes(a)));
  const box=$('pinned');
  if(!pending){if(box.innerHTML)box.innerHTML='';return;}
  const html=`<div class="pinned" data-pinned="${esc(pending.id)}"><div class="pinned-head">${icon('bolt','xs')}干预待确认</div><p>${esc(pending.body)}</p>${receiptsHTML(pending)}</div>`;
  if(box.innerHTML!==html)box.innerHTML=html;
}
function setDetailMode(mode,{persist=true}={}) {
  detailMode=mode;openOverrides.clear();if(persist)writeStorage('agents-talk.detail',mode);
  for(const b of $$('#detail-mode [data-detail], #pref-detail [data-detail]'))b.setAttribute('aria-pressed',String(b.dataset.detail===mode));
  if(state)renderMessages();
}
$('messages').addEventListener('click',async e=>{
  const copy=e.target.closest('.copy-code');
  if(copy){e.preventDefault();e.stopPropagation();const ok=await copyText(copy.closest('.code-block').querySelector('code').textContent);copy.textContent=ok?'已复制':'请手动复制';setTimeout(()=>copy.textContent='复制',2000);return;}
  const act=e.target.closest('[data-msg-act]');
  if(act){
    const m=findMessage(act.closest('.message').dataset.id);if(!m)return;
    if(act.dataset.msgAct==='reply')setReply(m);
    else if(act.dataset.msgAct==='mention')insertMention(m.from);
    else {const ok=await copyText(m.body||'');toast(ok?'已复制消息文字。':'复制失败，请手动选择文字。',!ok);}
    return;
  }
  const jump=e.target.closest('[data-jump]');if(jump){jumpToMessage(jump.dataset.jump);return;}
  const line=e.target.closest('.msg-line');if(!line)return;
  const article=line.closest('.message'), open=article.dataset.open!=='true';
  openOverrides.set(article.dataset.id,open);article.dataset.open=String(open);line.setAttribute('aria-expanded',String(open));
});
$('detail-mode').addEventListener('click',e=>{const b=e.target.closest('[data-detail]');if(b)setDetailMode(b.dataset.detail);});
$('chat-filters').addEventListener('click',e=>{
  const b=e.target.closest('[data-f]');if(!b)return;chatFilter=b.dataset.f;
  for(const c of $$('#chat-filters [data-f]'))c.setAttribute('aria-pressed',String(c===b));
  renderKey='';if(state)render();
});
$('search-toggle').onclick=()=>{
  const box=$('chat-search'), open=box.hidden;box.hidden=!open;$('search-toggle').setAttribute('aria-pressed',String(open));
  if(open)$('search-input').focus();
};
$('search-input').oninput=$('agent-filter').onchange=()=>{renderKey='';if(state)render();};
$('clear-filters').onclick=()=>{
  $('search-input').value='';$('agent-filter').value='all';chatFilter='all';
  for(const c of $$('#chat-filters [data-f]'))c.setAttribute('aria-pressed',String(c.dataset.f==='all'));
  renderKey='';render();
};
$('load-older').onclick=()=>{limit=Math.min(10000,limit+300);renderKey='';sync({fresh:true});};
$('jump-latest').onclick=()=>{$('message-scroll').scrollTop=$('message-scroll').scrollHeight;$('jump-latest').hidden=true;};
$('message-scroll').onscroll=()=>{const s=$('message-scroll');if(s.scrollHeight-s.scrollTop-s.clientHeight<90)$('jump-latest').hidden=true;};

function jumpToMessage(id) {
  const el=messageNodes.get(id);
  if(!el?.isConnected){toast('被引用的消息不在当前筛选或已加载范围内，可清除筛选或加载更早的消息。',true);return;}
  el.scrollIntoView({block:'center',behavior:reducedMotion()?'auto':'smooth'});
  el.classList.remove('flash');void el.offsetWidth;el.classList.add('flash');
}

// Quote reply: one pending quote per draft session, sent as reply_to on talk messages.
function setReply(m) {
  replyTo=m?{id:m.id,session:selected}:null;draft.requestKey=null;
  renderReply();if(m)focusComposer({});
}
function renderReply() {
  const live=replyTo&&replyTo.session===selected;
  $('reply-preview').hidden=!live;
  $('reply-preview-text').textContent=live?'引用 '+quoteText(replyTo.id):'';
}
$('reply-cancel').onclick=()=>{setReply(null);$('message-body').focus();};

// @mention: typing "@" offers participating members; picking one also sets the recipient.
let mentionIndex=0, mentionItems=[];
function mentionCandidates(query) {
  const members=(state?.session.participants||[]).filter(id=>state.agents[id]);
  const all=[{id:'all',label:'所有成员'},...members.map(id=>({id,label:name(id),hint:[instanceRole(id),state.agents[id].model].filter(Boolean).join(' · ')}))];
  const q=query.toLocaleLowerCase();
  // Prefix matches on the name or id rank before substring matches ("@Cod" → Codex before Claude Code).
  const rank=c=>{const l=c.label.toLocaleLowerCase(), id=c.id.toLocaleLowerCase();return !q||l.startsWith(q)||id.startsWith(q)?0:l.includes(q)||id.includes(q)?1:2;};
  return all.map(c=>[rank(c),c]).filter(([r])=>r<2).sort((a,b)=>a[0]-b[0]).map(([,c])=>c);
}
function mentionQuery() {
  const el=$('message-body'), before=el.value.slice(0,el.selectionStart);
  const hit=/(^|\s)@([^\s@]{0,24})$/.exec(before);
  return hit?{query:hit[2],start:before.length-hit[2].length-1}:null;
}
function closeMention() {$('mention-pop').hidden=true;mentionItems=[];$('message-body').removeAttribute('aria-activedescendant');}
function renderMention() {
  const q=mentionQuery();
  mentionItems=q?mentionCandidates(q.query):[];
  if(!mentionItems.length){closeMention();return;}
  mentionIndex=Math.min(mentionIndex,mentionItems.length-1);
  $('mention-pop').innerHTML=mentionItems.map((c,i)=>`<button type="button" role="option" id="mention-${i}" class="mention-item" data-mention="${esc(c.id)}" aria-selected="${i===mentionIndex}">${c.id==='all'?`<span class="avatar sm" aria-hidden="true">@</span>`:avatar(c.id,'sm')}<span class="mention-name">${esc(c.label)}</span>${c.hint?`<span class="mention-hint">${esc(c.hint)}</span>`:''}</button>`).join('');
  $('mention-pop').hidden=false;$('message-body').setAttribute('aria-activedescendant','mention-'+mentionIndex);
}
function pickMention(id) {
  const el=$('message-body'), q=mentionQuery();
  const label=id==='all'?'所有成员':name(id);
  if(q){el.value=el.value.slice(0,q.start)+'@'+label+' '+el.value.slice(el.selectionStart);const caret=q.start+label.length+2;el.setSelectionRange(caret,caret);}
  closeMention();
  if([...$('recipient-select').options].some(o=>o.value===id&&!o.disabled))$('recipient-select').value=id;
  saveDraft();draft.requestKey=null;autosizeComposer();updateComposer();el.focus();
}
function insertMention(id) {
  focusComposer({to:id});
  const el=$('message-body'), tag='@'+name(id)+' ';
  if(!el.value.includes(tag)){const at=el.selectionStart??el.value.length;el.value=el.value.slice(0,at)+(at&&!/\s$/.test(el.value.slice(0,at))?' ':'')+tag+el.value.slice(at);}
  saveDraft();draft.requestKey=null;autosizeComposer();
}
$('mention-pop').addEventListener('mousedown',e=>e.preventDefault());
$('mention-pop').addEventListener('click',e=>{const b=e.target.closest('[data-mention]');if(b)pickMention(b.dataset.mention);});
$('message-body').addEventListener('keydown',e=>{
  if($('mention-pop').hidden||e.isComposing||e.keyCode===229)return;
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();mentionIndex=(mentionIndex+(e.key==='ArrowDown'?1:mentionItems.length-1))%mentionItems.length;renderMention();}
  else if((e.key==='Enter'&&!e.ctrlKey&&!e.metaKey)||e.key==='Tab'){e.preventDefault();e.stopImmediatePropagation();pickMention(mentionItems[mentionIndex].id);}
  else if(e.key==='Escape'){e.preventDefault();closeMention();}
});
$('message-body').addEventListener('blur',()=>setTimeout(closeMention,120));
$('message-body').addEventListener('click',()=>{if(!$('mention-pop').hidden)renderMention();});

// Composer.
function updateComposer() {
  const ready=sessionReady(), busy=operations.has(selected);
  const ended=state?.session.status==='ended';
  const locked=!ready||busy||ended;
  $('instances-open').disabled=!ready||busy;
  for(const id of ['instance-name','instance-model','instance-role','instance-save','instance-new'])$(id).disabled=locked;
  $('instance-client').disabled=locked||!!editingInstance;
  $('send-button').disabled=locked;
  $('attach-button').disabled=$('file-input').disabled=$('snapshot-button').disabled=locked;
  $('message-body').disabled=busy||!selected||(ready&&ended);
  for(const id of ['mode-select','lead-select','shared-context','pause-resume','finish-session','confirm-finish','tab-message','tab-media','media-kind','media-recipient','recipient-select','intervene-toggle','intervene-open']) $(id).disabled=locked;
  $$('[data-participant]').forEach(el=>el.disabled=locked||el.dataset.participant===state?.session.lead);
  $('task-list').querySelectorAll('[data-reassign]').forEach(el=>el.disabled=locked||!!state?.session.migration_required);
  for(const id of ['skills-open','empty-guide','reader-reconnect','context-preview-open','export-format','session-menu']) $(id).disabled=!ready;
  $('new-session').disabled=$('create-session-submit').disabled=!ready||busy||creating;
  $('new-session-title').disabled=$('new-session-mode').disabled=creating;
  $('message-form').setAttribute('aria-busy',String(busy));
  $('message-form').classList.toggle('intervene',intervene&&!mediaTab);
  $('intervene-toggle').setAttribute('aria-pressed',String(intervene));
  $('send-label').textContent=busy?'正在发送…':mediaTab?'创建媒体任务':intervene?'发送干预':'发送';
  const cap=state?.agents[$('media-recipient').value]?.capabilities[$('media-kind').value];
  $('media-capability').textContent=availability[cap?.status||'unverified'];
  $('media-capability').className='badge '+(cap?.status==='available'?'ok':cap?.status==='unavailable'?'danger':'');
  let note=ended?'会话已结束，仍可查看与导出记录。':state?.session.status==='paused'?'协作暂停中，可以补充要求；恢复后成员才会继续工作。':mediaTab?'将创建待办任务。成员确认工具可用后才会认领，面板不会自行调用生成服务。':intervene?'成员下次读取时收到并需要明确确认；正在执行的外部工具无法即时中断。':'';
  if(mediaTab && state?.session.status==='paused') $('send-button').disabled=true;
  if(mediaTab && state?.session.migration_required) {$('send-button').disabled=true;note='请先选择新的主导成员，再创建媒体任务。';}
  if(mediaTab && !$('media-recipient').value)$('send-button').disabled=true;
  $('composer-notice').innerHTML=note?icon(intervene&&!mediaTab?'bolt':'info','xs')+`<span>${esc(note)}</span>`:'';$('composer-notice').hidden=!note;
}
function setTab(media) {
  if(operations.has(selected)) return;
  mediaTab=media; draft.requestKey=null; $('message-options').hidden=media; $('media-options').hidden=!media;
  for(const [id,on] of [['tab-message',!media],['tab-media',media]]) {$(id).setAttribute('aria-selected',String(on)); $(id).tabIndex=on?0:-1;}
  updateComposer();
}
function setIntervene(on) {if(operations.has(selected))return;intervene=on;draft.requestKey=null;updateComposer();}
function openSideTab(tab) {
  if(phoneLayout.matches){setMobileTab(tab==='chat'?'chat':tab);return;}
  if(!['live','chat'].includes(uiView))setView(homeView());
  if(uiView==='live'||tab!=='chat')setSidePanel(true);
  setSideTab(tab);
}
function focusComposer({to,intervene:urgent}={}) {
  openSideTab('chat');
  if(mediaTab)setTab(false);
  if(to&&[...$('recipient-select').options].some(o=>o.value===to&&!o.disabled))$('recipient-select').value=to;
  if(urgent!==undefined)setIntervene(urgent);
  updateComposer();
  requestAnimationFrame(()=>$('message-body').focus());
}
function renderAttachments() {
  $('attachment-list').innerHTML=draft.attachments.map((a,i)=>`<div class="pending-attachment">${a.mime.startsWith('image/')?`<img src="/media/${encodeURIComponent(a.id)}" alt="${esc(a.name)}">`:`<div class="file-icon">${icon('clip','sm')}</div>`}<span class="pending-attachment-name">${esc(a.name)}</span><span class="pending-attachment-status">已上传 · ${(a.size/1024).toFixed(1)} KB</span><button class="remove-attachment" type="button" data-remove="${i}" aria-label="移除 ${esc(a.name)}">${icon('x','xs')}</button></div>`).join('');
}
async function uploadFiles(files) {
  if(!files.length||!sessionReady()||operations.has(selected))return;
  if(draft.attachments.length+files.length>8) return errorAt('composer-error','单条消息最多 8 个附件。');
  const op=beginOperation('upload');if(!op)return;errorAt('composer-error');
  try {for(const file of files) {if(file.size>32*1024*1024) throw Error(file.name+' 超过 32 MB');const r=await fetch('/api/upload?name='+encodeURIComponent(file.name),{method:'POST',headers:{'X-Agents-Token':op.csrf},body:file,signal:AbortSignal.timeout(60000)});const a=await r.json();if(!r.ok) throw Error(a.error);op.draft.attachments.push(a);op.draft.requestKey=null;if(draft===op.draft)renderAttachments();}}
  catch(e){if(isCurrent(op))errorAt('composer-error',e.message);}
  finally{endOperation(op);}
}
$('message-form').addEventListener('submit',async e=>{
  e.preventDefault(); if(!sessionReady()||operations.has(selected)||state.session.status==='ended'||(mediaTab&&(state.session.status==='paused'||state.session.migration_required))) return;
  const body=$('message-body').value.trim(); if(!body) return errorAt('composer-error','请写下需求或消息内容。');
  saveDraft(); const op=beginOperation('send'); if(!op)return;
  errorAt('composer-error');
  const data={session:op.session,type:mediaTab?'task':intervene?'intervention':'say',to:[mediaTab?$('media-recipient').value:$('recipient-select').value],body,attachments:op.draft.attachments.map(a=>a.id)};
  if(mediaTab)data.kind=$('media-kind').value;
  const quoting=!mediaTab&&replyTo?.session===op.session?replyTo.id:null;
  if(quoting)data.reply_to=quoting;
  const signature=JSON.stringify(data);
  if(!op.draft.requestKey||op.draft.requestPayload!==signature)op.draft.requestKey=crypto.randomUUID();
  op.draft.requestPayload=signature;data.request_id=op.draft.requestKey;
  if(mediaTab)data.task='M-'+data.request_id.slice(0,12);
  try {
    await api('/api/post',data,op);
    // Commit only to the captured draft, including its storage key.
    op.draft.body='';op.draft.attachments=[];op.draft.requestKey=null;
    writeStorage('agents-talk.draft.'+op.session,'');
    if(draft===op.draft) {$('message-body').value='';autosizeComposer();renderAttachments();}
    if(quoting&&replyTo?.id===quoting){replyTo=null;renderReply();}
    if(isCurrent(op)) {toast(data.kind?'媒体任务已创建，等待成员接单。':data.type==='intervention'?'干预已发布，等待成员确认。':'消息已发布。');if(data.type==='intervention')intervene=false;renderKey='';await sync({fresh:true});}
  } catch(e) {if(isCurrent(op))errorAt('composer-error',e.message);}
  finally {endOperation(op);}
});
function autosizeComposer() {const el=$('message-body');el.style.height='auto';el.style.height=Math.min(220,Math.max(60,el.scrollHeight))+'px';}
$('message-body').addEventListener('input',()=>{saveDraft();draft.requestKey=null;autosizeComposer();mentionIndex=0;renderMention();});
$('message-body').addEventListener('keydown',e=>{if(!e.isComposing&&e.keyCode!==229&&(e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();$('message-form').requestSubmit();}});
$('message-body').addEventListener('paste',e=>{
  const files=[...(e.clipboardData?.files||[])];if(!files.length)return;
  e.preventDefault();uploadFiles(files);
});
for(const type of ['dragenter','dragover'])$('message-form').addEventListener(type,e=>{if([...(e.dataTransfer?.types||[])].includes('Files')){e.preventDefault();$('message-form').classList.add('dragging');}});
for(const type of ['dragleave','drop'])$('message-form').addEventListener(type,e=>{if(type==='dragleave'&&$('message-form').contains(e.relatedTarget))return;$('message-form').classList.remove('dragging');});
$('message-form').addEventListener('drop',e=>{const files=[...(e.dataTransfer?.files||[])];if(files.length){e.preventDefault();uploadFiles(files);}});
$('tab-message').onclick=()=>setTab(false); $('tab-media').onclick=()=>setTab(true);
for(const id of ['tab-message','tab-media']) $(id).addEventListener('keydown',e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();setTab(!mediaTab);$(mediaTab?'tab-media':'tab-message').focus();}});
for(const id of ['media-kind','media-recipient','recipient-select']) $(id).onchange=()=>{if(!operations.has(selected))draft.requestKey=null;updateComposer();};
$('intervene-toggle').onclick=()=>setIntervene(!intervene);
$('attach-button').onclick=()=>$('file-input').click();
$('file-input').onchange=()=>{const files=[...$('file-input').files];$('file-input').value='';uploadFiles(files);};
$('snapshot-button').onclick=e=>{
  const bound=stageAgentIds().filter(id=>captures.get(id)&&captures.get(id).state!=='ended');
  if(!bound.length){toast('还没有绑定任何成员窗口。先在舞台上点击「绑定窗口」。',true);return;}
  openPop(e.currentTarget,`<div class="pop-title">截取哪位成员的画面？</div>${bound.map(id=>`<button class="menu-item" type="button" data-tile-act="snap" data-id="${esc(id)}">${avatar(id,'sm')}${esc(name(id))}</button>`).join('')}`,{above:true,align:'end'});
};
$('attachment-list').onclick=e=>{const b=e.target.closest('[data-remove]');if(b&&!operations.has(selected)){draft.attachments.splice(Number(b.dataset.remove),1);draft.requestKey=null;renderAttachments();}};

async function exportSession(format) {
  if(!format||!sessionReady())return;
  const view=snapshot();
  try {
    const r=await fetch('/api/export?session='+encodeURIComponent(view.session)+'&format='+format,{signal:AbortSignal.timeout(12000)});
    if(!r.ok)throw Error('导出失败');
    const blob=await r.blob();if(!isCurrent(view))return;
    const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='agents-talk-'+view.session+'.'+format;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
  } catch(e){if(isCurrent(view))toast(e.message,true);}
}
$('export-format').onchange=async()=>{const format=$('export-format').value;await exportSession(format);$('export-format').value='';};
