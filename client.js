const socket = io();
const $ = id => document.getElementById(id);
let currentRoom = null, myId = null, timerInterval = null, currentDeadline = null, lastResultRound = 0;
const screens = ["home","lobby","game","result"];
function showScreen(name){ screens.forEach(s => $(s).classList.toggle("active",s===name)); }
function toast(msg){ const el=$("toast");el.textContent=msg;el.classList.add("show");setTimeout(()=>el.classList.remove("show"),2300); }
function setConnection(ok){$("connectionDot").parentElement.classList.toggle("online",ok);$("connectionText").textContent=ok?"ONLINE":"再接続中";}
socket.on("connect",()=>{myId=socket.id;setConnection(true);});
socket.on("disconnect",()=>setConnection(false));
function call(event,data){return new Promise(resolve=>socket.emit(event,data,resolve));}

$("createBtn").onclick=async()=>{
  const name=$("createName").value.trim()||"プレイヤー";
  const res=await call("room:create",{name,target:$("targetScore").value,seconds:$("timeLimit").value});
  if(res.ok){currentRoom=res.room;showScreen("lobby");renderRoom(res.room);}
};
$("joinBtn").onclick=async()=>{
  const name=$("joinName").value.trim()||"プレイヤー";
  const code=$("roomCodeInput").value.trim().toUpperCase();
  if(!code)return toast("ルームコードを入力してください。");
  const res=await call("room:join",{name,code});
  if(res.ok){currentRoom=res.room;showScreen("lobby");renderRoom(res.room);}else toast(res.error);
};
$("copyCodeBtn").onclick=async()=>{try{await navigator.clipboard.writeText(currentRoom.code);toast("ルームコードをコピーしました。");}catch{toast("コード："+currentRoom.code);}};
$("startBtn").onclick=async()=>{const res=await call("game:start");if(!res.ok)toast(res.error);};
document.querySelectorAll(".leaveBtn").forEach(b=>b.onclick=()=>{socket.emit("room:leave");currentRoom=null;clearInterval(timerInterval);showScreen("home");});
$("backHomeBtn").onclick=()=>{currentRoom=null;showScreen("home");};
document.querySelectorAll(".choice").forEach(btn=>btn.onclick=async()=>{
  const hand=btn.dataset.hand;
  const res=await call("player:choose",{hand});
  if(res.ok){document.querySelectorAll(".choice").forEach(b=>{b.disabled=true;b.classList.toggle("selected",b===btn);});$("selectionStatus").textContent="選択完了";$("waitingMessage").textContent="他のプレイヤーの選択を待っています…";}
  else toast(res.error);
});
socket.on("room:update",room=>{currentRoom=room;renderRoom(room);});
socket.on("round:started",data=>{
  showScreen("game");$("roundNumber").textContent=String(data.round).padStart(2,"0");
  $("selectionStatus").textContent="選択してください";$("waitingMessage").textContent="手を選ぶと、全員の選択完了を待ちます。";
  document.querySelectorAll(".choice").forEach(b=>{b.disabled=false;b.classList.remove("selected");});
  $("roundFlash").classList.add("hidden");currentDeadline=data.deadline;startClock(data.deadline);
  $("historyText").textContent="勝利の次のラウンドに注目。";
});
function startClock(deadline){clearInterval(timerInterval);const tick=()=>{const left=Math.max(0,Math.ceil((deadline-Date.now())/1000));$("timer").textContent=left;$("timer").style.color=left<=5?"#ff70a9":"var(--cyan)";};tick();timerInterval=setInterval(tick,150);}
socket.on("round:result",data=>{
  clearInterval(timerInterval);lastResultRound=data.round;
  document.querySelectorAll(".choice").forEach(b=>b.disabled=true);
  const flash=$("roundFlash");flash.classList.remove("hidden");
  const handText=data.draw?"DRAW":"WINNER";
  const handIcons={"グー":"✊","チョキ":"✌","パー":"✋"};
  const playerRows=(data.history?.[data.history.length-1]?.players||[]).map(player=>
    `<div class="result-player"><span>${escapeHtml(player.name)}</span><b>${handIcons[player.hand]||"—"} ${escapeHtml(player.hand||"未選択")}</b></div>`
  ).join("");
  const winnerNames=data.winners.map(id=>currentRoom?.players.find(p=>p.id===id)?.name||"勝者").join(" / ");
  flash.innerHTML=`<div class="result-card"><div class="result-heading">${handText}</div><div class="result-summary">${data.draw?"あいこ":escapeHtml(winnerNames)}</div><div class="result-player-list">${playerRows}</div>${data.timedOut?'<div class="result-timeout">時間切れ：未選択者はランダム</div>':""}</div>`;
  $("historyText").textContent=`${data.event}${data.timedOut?"（時間切れ：未選択者はランダム）":""}`;
  $("roundStatus").textContent=data.awarded.length?`+1 POINT`:"ROUND RESULT";
  renderHistory(data.history||[]);
  if(data.finished){setTimeout(()=>showResults(data),1500);}
});
function renderRoom(room){
  if(!room)return;
  $("roomCodeDisplay").textContent=room.code;
  $("playerCount").textContent=`${room.players.length} / 30`;
  $("lobbyTarget").textContent=`${room.target} POINTS`;$("lobbySeconds").textContent=`${room.seconds} SEC`;
  $("lobbyPlayers").innerHTML=room.players.map((p,i)=>`<div class="player-chip"><span class="avatar">${escapeHtml(p.name.slice(0,1))}</span><span>${escapeHtml(p.name)}</span>${p.id===room.hostId?'<span class="host-tag">HOST</span>':""}</div>`).join("");
  $("startBtn").style.display=room.status==="lobby"&&room.hostId===myId?"block":"none";
  $("startHint").textContent=room.players.length<2?"2人以上で開始できます":room.hostId===myId?"準備ができたら開始してください":"部屋主が試合を開始するまでお待ちください";
  if(room.status==="playing"||room.status==="finished"){
    $("scoreTarget").textContent=`TO ${room.target}`;
    $("scorePlayers").innerHTML=[...room.players].sort((a,b)=>b.score-a.score).map((p,i)=>`<div class="score-row"><span class="rank">${String(i+1).padStart(2,"0")}</span><span>${escapeHtml(p.name)}</span><b class="score">${p.score}</b></div>`).join("");
    $("alphaNames").textContent=room.pendingAlpha?.length?room.pendingAlpha.join(" / "):"なし";
    renderHistory(room.history||[]);
  }
}
function renderHistory(history){
  const list=$("historyList");
  if(!list)return;
  if(!history.length){list.innerHTML='<div class="history-empty">まだラウンド履歴はありません。</div>';return;}
  list.innerHTML=[...history].reverse().map(item=>{
    const hands=item.players.map(player=>`${escapeHtml(player.name)}：${escapeHtml(player.hand)}`).join("　/　");
    const result=item.draw?"あいこ":`勝者：${item.winners.map(p=>escapeHtml(p.name)).join("・")}`;
    const point=item.awarded.length?`　|　得点：${item.awarded.map(p=>escapeHtml(p.name)).join("・")} +1`:"";
    return `<div class="history-entry"><div class="history-entry-head"><b>ROUND ${String(item.round).padStart(2,"0")}</b><span>${result}${point}</span></div><div class="history-entry-hands">${hands}</div></div>`;
  }).join("");
}
function showResults(data){
  showScreen("result");
  $("championText").textContent="先取条件を達成";
  $("finalScores").innerHTML=[...data.scores].sort((a,b)=>b.score-a.score).map((p,i)=>`<div class="final-score"><span>${i+1}. ${escapeHtml(p.name)} ${data.champions.some(c=>c.id===p.id)?"— WINNER":""}</span><b>${p.score} PT</b></div>`).join("");
}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
