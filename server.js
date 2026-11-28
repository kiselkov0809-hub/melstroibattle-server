const WebSocket = require('ws');
const PORT = process.env.PORT || 8080;

const wss = new WebSocket.Server({ port: PORT, host: '0.0.0.0' });

let rooms = {};        // roomId -> { p1, p2, p1Data, p2Data, bg, ended }
let matchmaking = [];  // очередь

// ============ БАЗА ДАННЫХ ДЛЯ СЕРВЕРА ============
const CHAR_STATS = {
    melstroy: { hp: 100, minDmg: 4, maxDmg: 9, speed: 1000, special: null },
    babnost:  { hp: 100, minDmg: 5, maxDmg: 9, speed: 1200, special: 'babnost' },
    batnost:  { hp: 120, minDmg: 5, maxDmg: 9, speed: 1000, special: 'batnost' },
    mamnost:  { hp: 100, minDmg: 5, maxDmg: 10, speed: 1000, special: 'mamnost' },
    cheese:   { hp: 100, minDmg: 5, maxDmg: 8, speed: 300, special: 'cheese' },
    pakost:   { hp: 100, minDmg: 6, maxDmg: 11, speed: 400, special: 'pakost' },
    fog:      { hp: 200, minDmg: 10, maxDmg: 18, speed: 1000, special: 'fog' },
    cat:      { hp: 300, minDmg: 4, maxDmg: 15, speed: 1000, special: 'cat' }
};

const WEAPON_STATS = {
    bucket: { minDmg: 5, maxDmg: 10, speed: 500 },
    sword:  { minDmg: 5, maxDmg: 11, speed: 1000 },
    hammer: { minDmg: 8, maxDmg: 15, speed: 1500 },
    katana: { minDmg: 10, maxDmg: 15, speed: 1000 },
    cloud:  { minDmg: 15, maxDmg: 25, speed: 1000 }
};

// ================================================

wss.on('connection', function(ws) {
    ws.roomId = null;
    ws.isAlive = true;
    
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', msg => { try { handleMessage(ws, JSON.parse(msg)); } catch(e) {} });
    ws.on('close', () => {
        matchmaking = matchmaking.filter(m => m.ws !== ws);
        if (ws.roomId && rooms[ws.roomId]) {
            const room = rooms[ws.roomId];
            const opponent = room.p1 === ws ? room.p2 : room.p1;
            if (opponent && opponent.readyState === WebSocket.OPEN) opponent.send(JSON.stringify({ type: 'opponent_left' }));
            delete rooms[ws.roomId];
        }
    });
});

const pingInterval = setInterval(() => {
    wss.clients.forEach(ws => { if (ws.isAlive === false) return ws.terminate(); ws.isAlive = false; ws.ping(); });
}, 25000);
wss.on('close', () => clearInterval(pingInterval));

