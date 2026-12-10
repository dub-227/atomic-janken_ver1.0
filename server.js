const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;
app.use(express.static("public"));

const rooms = new Map();
const HANDS = ["グー", "チョキ", "パー"];

function code() {
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}
function publicRoom(room) {
  return {
    code: room.code, hostId: room.hostId, status: room.status,
    target: room.target, seconds: room.seconds, round: room.round,
    players: [...room.players.values()].map(p => ({
      id: p.id, name: p.name, score: p.score, connected: p.connected,
      ready: p.ready, hand: room.status === "playing" ? (p.hand ? "選択済み" : "未選択") : null
    })),
    deadline: room.deadline, pendingAlpha: room.pendingAlpha
      ? room.pendingAlpha.map(id => room.players.get(id)?.name || "退出したプレイヤー")
      : [],
    history: room.history
  };
}
function emitRoom(room) {
  io.to(room.code).emit("room:update", publicRoom(room));
}
function cleanRoom(room) {
  if (!room.players.size) rooms.delete(room.code);
}
function resultFor(hands) {
  const values = [...new Set(Object.values(hands))];
  if (values.length !== 2) return { draw: true, winners: [] };
  const [a, b] = values;
  const beats = { "グー": "チョキ", "チョキ": "パー", "パー": "グー" };
  const winningHand = beats[a] === b ? a : beats[b] === a ? b : null;
  if (!winningHand) return { draw: true, winners: [] };
  return {
    draw: false,
    winners: Object.entries(hands).filter(([, hand]) => hand === winningHand).map(([id]) => id)
  };
}
function startRound(room) {
  if (room.status !== "playing") return;
  room.round += 1;
  room.players.forEach(p => { p.hand = null; p.lastHand = null; });
  room.deadline = Date.now() + room.seconds * 1000;
  room.roundTimer = setTimeout(() => finishRound(room, true), room.seconds * 1000);
  emitRoom(room);
  io.to(room.code).emit("round:started", { round: room.round, seconds: room.seconds, deadline: room.deadline });
}
function finishRound(room, timedOut = false) {
  if (room.status !== "playing") return;
  clearTimeout(room.roundTimer);
  const hands = {};
  room.players.forEach(p => {
    if (!p.hand) p.hand = HANDS[Math.floor(Math.random() * HANDS.length)];
    hands[p.id] = p.hand;
    p.lastHand = p.hand;
  });
  const outcome = resultFor(hands);
  const alpha = room.pendingAlpha ? [...room.pendingAlpha] : null;
  let awarded = [];
  let event = "";
  if (outcome.draw && alpha && alpha.length) {
    awarded = alpha.filter(id => room.players.has(id));
    awarded.forEach(id => room.players.get(id).score += 1);
    event = "連続条件成立！前ラウンドの勝者に得点";
    room.pendingAlpha = null;
  } else if (!outcome.draw) {
    room.pendingAlpha = [...outcome.winners];
    event = alpha ? "条件不成立。今回の勝者が新しいα候補" : "勝者が出現。次のラウンドがβ候補";
  } else {
    room.pendingAlpha = null;
    event = "あいこ。得点なし";
  }

  const roundPlayers = [...room.players.values()].map(p => ({
    id: p.id, name: p.name, hand: p.hand
  }));
  const winners = outcome.winners.map(id => {
    const player = room.players.get(id);
    return player ? { id, name: player.name } : { id, name: "退出したプレイヤー" };
  });
  const awardedPlayers = awarded.map(id => {
    const player = room.players.get(id);
    return player ? { id, name: player.name } : { id, name: "退出したプレイヤー" };
  });
  const historyEntry = {
    round: room.round,
    draw: outcome.draw,
    players: roundPlayers,
    winners,
    awarded: awardedPlayers,
    timedOut,
    event
  };
  room.history.push(historyEntry);

  const scores = [...room.players.values()].map(p => ({ id: p.id, name: p.name, score: p.score }));
  const champions = scores.filter(p => p.score >= room.target);
  const finished = champions.length > 0;
  io.to(room.code).emit("round:result", {
    round: room.round, hands, draw: outcome.draw,
    winners: outcome.winners, awarded, scores, timedOut, event, finished,
    champions: finished ? champions : [], history: room.history
  });
  if (finished) {
    room.status = "finished";
    room.deadline = null;
    emitRoom(room);
  } else {
    room.nextTimer = setTimeout(() => startRound(room), 1700);
  }
}
function removePlayer(socket, room) {
  const p = room.players.get(socket.id);
  if (!p) return;
  room.players.delete(socket.id);
  if (room.hostId === socket.id) {
    room.hostId = room.players.keys().next().value || null;
  }
  if (!room.players.size) {
    clearTimeout(room.roundTimer);
    clearTimeout(room.nextTimer);
    rooms.delete(room.code);
  } else {
    if (room.status === "playing") {
      // A disconnected player is removed from the current round's participant set.
      if ([...room.players.values()].every(x => x.hand)) finishRound(room, false);
    }
    emitRoom(room);
  }
}

