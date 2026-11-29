// Group info column (群聊 view): notice, progress, what needs a decision, and the member list.
// Everything here is derived from /api/state; nothing is written back except through the composer.
let groupKey='';

function groupNotice() {
  const talk=state.messages.filter(m=>['decision','plan'].includes(m.type)&&m.body);
  const pick=talk.filter(m=>m.type==='decision'&&m.from===state.session.lead).at(-1)||talk.filter(m=>m.type==='decision').at(-1)||talk.at(-1);
  return pick||null;
}
function groupTodo() {
  const c=state.coordination||{}, tasks=new Map((state.tasks||[]).map(t=>[t.id,t]));
  const members=new Set(state.session.participants||[]);
  const groups=[['awaiting_review','待验收','review'],['rework','被打回','blocked'],['blocked','受阻','blocked'],['needs_reassignment','需改派','warn'],['stale','长时间无进展','warn']];
  const out=[];
  for(const [key,label,tone] of groups)for(const id of c[key]||[]){const t=tasks.get(id);if(t)out.push({kind:'task',id,label,tone,text:t.title||id});}
  for(const id of c.unresponsive_members||[])if(members.has(id))out.push({kind:'member',id,label:'未响应',tone:'warn',text:name(id)});
  return out;
}
function renderGroupInfo() {
  if(!state||uiView!=='chat')return;
  const notice=groupNotice(), todo=groupTodo(), tasks=state.tasks||[], c=state.coordination||{};
  const done=tasks.filter(t=>t.state==='已完成').length, members=displayAgentIds().filter(id=>state.session.participants.includes(id));
  const counts=['进行中','待审查','受阻','被打回','待办'].map(s=>[s,tasks.filter(t=>t.state===s).length]).filter(([,n])=>n);
  const key=JSON.stringify([selected,notice?.id,notice?.body,todo,done,tasks.length,counts,members.map(id=>[id,name(id),instanceRole(id),state.agents[id].model,state.agents[id].online,presenceText(id),workSummary(id)])]);
  if(key===groupKey)return;groupKey=key;
  $('chat-controls-text').textContent=`${members.length} 位成员 · ${tasks.length?`${done}/${tasks.length} 项完成`:'暂无任务'}`;
  $('gi-notice').innerHTML=notice
    ?`<button class="gi-notice-body" type="button" data-jump="${esc(notice.id)}" title="跳到原消息"><span class="gi-notice-from">${esc(name(notice.from))} · ${notice.type==='decision'?'决定':'计划'} · ${esc(clockTime(notice.ts))}</span><span class="gi-notice-text">${esc(bubbleText(notice.body))}</span></button>`
    :'<p class="gi-empty">暂无公告。主导成员发布的计划或决定会显示在这里。</p>';
  const pct=tasks.length?Math.round(done/tasks.length*100):0;
  $('gi-progress').innerHTML=tasks.length
    ?`<div class="gi-progress-line"><b>${done}</b> / ${tasks.length} 已完成<span>${pct}%</span></div><div class="gi-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="任务完成度"><i style="width:${pct}%"></i></div>${counts.length?`<div class="gi-counts">${counts.map(([s,n])=>`<span>${esc(s)} ${n}</span>`).join('')}</div>`:''}`
    :'<p class="gi-empty">还没有任务。主导成员拆分任务后会显示进度。</p>';
  $('gi-todo').innerHTML=todo.length
    ?todo.map(t=>`<button class="gi-todo-item" type="button" data-gi-${t.kind}="${esc(t.id)}" data-tone="${t.tone}"><span class="gi-todo-label">${esc(t.label)}</span>${t.kind==='task'?`<b>${esc(t.id)}</b>`:''}<span class="gi-todo-text">${esc(t.text)}</span></button>`).join('')
    :`<p class="gi-empty">${c.all_done?'全部任务已验收完成。':'暂无需要处理的事项。'}</p>`;
  $('gi-member-count').textContent=String(members.length);
  $('gi-members').innerHTML=members.map(id=>{const a=state.agents[id];return `<button class="gi-member" type="button" data-gi-mention="${esc(id)}" title="@ ${esc(name(id))}"><span class="gi-avatar">${avatar(id,'sm')}<i class="gi-dot" data-online="${a.online?'true':'false'}" aria-hidden="true"></i></span><span class="gi-member-main"><span class="gi-member-name">${esc(name(id))}<span class="role-tag" data-role="${esc(instanceRole(id))}">${esc(instanceRole(id))}</span></span><span class="gi-member-sub">${esc([a.model,workSummary(id)].filter(Boolean).join(' · '))}</span></span><span class="gi-member-state">${esc(presenceText(id))}</span></button>`;}).join('')||'<p class="gi-empty">还没有成员加入。</p>';
}
$('group-info').addEventListener('click',e=>{
  const jump=e.target.closest('[data-jump]');if(jump){jumpToMessage(jump.dataset.jump);return;}
  if(e.target.closest('[data-gi-task]')){openSideTab('tasks');return;}
  if(e.target.closest('[data-gi-member]')){openSideTab('members');return;}
  const member=e.target.closest('[data-gi-mention]');if(member)insertMention(member.dataset.giMention);
});
$('group-info-close').onclick=()=>setSidePanel(false);
