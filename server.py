from __future__ import annotations
import asyncio
import hashlib
import math
import re
import secrets
import json
import logging
import random
import time
import uuid
from pathlib import Path
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

BASE = Path(__file__).parent
VERSION = '0.1.4.2'
OPERATORS = json.loads((BASE / 'operators.json').read_text(encoding='utf-8'))
assert len(OPERATORS) == len(set(OPERATORS)) == 149
# Curated familiarity tier, NOT an official popularity ranking. 酒神 is the documented community exception.
PRIORITY = set('能天使 陈 银灰 史尔特尔 艾雅法拉 塞雷娅 德克萨斯 拉普兰德 蓝毒 白金 煌 泥岩 棘刺 山 澄闪 夜莺 伊芙利特 风笛 铃兰 凯尔希 苇草 阿米娅 桃金娘 斯卡蒂 幽灵鲨 歌蕾蒂娅 杰西卡 羽毛笔 临光 嘉维尔 流明 灵知 玛恩纳 送葬人 黑键 安洁莉娜 莫斯提马 年 夕 令 重岳 黍 W 迷迭香 斥罪 伊内丝 缪尔赛思 提丰 锏 左乐 逻各斯 乌尔比安 塑心 白面鸮 赫默 鸿雪 号角 琴柳 林 菲亚梅塔 Mon3tr 酒神 蕾缪安 真言 死芒 塔露拉 可露希尔 水月 初雪 极境 星熊 龙舌兰'.split())
assert PRIORITY <= set(OPERATORS)
app = FastAPI(title='Rhine Lab Identification System', version=VERSION)
app.mount('/static', StaticFiles(directory=BASE / 'static'), name='static')


PINYIN = json.loads((BASE / 'pinyin.json').read_text(encoding='utf-8'))


def pronunciation(name):
    return tuple(PINYIN.get(char, char) for char in name.casefold())


CATALOG = json.loads((BASE / 'operator_catalog.json').read_text(encoding='utf-8'))
FAMILY = {name: group[0] for groups in CATALOG.values() for group in groups for name in group}
assert set(OPERATORS) <= FAMILY.keys()
assert len({FAMILY[name] for name in OPERATORS}) == len(OPERATORS)


def valid_pool(names):
    return (isinstance(names, list) and 50 <= len(names) <= 150
            and all(isinstance(name, str) and name in FAMILY for name in names)
            and len({FAMILY[name] for name in names}) == len(names))


@app.get('/operator-catalog')
async def operator_catalog():
    return CATALOG


OPERATOR_SOUNDS = {name: pronunciation(name) for name in FAMILY}


@app.get('/suggestions')
async def suggestions(q: str = ''):
    query = q.strip().casefold()
    if not query or len(query) > 20:
        return []
    sounds = pronunciation(query)
    matches = []
    for name, name_sounds in OPERATOR_SOUNDS.items():
        if name.casefold() == query:
            rank = 0
        elif name_sounds == sounds:
            rank = 1
        elif query in name.casefold():
            rank = 2
        elif len(sounds) >= 2 and name_sounds[:len(sounds)] == sounds:
            rank = 3
        else:
            continue
        matches.append((rank, name))
    return [name for _, name in sorted(matches)[:4]]


def rank_title(index, total):
    if index == 0:
        return '超大杯'
    if index == total - 1:
        return '臭中杯'
    # Split middle places evenly; an odd extra place belongs to 大杯.
    large_cup_count = (total - 1) // 2
    return '大杯' if index <= large_cup_count else '中杯'


ROOM_LIMIT = 256
PLAYER_LIMIT = 8
EMPTY_TTL = 300
RECONNECT_GRACE = 90
KICK_COOLDOWN = 180
ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'


