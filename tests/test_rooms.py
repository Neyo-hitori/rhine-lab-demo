import re
import secrets
import unittest
from contextlib import ExitStack
from fastapi.testclient import TestClient
import server


class RoomTests(unittest.TestCase):
    def test_hundred_clients_in_25_rooms(self):
        server.rooms.clear()
        with TestClient(server.app) as client, ExitStack() as stack:
            codes = set()
            groups = []

            def connect(action, room='', name='player'):
                ws = stack.enter_context(client.websocket_connect('/ws'))
                ws.send_json(dict(action=action, room=room, token=secrets.token_hex(24), name=name))
                return ws, ws.receive_json()

            def receive(ws, predicate):
                for _ in range(40):
                    state = ws.receive_json()
                    if predicate(state):
                        return state
                self.fail('Expected state not received')

            for i in range(25):
                host, state = connect('create', name=f'host-{i}')
                code = state['room']
                self.assertRegex(code, r'^RL-[A-Z2-9]{4}$')
                self.assertNotIn(code, codes)
                codes.add(code)
                self.assertEqual(state['host_id'], state['me'])
                group = [host]
                for j in range(3):
                    guest, joined = connect('join', code, f'guest-{i}-{j}')
                    self.assertEqual(joined['room'], code)
                    self.assertEqual(len(joined['players']), j+2)
                    self.assertIn(f'host-{i}', [p['name'] for p in joined['players']])
                    group.append(guest)
                groups.append((code, group))
                # Open early rooms while later rooms are still being created.
                if i % 2 == 0:
                    host.send_json({'action':'start'})
                    receive(host, lambda s: len(s['players']) == 4)
                    for ws in group:
                        ws.send_json({'action':'ready','value':True})
                    ready = receive(host, lambda s: s['can_start'])
                    self.assertFalse(ready['started'])
                    group[-1].send_json({'action':'start'})
                    refused = receive(group[-1], lambda s:s['can_start'])
                    self.assertFalse(refused['started'])
                    host.send_json({'action':'start'})
                    started = receive(host, lambda s:s['started'])
                    self.assertIsNone(next(p['operator'] for p in started['players'] if p['id']==started['me']))
                    self.assertEqual(len({p['operator'] for p in started['players'] if p['id']!=started['me']}),3)
                    self.assertEqual(started['room'], code)
            self.assertEqual(len(server.rooms),25)
            self.assertEqual(sum(len(room.clients) for room in server.rooms.values()),100)
            for i,(code,group) in enumerate(groups):
                self.assertEqual(server.rooms[code].started, i % 2 == 0)
                self.assertEqual(len(server.rooms[code].players),4)
            host=groups[1][1][0]
            guest=groups[1][1][1]
            host.send_json({'action':'leave'})
            state=receive(guest, lambda s:len(s['players'])==3 and all(p['name']!='host-1' for p in s['players']))
            self.assertEqual(state['host_id'],state['me'])

    def test_expiry_and_capacity(self):
        server.rooms.clear()
        expired=server.get_room('create','')
        expired.empty_since -= server.EMPTY_TTL + 1
        self.assertIsNone(server.get_room('join',expired.code))
        self.assertNotIn(expired.code,server.rooms)

if __name__ == '__main__':
    unittest.main()
