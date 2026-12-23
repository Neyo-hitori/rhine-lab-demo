import unittest
from contextlib import ExitStack

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import server


class KickTests(unittest.TestCase):
    def test_kick_permissions_cooldown_and_expiry(self):
        server.rooms.clear()
        with TestClient(server.app) as client, ExitStack() as stack:
            def connect(token, code=''):
                ws = stack.enter_context(client.websocket_connect('/ws'))
                ws.send_json(dict(action='join' if code else 'create', token=token*48, name=token, room=code))
                return ws, ws.receive_json()

            host, initial = connect('a')
            code = initial['room']
            guest, joined = connect('b', code)
            target = joined['me']
            host.receive_json()
            guest.send_json(dict(action='kick', target=initial['me']))
            self.assertEqual(guest.receive_json()['type'], 'notice')
            guest.receive_json()
            host.receive_json()
            host.send_json(dict(action='ready', value=True))
            host.receive_json()
            guest.receive_json()
            host.send_json(dict(action='kick', target=target))
            with self.assertRaises(WebSocketDisconnect) as closed:
                guest.receive_json()
            self.assertEqual(closed.exception.code, 4003)
            after = host.receive_json()
            self.assertEqual(len(after['players']), 1)
            self.assertFalse(after['players'][0]['ready'])
            _, denied = connect('b', code)
            self.assertEqual(denied['type'], 'error')
            self.assertIn('180 秒', denied['message'])
            server.rooms[code].kicked_until[target] -= server.KICK_COOLDOWN + 1
            _, allowed = connect('b', code)
            self.assertEqual(allowed['me'], target)