function handleMessage(ws, data) {
    if (data.type === 'join_queue') {
        if (matchmaking.some(m => m.ws === ws)) return;
        
        // Собираем статы на основе билда клиента
        const char = CHAR_STATS[data.character] || CHAR_STATS.melstroy;
        const wep = data.weapon ? WEAPON_STATS[data.weapon] : null;
        
        let finalMinDmg = wep ? wep.minDmg : char.minDmg;
        let finalMaxDmg = wep ? wep.maxDmg : char.maxDmg;
        let finalSpeed = wep ? wep.speed : char.speed;
        let finalHP = char.hp;
        
        if (data.artifacts && data.artifacts.includes('speed')) finalSpeed -= 200;
        if (data.artifacts && data.artifacts.includes('cat')) finalHP += 50;
        
        const build = {
            character: data.character || 'melstroy',
            weapon: data.weapon || null,
            artifacts: data.artifacts || [],
            pet: data.pet || null,
            petLevel: data.petLevel || 0,
            skin: data.skin || null,
            maxHP: finalHP,
            special: char.special,
            minDmg: Math.max(1, finalMinDmg),
            maxDmg: Math.max(2, finalMaxDmg),
            speed: Math.max(300, finalSpeed)
        };

        matchmaking.push({ ws: ws, nick: data.nick || 'Игрок', build: build, currentHP: build.maxHP });
        ws.send(JSON.stringify({ type: 'queue_joined' }));
        
        if (matchmaking.length >= 2) {
            const p1 = matchmaking.shift();
            const p2 = matchmaking.shift();
            const roomId = 'room_' + Date.now();
            const rndBg = ['alley', 'ring', 'field', 'japan', 'mytishchi', 'novgorod'][Math.floor(Math.random() * 6)];
            
            rooms[roomId] = { p1: p1.ws, p2: p2.ws, p1Data: p1, p2Data: p2, bg: rndBg, ended: false };
            p1.ws.roomId = roomId;
            p2.ws.roomId = roomId;
            
            // Отправляем друг другу данные для отображения (скин, макс HP)
            p1.ws.send(JSON.stringify({ type: 'match_found', opponent: p2.nick, side: 'left', opponentBuild: p2.build, bg: rndBg }));
            p2.ws.send(JSON.stringify({ type: 'match_found', opponent: p1.nick, side: 'right', opponentBuild: p1.build, bg: rndBg }));
            console.log(`Match: ${p1.nick} (${p1.currentHP}hp) vs ${p2.nick} (${p2.currentHP}hp)`);
        }
        return;
    }
    
    const room = ws.roomId ? rooms[ws.roomId] : null;
    if (!room || room.ended) return;
    
    const isP1 = room.p1 === ws;
    const me = isP1 ? room.p1Data : room.p2Data;
    const opponent = isP1 ? room.p2Data : room.p1Data;
    const opponentWs = isP1 ? room.p2 : room.p1;
    
    if (!opponentWs || opponentWs.readyState !== WebSocket.OPEN) return;
    
    if (data.type === 'move') {
        opponentWs.send(JSON.stringify({ type: 'opponent_move', x: data.x }));
    }
    
    if (data.type === 'attack') {
        let dmg = 0;
        let log = "";

        if (data.isUlt) {
            dmg = Math.floor(Math.random()*6)+20;
            log = "💥 БОЖЕСТВЕННЫЙ УДАР!";
        } else {
            // 1. Базовый урон
            dmg = Math.floor(Math.random() * (me.build.maxDmg - me.build.minDmg + 1)) + me.build.minDmg;
            log = "Удар";

            // 2. Артефакты Атакующего
            if (me.build.artifacts.includes('fog') && Math.random() < 0.5) dmg = Math.max(dmg, 20);
            
            // 3. Питомцы Атакующего
            if (me.build.pet === 'kotost') {
                dmg *= 2;
                if (Math.random() * 100 < (5 + me.build.petLevel)) dmg *= 3; // Шанс х3
            }

            // 4. Особенности Атакующего
            if (me.build.special === 'mamnost') {
                if (me.currentHP <= 10) dmg = Math.floor(Math.random()*4)+12;
                else if (me.currentHP <= 30) dmg = Math.floor(Math.random()*3)+10;
            }
            if (me.build.special === 'cat' && Math.random() < 0.1) dmg = Math.floor(Math.random()*6)+25;
            if (me.build.special === 'fog' && Math.random() < 0.05) dmg = 999;
        }
        
        // 5. Проверка ЗАЩИТЫ оппонента (если он Сыр, у него щит и т.д.)
        if (opponent.build.special === 'cheese') {
            opponent.blockCounter = (opponent.blockCounter || 0) + 1;
            if (opponent.blockCounter % 2 === 0) { 
                dmg = 0; 
                log = "Сыр заблокировал удар!"; 
            }
        }
        if (opponent.build.special === 'babnost' && opponent.currentHP <= 10 && !opponent.shieldActive) {
            opponent.shieldActive = true;
            setTimeout(() => { opponent.shieldActive = false; }, 2000);
            dmg = 0; log = "🛡️ Бабность активировала щит!";
        }
        if (opponent.shieldActive) { dmg = 0; log = "🛡️ Щит заблокировал урон!"; }
        
        // Наносим урон
        opponent.currentHP = Math.max(0, opponent.currentHP - dmg);
        
        // 6. Лечение ЗАЩИТНИКА после получения урона (артефакты/питомцы)
        let healMsg = "";
        if (opponent.currentHP > 0) {
            if (opponent.build.artifacts.includes('ghost') && opponent.currentHP < 10) {
                opponent.currentHP = opponent.build.maxHP;
                healMsg = "\n👻 Дух восстановил всё HP!";
            }
            if (opponent.build.artifacts.includes('heal') && opponent.currentHP <= 50) {
                let h = Math.floor(Math.random()*11)+10;
                opponent.currentHP = Math.min(opponent.build.maxHP, opponent.currentHP + h);
                healMsg += `\n🪳 Таракан +${h} HP!`;
            }
            if (opponent.build.artifacts.includes('cat') && opponent.currentHP >= 10 && opponent.currentHP <= 30) {
                let h = Math.floor(opponent.currentHP * 0.5);
                opponent.currentHP = Math.min(opponent.build.maxHP, opponent.currentHP + h);
                healMsg += `\n🐱 Котость +${h} HP!`;
            }
            if (opponent.build.pet === 'plaksik' && opponent.currentHP <= opponent.build.maxHP * 0.5) {
                let h = 30 + (opponent.build.petLevel || 0) * 2;
                opponent.currentHP = Math.min(opponent.build.maxHP, opponent.currentHP + h);
                healMsg += `\n🐾 Плаксик +${h} HP!`;
            }
        }
        
        // Отправляем атакующему (тебе)
        ws.send(JSON.stringify({ 
            type: 'attack_result', dmg: dmg, targetHP: opponent.currentHP, 
            isUlt: data.isUlt || false, log: log, healMsg: healMsg
        }));
        
        // Отправляем защитнику (врагу)
        opponentWs.send(JSON.stringify({ 
            type: 'get_hit', dmg: dmg, myHP: opponent.currentHP, 
            isUlt: data.isUlt || false, log: log, healMsg: healMsg
        }));
        
        // Проверка на конец игры
        if (opponent.currentHP <= 0) {
            room.ended = true;
            ws.send(JSON.stringify({ type: 'game_result', win: true }));
            opponentWs.send(JSON.stringify({ type: 'game_result', win: false }));
            delete rooms[ws.roomId];
        }
    }
}
console.log(`Server running on port ${PORT}`);