io.on("connection", socket => {
  socket.on("room:create", ({ name, target, seconds }, cb = () => {}) => {
    const roomCode = code();
    const room = {
      code: roomCode, hostId: socket.id, status: "lobby",
      target: Math.max(1, Math.min(20, Number(target) || 3)),
      seconds: Math.max(5, Math.min(90, Number(seconds) || 15)),
      round: 0, players: new Map(), pendingAlpha: null, history: [],
      roundTimer: null, nextTimer: null, deadline: null
    };
    room.players.set(socket.id, { id: socket.id, name: String(name || "プレイヤー").slice(0, 12), score: 0, connected: true, ready: true, hand: null });
    rooms.set(roomCode, room);
    socket.join(roomCode);
    cb({ ok: true, room: publicRoom(room) });
    emitRoom(room);
  });

  socket.on("room:join", ({ code: roomCode, name }, cb = () => {}) => {
    const room = rooms.get(String(roomCode || "").toUpperCase());
    if (!room) return cb({ ok: false, error: "部屋が見つかりません。" });
    if (room.status !== "lobby") return cb({ ok: false, error: "この部屋はすでに試合中、または終了しています。" });
    if (room.players.size >= 30) return cb({ ok: false, error: "この部屋は満員です（最大30人）。" });
    room.players.set(socket.id, { id: socket.id, name: String(name || "プレイヤー").slice(0, 12), score: 0, connected: true, ready: true, hand: null });
    socket.join(room.code);
    cb({ ok: true, room: publicRoom(room) });
    emitRoom(room);
  });

  socket.on("game:start", cb => {
    const room = [...rooms.values()].find(r => r.players.has(socket.id));
    if (!room) return cb?.({ ok: false, error: "部屋に参加していません。" });
    if (room.hostId !== socket.id) return cb?.({ ok: false, error: "部屋主のみ開始できます。" });
    if (room.status !== "lobby" || room.players.size < 2) return cb?.({ ok: false, error: "2人以上で開始できます。" });
    room.status = "playing";
    room.players.forEach(p => p.score = 0);
    room.pendingAlpha = null;
    cb?.({ ok: true });
    emitRoom(room);
    startRound(room);
  });

  socket.on("player:choose", ({ hand }, cb = () => {}) => {
    const room = [...rooms.values()].find(r => r.players.has(socket.id));
    if (!room || room.status !== "playing") return cb({ ok: false, error: "現在は選択できません。" });
    if (!HANDS.includes(hand)) return cb({ ok: false, error: "無効な手です。" });
    const player = room.players.get(socket.id);
    if (player.hand) return cb({ ok: false, error: "このラウンドでは選択済みです。" });
    player.hand = hand;
    cb({ ok: true });
    emitRoom(room);
    if ([...room.players.values()].every(p => p.hand)) finishRound(room, false);
  });

  socket.on("room:leave", () => {
    const room = [...rooms.values()].find(r => r.players.has(socket.id));
    if (room) { socket.leave(room.code); removePlayer(socket, room); }
  });
  socket.on("disconnect", () => {
    const room = [...rooms.values()].find(r => r.players.has(socket.id));
    if (room) removePlayer(socket, room);
  });
});

server.listen(PORT, () => console.log(`Atomic Janken running on http://localhost:${PORT}`));