class Game:
    def __init__(self, code=''):
        self.pool = OPERATORS.copy()
        self.note = ""
        self.totals = {}
        self.last_draw = {}
        self.draw_index = 0
        self.code = code
        self.host_id = None
        self.empty_since = time.monotonic()
        self.lock = asyncio.Lock()
        self.players = {}
        self.clients = {}
        self.former_seats = set()
        self.kicked_until = {}
        self.round_id = uuid.uuid4().hex
        self.started_at = None
        self.ended_at = None
        self.started = False
        self.turn_id = None
        self.events = []

    def ordered(self):
        return sorted(self.players.values(), key=lambda p: p['order'])

    def done(self, p):
        return p['ac_at'] is not None or p['surrendered']

    def reset(self):
        self.players.clear()
        self.clients.clear()
        self.new_round()

    def new_round(self):
        self.round_id = uuid.uuid4().hex
        self.started_at = self.ended_at = None
        self.started = False
        self.turn_id = None
        self.events = []
        for p in self.players.values():
            p.update(ready=False, operator=None, wa=0, ac_at=None, surrendered=False, spectator=False)

    def elapsed(self):
        return int((self.ended_at or time.time()) - self.started_at) if self.started_at else 0

    def event(self, text, **fields):
        elapsed = self.elapsed()
        self.events.append(dict(time=f'{elapsed // 60:02}:{elapsed % 60:02}', text=text, kind='system', **fields))
        self.events = self.events[-200:]

    def advance(self):
        ordered = self.ordered()
        ids = [p['id'] for p in ordered]
        start = ids.index(self.turn_id) if self.turn_id in ids else -1
        self.turn_id = None
        for offset in range(1, len(ids) + 1):
            candidate = ordered[(start + offset) % len(ids)]
            if not self.done(candidate) and candidate['connected']:
                self.turn_id = candidate['id']
                break

    def check_end(self):
        if self.started and not self.ended_at and self.players and all(self.done(p) for p in self.players.values()):
            self.ended_at = time.time()
            self.turn_id = None
            for player in self.players.values():
                if player.get('spectator'):
                    continue
                total = self.totals.setdefault(player['id'], dict(id=player['id'], name=player['name'], ac=0, penalty=0))
                total['name'] = player['name']
                if player['ac_at'] is None:
                    continue
                total['ac'] += 1
                total['penalty'] += int(player['ac_at'] - self.started_at) + 120 * player['wa']
            self.event('全员已完成或放弃，识别结束。可进入下一局。')
        elif self.started and not self.ended_at:
            current = self.players.get(self.turn_id)
            if not current or self.done(current) or not current['connected']:
                self.advance()

    def begin(self):
        pool = self.pool.copy()
        for p in self.ordered():
            oldest = min(self.last_draw.get(FAMILY[name], -1) for name in pool)
            candidates = [name for name in pool if self.last_draw.get(FAMILY[name], -1) == oldest]
            operator = random.choices(candidates, weights=[3 if x in PRIORITY or FAMILY[x] in PRIORITY else 1 for x in candidates])[0]
            pool.remove(operator)
            self.last_draw[FAMILY[operator]] = self.draw_index
            self.draw_index += 1
            p['operator'] = operator
        self.started = True
        self.started_at = time.time()
        self.advance()
        self.event('身份分配完成，识别开始。')

    def can_start(self):
        return not self.started and len(self.players) >= 2 and all(
            p['ready'] and p['connected'] for p in self.players.values()
        )

    def update_host(self):
        if self.host_id not in self.clients:
            self.host_id = next((p['id'] for p in self.ordered() if p['connected']), None)

    def view(self, viewer_id):
        board = []
        for p in self.ordered():
            ac = p['ac_at']
            penalty = int(ac - self.started_at) + 120 * p['wa'] if ac is not None and self.started_at else None
            board.append({k: p[k] for k in ['id', 'name', 'wa', 'connected', 'ready', 'order', 'surrendered']} | dict(solved=ac is not None, penalty=penalty))
        board.sort(key=lambda p: (0, p['penalty'], p['order']) if p['solved'] else (2 if p['surrendered'] else 1, p['wa'], p['order']))
        for i, p in enumerate(board):
            p['title'] = rank_title(i, len(board))
        return dict(type='state', version=VERSION, round_id=self.round_id, started=self.started,
                    room=self.code, host_id=self.host_id, can_start=self.can_start(), pool=self.pool, note=self.note,
                    total_board=sorted(self.totals.values(), key=lambda row: (-row["ac"], row["penalty"], row["id"])),
                    finished=self.ended_at is not None, elapsed=self.elapsed(), me=viewer_id,
                    players=[{k: p[k] for k in ['id', 'name', 'connected', 'ready', 'order', 'surrendered']} |
                             dict(solved=p['ac_at'] is not None, spectator=p.get('spectator', False),
                                  operator=p['operator'] if p['id'] != viewer_id or self.done(p) else None)
                             for p in self.ordered()], board=board, turn_id=self.turn_id, events=self.events[-40:],
                    min_players_met=len(self.players) >= 2)


