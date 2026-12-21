import socket
import unittest

import requests
from sqlalchemy import inspect

from app.db.session import Base
from support import OutsideConnectionBlocked, create_schema, memory_engine


class NetworkGuardTests(unittest.TestCase):
    def test_outside_hosts_are_blocked_loudly(self) -> None:
        with self.assertRaisesRegex(OutsideConnectionBlocked, "api.deezer.com"):
            requests.get("https://api.deezer.com/track/1", timeout=1)
        # 192.0.2.0/24 is reserved for documentation and never routed.
        for connect in ("connect", "connect_ex"):
            with self.subTest(connect), socket.socket() as sock:
                with self.assertRaisesRegex(OutsideConnectionBlocked, "192.0.2.1"):
                    getattr(sock, connect)(("192.0.2.1", 80))

    def test_this_machine_stays_reachable(self) -> None:
        with socket.create_server(("127.0.0.1", 0)) as server:
            with socket.create_connection(("localhost", server.getsockname()[1]), timeout=2):
                pass


class CreateSchemaTests(unittest.TestCase):
    def test_every_table_exists_and_an_existing_database_is_never_overwritten(self) -> None:
        engine = memory_engine()
        self.addCleanup(engine.dispose)
        self.assertEqual(set(inspect(engine).get_table_names()), set(Base.metadata.tables))
        with self.assertRaisesRegex(ValueError, "overwrite"):
            create_schema(engine)


if __name__ == "__main__":
    unittest.main()
