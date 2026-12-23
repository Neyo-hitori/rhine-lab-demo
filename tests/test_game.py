import unittest
from contextlib import ExitStack
from fastapi.testclient import TestClient
import server

class GameTests(unittest.TestCase):
    def setUp(self):
        server.rooms.clear()

    def test_titles(self):
        for n, expected in [(2,['超大杯','臭中杯']), (3,['超大杯','大杯','臭中杯']), (4,['超大杯','大杯','中杯','臭中杯']), (5,['超大杯','大杯','大杯','中杯','臭中杯']), (6,['超大杯','大杯','大杯','中杯','中杯','臭中杯']), (7,['超大杯','大杯','大杯','大杯','中杯','中杯','臭中杯'])]:
            self.assertEqual([server.rank_title(i,n) for i in range(n)], expected)

    def test_pool(self):
        self.assertEqual(len(server.OPERATORS),149)
        self.assertEqual(len(set(server.OPERATORS)),149)
        for name in ['陈','德克萨斯','苇草','W','嘉维尔','羽毛笔','逻各斯','年','夕','令']:
            self.assertIn(name,server.OPERATORS)
        for name in ['维什戴尔','缄默德克萨斯','百炼嘉维尔','濯尘芙蓉','假日威龙陈']:
            self.assertNotIn(name,server.OPERATORS)

    def test_multiplayer_lifecycle(self):
        def until(ws, condition):
            for _ in range(60):
                state=ws.receive_json()
                if condition(state): return state
            self.fail('Expected update not received')
        with TestClient(server.app) as client, ExitStack() as stack:
            self.assertEqual(client.get('/health').json()['version'],'0.1.4.2')
            self.assertEqual(client.get('/operators.json').status_code,404)
            self.assertEqual(client.get('/static/assets/rhine-button.png').status_code,200)
            sockets=[]
            ids=[]
            code=""
            for i in range(4):
                ws=stack.enter_context(client.websocket_connect('/ws'));sockets.append(ws)
                ws.send_json({'token':f'{i:048x}','name':f'Player {i}','action':'join' if i else 'create','room':code})
                joined=until(ws,lambda s:len(s['players'])==i+1)
                code=joined['room']
                ids.append(joined['me'])
            game=server.rooms[code]
            for ws in sockets:ws.send_json({'action':'ready','value':True})
            until(sockets[0],lambda s:s['can_start'])
            sockets[0].send_json({'action':'start'})
            states=[until(ws,lambda s:s['started']) for ws in sockets]
            round_id=states[0]['round_id']
            self.assertEqual(len({p['operator'] for p in game.players.values()}),4)
            for i,state in enumerate(states):
                self.assertIsNone(next(p['operator'] for p in state['players'] if p['id']==ids[i]))
                self.assertTrue(all(p['operator'] for p in state['players'] if p['id']!=ids[i]))
            # Only current player can advance, but every player can guess.
            sockets[1].send_json({'action':'next'})
            st=until(sockets[1],lambda s:s['started'])
            self.assertEqual(st['turn_id'],ids[0])
            sockets[1].send_json({'action':'guess','name':'definitely wrong'})
            st=until(sockets[1],lambda s:next(p for p in s['board'] if p['id']==ids[1])['wa']==1)
            answer=game.players[ids[1]]['operator']
            sockets[1].send_json({'action':'guess','name':answer})
            st=until(sockets[1],lambda s:next(p for p in s['board'] if p['id']==ids[1])['solved'])
            p=next(p for p in st['board'] if p['id']==ids[1])
            self.assertGreaterEqual(p['penalty'],120)
            self.assertEqual(next(p['operator'] for p in st['players'] if p['id']==ids[1]),answer)
            for i in [0,2,3]:
                sockets[i].send_json({'action':'surrender'})
                st=until(sockets[i],lambda s:next(p for p in s['players'] if p['id']==ids[i])['surrendered'])
                self.assertTrue(next(p for p in st['players'] if p['id']==ids[i])['operator'])
            st=until(sockets[1],lambda s:s['finished'])
            self.assertEqual(st['board'][0]['id'],ids[1])
            self.assertIsNone(st['turn_id'])
            old_wa=game.players[ids[0]]['wa']
            sockets[0].send_json({'action':'guess','name':'wrong'})
            until(sockets[0],lambda s:s['finished'])
            self.assertEqual(game.players[ids[0]]['wa'],old_wa)
            sockets[2].send_json({'action':'restart'})
            for ws in sockets:
                st=until(ws,lambda s:not s['started'])
                self.assertNotEqual(st['round_id'],round_id)
                self.assertTrue(all(p['operator'] is None and not p['ready'] for p in st['players']))
            # Duplicate restart cannot wipe another newly started round.
            sockets[2].send_json({'action':'restart'})
            st=until(sockets[2],lambda s:not s['started'])
            new_id=st['round_id']
            for ws in sockets:ws.send_json({'action':'ready','value':True})
            until(sockets[0],lambda s:s['can_start'])
            sockets[0].send_json({'action':'start'})
            st=until(sockets[0],lambda s:s['started'])
            self.assertEqual(st['round_id'],new_id)

    def test_two_players_start_and_disconnect_skip(self):
        g=server.Game()
        for i in range(2):
            g.players[str(i)]=dict(id=str(i),name=str(i),order=i,ready=True,connected=True,operator=None,wa=0,ac_at=None,surrendered=False)
        self.assertTrue(g.can_start());g.begin();self.assertTrue(g.started)
        g.players['0']['connected']=False;g.check_end();self.assertEqual(g.turn_id,'1')
        g.players['1']['surrendered']=True;g.check_end();self.assertIsNone(g.turn_id)
        self.assertIsNone(g.ended_at) # Disconnect is not surrender; reconnect is still possible.
        g.players['0']['connected']=True;g.check_end();self.assertEqual(g.turn_id,'0')
        g.players['0']['surrendered']=True;g.check_end();self.assertIsNotNone(g.ended_at)

if __name__=='__main__':unittest.main()