rooms: dict[str, Game] = {}


def get_room(action, code):
    now = time.monotonic()
    for key, room in list(rooms.items()):
        if not room.lock.locked() and not room.clients and now - room.empty_since >= EMPTY_TTL:
            del rooms[key]
    if action == 'join':
        return rooms.get(code)
    if action != 'create' or len(rooms) >= ROOM_LIMIT:
        return None
    while True:
        code = 'RL-' + ''.join(secrets.choice(ROOM_ALPHABET) for _ in range(4))
        if code not in rooms:
            rooms[code] = Game(code)
            return rooms[code]


async def broadcast(game):
    async def deliver(pid, ws):
        try:
            await asyncio.wait_for(ws.send_json(game.view(pid)), timeout=2)
        except (TimeoutError, RuntimeError, OSError, WebSocketDisconnect):
            pass
    await asyncio.gather(*(deliver(pid, ws) for pid, ws in list(game.clients.items())))


async def expire_player(game, pid, disconnected_at):
    await asyncio.sleep(RECONNECT_GRACE)
    async with game.lock:
        player = game.players.get(pid)
        if not player or player['connected'] or player.get('disconnected_at') != disconnected_at:
            return
        if game.started and not game.ended_at and not game.done(player):
            player['surrendered'] = True
            game.event(player['name'] + ' 已断线超时，本局记为 DNF。')
            game.check_end()
            await broadcast(game)


@app.get('/')
async def homepage():
    return FileResponse(BASE / 'static' / 'index.html', headers={'Cache-Control': 'no-cache'})


@app.get('/health')
async def health():
    return {'ok': True, 'version': VERSION}


