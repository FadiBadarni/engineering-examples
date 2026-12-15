"""Only a fresh, private cluster can be used by this test suite."""

import secrets
import socket
import subprocess
from collections.abc import Iterator
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest
from sqlalchemy import URL, Engine, create_engine, text


@pytest.fixture(scope="session")
def cluster() -> Iterator[Engine]:
    with TemporaryDirectory(prefix="booking-api-") as directory:
        root = Path(directory)
        data = root / "data"
        password = secrets.token_urlsafe(32)
        bootstrap = root / "bootstrap"
        bootstrap.write_text(password + "\n", encoding="ascii")
        subprocess.run(
            [
                "initdb",
                "-D",
                str(data),
                "-U",
                "fixture",
                "-A",
                "scram-sha-256",
                f"--pwfile={bootstrap}",
                "--encoding=UTF8",
                "--locale=C",
                "--no-sync",
            ],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        bootstrap.unlink()
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        ctl = ["pg_ctl", "-D", str(data), "-w"]
        with (data / "postgresql.conf").open("a", encoding="ascii") as conf:
            conf.write("\nlisten_addresses='127.0.0.1'\nunix_socket_directories=''\n")
            conf.write(f"port={port}\ntimezone='UTC'\n")
        log = root / "server.log"
        try:
            startup = subprocess.run([*ctl, "-l", str(log), "start"], check=False)
            if startup.returncode:
                raise RuntimeError(log.read_text(errors="replace"))
            url = URL.create(
                "postgresql+psycopg",
                username="fixture",
                password=password,
                host="127.0.0.1",
                port=port,
                database="postgres",
            )
            engine = create_engine(url, connect_args={"hostaddr": "127.0.0.1"})
            try:
                with engine.begin() as conn:
                    active = conn.execute(text("SHOW data_directory")).scalar_one()
                    if not data.samefile(active):
                        raise RuntimeError("Refusing to use a different PostgreSQL cluster")
                    conn.execute(text("CREATE EXTENSION btree_gist"))
                yield engine
            finally:
                engine.dispose()
        finally:
            if (data / "postmaster.pid").exists():
                subprocess.run([*ctl, "-m", "fast", "stop"], check=True)
