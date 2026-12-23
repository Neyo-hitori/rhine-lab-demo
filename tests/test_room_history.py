import unittest
from fastapi.testclient import TestClient
import server


class RoomHistoryTests(unittest.TestCase):
    def test_away_restart_preserves_room_settings_and_history(self):
        server.rooms.clear()
        with TestClient(server.app) as client, client.websocket_connect('/ws') as host:
            host.send_json(dict(action='create', token='a'*48, name='房主'))
            initial = host.receive_json()
            code = initial['room']
            pool = initial['pool'][:55]

            def until(ws, predicate):
                for _ in range(30):
                    msg = ws.receive_json()
                    if predicate(msg):
                        return msg
                self.fail('Expected room update')

            def join(ws):
                ws.send_json(dict(action='join', token='b'*48, name='成员', room=code))
                return ws.receive_json()

            with client.websocket_connect('/ws') as member:
                first = join(member)
                host.send_json(dict(action='set_pool', pool=pool))
                host.send_json(dict(action='set_note', note='跨局备注'))
                host.send_json(dict(action='ready', value=True))
                member.send_json(dict(action='ready', value=True))
                until(host, lambda msg: msg.get('can_start'))
                host.send_json(dict(action='start'))
                active = until(host, lambda msg: msg.get('started'))
                identity = next(p['operator'] for p in active['players'] if p['id']==first['me'])
                member.send_json(dict(action='guess', name='wrong guess'))
                until(member, lambda msg: any(p['id']==first['me'] and p['wa']==1 for p in msg.get('board', [])))
                member.send_json(dict(action='away'))
            with client.websocket_connect('/ws') as member:
                restored = join(member)
                self.assertEqual(restored['me'], first['me'])
                self.assertEqual(restored['round_id'], active['round_id'])
                self.assertEqual(next(p['wa'] for p in restored['board'] if p['id']==restored['me']),1)
                member.send_json(dict(action='guess', name=identity))
                host.send_json(dict(action='surrender'))
                final = until(host, lambda msg: msg.get('finished'))
                self.assertEqual(final['total_board'][0]['ac'],1)
                self.assertGreaterEqual(final['total_board'][0]['penalty'],120)
                first_draw = set(server.rooms[code].last_draw)
                host.send_json(dict(action='restart'))
                waiting = until(host, lambda msg: not msg['started'])
                self.assertEqual(waiting['note'],'跨局备注')
                self.assertEqual(waiting['pool'],pool)
                self.assertEqual(waiting['total_board'],final['total_board'])
                host.send_json(dict(action='ready', value=True))
                member.send_json(dict(action='ready', value=True))
                until(host, lambda msg: msg.get('can_start'))
                host.send_json(dict(action='start'))
                until(host, lambda msg: msg.get('started'))
                second_draw = {server.FAMILY[p['operator']] for p in server.rooms[code].players.values()}
                self.assertFalse(first_draw & second_draw)

    def test_expired_member_returns_after_next_start(self):
        from contextlib import ExitStack
        from unittest.mock import patch
        server.rooms.clear()
        with patch.object(server, 'RECONNECT_GRACE', 0), TestClient(server.app) as client, ExitStack() as stack:
            def connect(token, code=''):
                ws = stack.enter_context(client.websocket_connect('/ws'))
                ws.send_json(dict(action='join' if code else 'create', token=token*48, name=token, room=code))
                return ws, ws.receive_json()

            def until(ws, predicate):
                for _ in range(40):
                    msg = ws.receive_json()
                    if predicate(msg):
                        return msg
                self.fail('Expected room update')

            def start(players):
                for ws in players:
                    ws.send_json(dict(action='ready',value=True))
                until(host,lambda s:s.get('can_start'))
                host.send_json(dict(action='start'))
                return until(host,lambda s:s.get('started'))

            host,initial=connect('a')
            code=initial['room']
            other,_=connect('c',code)
            guest,old=connect('b',code)
            start([host,other,guest])
            guest.send_json(dict(action='away'))
            until(host,lambda s:any(p['id']==old['me'] and p['surrendered'] for p in s.get('players',[])))
            restored,view=connect('b',code)
            self.assertEqual(view['me'],old['me'])
            self.assertTrue(next(p['surrendered'] for p in view['players'] if p['id']==old['me']))
            restored.send_json(dict(action='away'))
            until(host,lambda s:any(p['id']==old['me'] and not p['connected'] for p in s.get('players',[])))
            for ws in (host,other):
                ws.send_json(dict(action='surrender'))
            until(host,lambda s:s.get('finished'))
            host.send_json(dict(action='restart'))
            until(host,lambda s:not s['started'])
            active=start([host,other])
            _,view=connect('b',code)
            self.assertEqual(view['me'],old['me'])
            self.assertEqual(view['round_id'],active['round_id'])
            self.assertTrue(next(p['spectator'] for p in view['players'] if p['id']==old['me']))