@app.websocket('/ws')
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    pid = ''
    registered = False
    game = None
    try:
        hello = await asyncio.wait_for(ws.receive_json(), timeout=10)
        if not isinstance(hello, dict):
            await ws.close(code=1003)
            return
        token = hello.get('token')
        name = str(hello.get('name', '')).strip()[:20]
        if not isinstance(token, str) or not re.fullmatch(r'[0-9a-f]{32,64}', token) or not name:
            await ws.send_json(dict(type='error', message='请填写代号后进入系统。'))
            await ws.close()
            return
        action = hello.get('action')
        code = str(hello.get('room', '')).strip().upper()
        game = get_room(action, code)
        if game is None:
            await ws.send_json(dict(type='error', message='工程部不存在或已过期。' if action == 'join' else '工程部数量已达上限，请稍后再试。'))
            await ws.close()
            return
        pid = hashlib.sha256(f'{game.code}:{token}'.encode()).hexdigest()
        async with game.lock:
            error = None
            now = time.monotonic()
            game.kicked_until = {key: end for key, end in game.kicked_until.items() if end > now}
            remaining = game.kicked_until.get(pid, 0) - now
            if remaining > 0:
                error = f'你已被房主移出，请在 {math.ceil(remaining)} 秒后重新加入。'
            elif rooms.get(game.code) is not game:
                error = '工程部已清空，请重新创建或加入。'
            elif pid not in game.players and game.started and pid not in game.former_seats:
                error = '本局已开始，请等待朋友进入下一局后再加入。'
            elif pid not in game.players and len(game.players) >= PLAYER_LIMIT:
                error = '工程部已满（最多 8 人）。'
            if error:
                await ws.send_json(dict(type='error', message=error))
                await ws.close()
                return
            if pid not in game.players:
                game.players[pid] = dict(id=pid, name=name, order=max([p['order'] for p in game.players.values()], default=-1)+1,
                                         connected=True, ready=False, operator=None, wa=0, ac_at=None,
                                         surrendered=game.started, spectator=game.started)
            else:
                game.players[pid].update(name=name, connected=True)
            previous = game.clients.get(pid)
            game.clients[pid] = ws
            registered = True
            game.update_host()
            if previous and previous is not ws:
                await previous.close(code=4001)
            game.check_end()
            await broadcast(game)
        while True:
            msg = await ws.receive_json()
            if not isinstance(msg, dict):
                continue
            async with game.lock:
                player = game.players.get(pid)
                if not player or game.clients.get(pid) is not ws:
                    break
                action = msg.get('action')
                if action == 'ready' and not game.started:
                    player['ready'] = bool(msg.get('value', not player['ready']))
                elif action == 'kick':
                    target = msg.get('target')
                    if (pid != game.host_id or game.started or not isinstance(target, str)
                            or target == pid or target not in game.players):
                        await ws.send_json({'type': 'notice', 'message': '只能由房主在准备大厅移出其他成员。'})
                    else:
                        game.kicked_until[target] = time.monotonic() + KICK_COOLDOWN
                        game.players.pop(target)
                        game.former_seats.discard(target)
                        removed = game.clients.pop(target, None)
                        for member in game.players.values():
                            member['ready'] = False
                        if removed:
                            try:
                                await asyncio.wait_for(removed.close(code=4003), timeout=2)
                            except (TimeoutError, RuntimeError, OSError, WebSocketDisconnect):
                                pass
                elif action == 'set_note':
                    note = msg.get('note')
                    if pid == game.host_id and not game.started and isinstance(note, str) and len(note) <= 600:
                        game.note = note.strip()
                    else:
                        await ws.send_json({'type': 'notice', 'message': '仅房主可在准备阶段修改备注，最多 600 字。'})
                elif action == 'set_pool':
                    names = msg.get('pool')
                    if pid != game.host_id or game.started or not valid_pool(names):
                        await ws.send_json({'type': 'notice', 'message': '仅房主可在准备阶段保存 50～150 位干员，同一角色限选一种形态。'})
                    elif set(names) != set(game.pool):
                        game.pool = names.copy()
                        for member in game.players.values():
                            member['ready'] = False
                elif action == 'start' and pid == game.host_id and game.can_start():
                    game.begin()
                elif action == 'restart' and game.ended_at:
                    # Stale duplicate restart requests cannot reset an already waiting round.
                    game.former_seats.update(k for k, p in game.players.items() if not p['connected'])
                    game.players = {k: p for k, p in game.players.items() if p['connected']}
                    game.new_round()
                elif action == 'away' and game.started:
                    # The disconnect finalizer keeps the seat during the reconnect window.
                    await ws.close()
                    return
                elif action in ('leave', 'away'):
                    if game.started and not game.done(player):
                        player['surrendered'] = True
                        game.event(player['name'] + ' 已退出本局。')
                    game.players.pop(pid)
                    game.clients.pop(pid, None)
                    game.update_host()
                    if not game.clients:
                        game.empty_since = time.monotonic()
                    if not game.clients:
                        rooms.pop(game.code, None)
                    if not game.players:
                        game.new_round()
                    else:
                        game.check_end()
                    await broadcast(game)
                    await ws.close()
                    return
                elif action in ('guess', 'surrender', 'next') and game.started and not game.ended_at:
                    if action == 'guess' and not game.done(player):
                        guess = str(msg.get('name', '')).strip()[:40]
                        if guess:
                            right = guess == player['operator']
                            if right:
                                player['ac_at'] = time.time()
                            else:
                                player['wa'] += 1
                            elapsed = game.elapsed()
                            game.events.append(dict(time=f'{elapsed // 60:02}:{elapsed % 60:02}', text=player['name'], guess=guess, result='AC' if right else 'WA', kind='guess'))
                            game.events = game.events[-200:]
                    elif action == 'surrender' and not game.done(player):
                        player['surrendered'] = True
                        game.event(player['name'] + ' 已放弃，本局成绩为 DNF。')
                    elif action == 'next' and game.turn_id == pid:
                        game.advance()
                    game.check_end()
                await broadcast(game)
    except (WebSocketDisconnect, TimeoutError):
        pass
    except (ValueError, TypeError):
        await ws.close(code=1003)
    except Exception:
        logging.exception('WebSocket session failed')
    finally:
        if registered:
            async with game.lock:
                # An old tab must never remove a newer connection for the same player.
                if game.clients.get(pid) is ws:
                    game.clients.pop(pid, None)
                    if not game.started:
                        game.players.pop(pid, None)
                    else:
                        player = game.players[pid]
                        disconnected_at = time.monotonic()
                        player.update(connected=False, disconnected_at=disconnected_at)
                        asyncio.create_task(expire_player(game, pid, disconnected_at))
                    if not game.clients:
                        game.empty_since = time.monotonic()
                    game.update_host()
                    game.check_end()
                    await broadcast(game)
