"""Protect process identity, conflict handling, and partial startup cleanup."""

import argparse
import errno
import json
import os
import signal
import socket
import subprocess
import sys
from pathlib import Path
from urllib.request import urlopen

import pytest

from scripts import serve_all as launcher
from scripts.serve_tutorials import create_app


def test_stop_retains_a_reused_pid(tmp_path, monkeypatch):
    monkeypatch.setattr(launcher, "RECORD", tmp_path / "processes.json")
    monkeypatch.setattr(launcher, "identity", lambda _: "new-identity")
    monkeypatch.setattr(os, "killpg", lambda *_: pytest.fail("A reused PID must not be signalled"))
    launcher.stop([{"name": "old", "pgid": 123, "members": [{"pid": 123, "identity": "old-identity"}]}])
    assert json.loads(launcher.RECORD.read_text()) == []


@pytest.mark.parametrize(("configured_host", "expected_bind", "expected_url"), [
    (None, "127.0.0.2", "http://design.test:6013"),
    ("127.0.0.1", "127.0.0.1", "http://127.0.0.1:6013"),
])
def test_assistant_uses_effective_bind_for_start_and_readiness(
    tmp_path, monkeypatch, configured_host, expected_bind, expected_url,
):
    monkeypatch.setattr(launcher, "STATE", tmp_path)
    monkeypatch.setattr(launcher, "RECORD", tmp_path / "processes.json")
    monkeypatch.setattr(launcher, "primary_ipv4", lambda: "127.0.0.2")
    children = []
    port_checks = []
    readiness_checks = []
    real_popen = subprocess.Popen

    def popen(*_, **kwargs):
        child = real_popen([sys.executable, "-c", "import time; time.sleep(60)"], **kwargs)
        children.append(child)
        return child

    monkeypatch.setattr(subprocess, "Popen", popen)
    monkeypatch.setattr(launcher, "check_port", port_checks.append)
    monkeypatch.setattr(launcher, "wait_ready", lambda child, record, endpoint: readiness_checks.append(endpoint))
    launch = launcher.read_options(argparse.Namespace(
        services="assistant", public_host="design.test", host=configured_host,
    ))
    try:
        launcher.launch_once(launch, launch.config)
        record, = launcher.read_records()
        assert record["url"] == expected_url
        assert record["checks"] == [f"http://{expected_bind}:6013/readyz/launcher"]
        assert port_checks[0]["host"] == expected_bind
        assert readiness_checks == port_checks
        if configured_host is None:
            assert record["command"][-3:] == ["--host", expected_bind, "--no-open"]
            snapshot = json.loads(Path(record["config"]).read_text())
            assert snapshot["ai_assistant"]["ui"]["host"] == "0.0.0.0"
        else:
            assert "--host" not in record["command"]
    finally:
        launcher.stop(launcher.read_records())
        for child in children:
            child.wait(timeout=5)


def test_selected_verification_planner_defaults_to_lan_and_honors_overrides(tmp_path):
    custom = tmp_path / "services.json"
    custom.write_text(json.dumps({
        "verification_planner": {surface: {"host": "127.0.0.2"} for surface in ("service", "ui")},
    }))
    toml = tmp_path / "launcher.toml"
    toml.write_text('host = "127.0.0.1"\n')
    for options, expected in [
        ({}, "0.0.0.0"),
        ({"service_config": custom}, "127.0.0.2"),
        ({"launcher_config": toml}, "127.0.0.1"),
        ({"service_config": custom, "host": "127.0.0.1"}, "127.0.0.1"),
    ]:
        launch = launcher.read_options(argparse.Namespace(services="verification", **options))
        config = launch.config["verification_planner"]
        assert config["service"]["host"] == config["ui"]["host"] == expected


def test_occupied_address_reports_pid_and_retains_listener():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        with pytest.raises(RuntimeError) as error:
            launcher.check_port({"host": "127.0.0.1", "port": port})
        assert f"127.0.0.1:{port}" in str(error.value)
        assert str(os.getpid()) in str(error.value)
        assert listener.getsockname()[1] == port


def test_partial_start_stops_only_created_groups(tmp_path, monkeypatch):
    monkeypatch.setattr(launcher, "STATE", tmp_path)
    monkeypatch.setattr(launcher, "RECORD", tmp_path / "processes.json")
    ready = []
    monkeypatch.setattr(launcher, "wait_ready", lambda _child, record, _endpoint: ready.append(record["name"]))
    real_popen = subprocess.Popen
    children = []

    def popen(*_, **kwargs):
        if len(children) == 2:
            assert ready == ["Spec Catalog", "Spec Editor"]
            raise OSError("fixture startup failure")
        child = real_popen([sys.executable, "-c", "import time; time.sleep(60)"],
                           start_new_session=True, stdout=kwargs["stdout"], stderr=kwargs["stderr"])
        children.append(child)
        return child

    unrelated = real_popen([sys.executable, "-c", "import time; time.sleep(60)"], start_new_session=True)
    monkeypatch.setattr(subprocess, "Popen", popen)
    args = argparse.Namespace(services="spec,circuit", host="127.0.0.1", public_host="design.test",
                              port_range="31000-31030", spec_root=tmp_path)
    try:
        with pytest.raises(RuntimeError, match=r"Circuit service.*fixture startup failure.*log"):
            launcher.start(launcher.read_options(args))
        assert all(child.poll() is not None for child in children)
        assert unrelated.poll() is None
        assert json.loads(launcher.RECORD.read_text()) == []
        snapshot = next(tmp_path.glob("run_*/services.json"))
        assert Path(json.loads(snapshot.read_text())["logging"]["file"]).is_absolute()
    finally:
        os.killpg(unrelated.pid, signal.SIGTERM)
        unrelated.wait()


def test_stop_uses_records_after_configuration_changes(tmp_path, monkeypatch):
    monkeypatch.setattr(launcher, "RECORD", tmp_path / "processes.json")
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], start_new_session=True)
    record = {"name": "recorded", "pgid": child.pid, "members": [{"pid": child.pid, "identity": launcher.identity(child.pid)}]}
    monkeypatch.setattr(launcher, "resolve_config", lambda *_: pytest.fail("Stop must not read current configuration"))
    try:
        launcher.stop([record])
        assert child.wait(timeout=5) == -signal.SIGTERM
    finally:
        if child.poll() is None:
            child.kill()
            child.wait()


@pytest.mark.parametrize(("request_ids", "expected"), [
    (None, ("catalog", "spec", "circuit", "circuit-ui", "assistant")),
    ("circuit,spec,catalog", ("catalog", "spec", "circuit", "circuit-ui")),
    ("assistant", ("assistant",)),
    ("verification,logs,tutorials", ("verification", "logs", "tutorials")),
    ("all", tuple(launcher.LISTENERS)),
])
def test_service_selection(request_ids, expected):
    assert launcher.read_options(argparse.Namespace(services=request_ids)).selected == expected


@pytest.mark.parametrize("selection", ["unknown", "all,spec", "spec,"])
def test_invalid_service_selection(selection):
    with pytest.raises(ValueError, match="Unknown services"):
        launcher.read_options(argparse.Namespace(services=selection))


def test_toml_paths_and_cli_precedence(tmp_path, monkeypatch):
    launcher_file = tmp_path / "launcher.toml"
    launcher_file.write_text("""
services = ["assistant"]
service_config = "shared.json"
spec_root = "."
host = "127.0.0.1"
public_host = "file.test"
require_designer_approval = true
[ports]
assistant = 6858
""")
    (tmp_path / "shared.json").write_text('{"activities":{"scratch_root":"local-generated"}}')
    monkeypatch.chdir(tmp_path.parent)
    launch = launcher.read_options(argparse.Namespace(
        launcher_config=launcher_file, assistant_port=6859, public_host="cli.test",
        require_designer_approval=False,
    ))
    assert launch.selected == ("assistant",)
    assert launch.config["public_host"] == "cli.test"
    assert launch.config["spec_editor"]["spec_root"] == str(tmp_path)
    assert launch.config["activities"]["scratch_root"] == str(tmp_path / "local-generated")
    assert launch.config["ai_assistant"]["ui"]["port"] == 6859
    assert not launch.require_designer_approval
    assert "--no-open" in launcher.command_for("assistant", launch, {}, tmp_path / "resolved.json")


@pytest.mark.parametrize(("spec_host", "host_override", "expected_bind", "expected_browser_host"), [
    (None, None, "0.0.0.0", "design.test"),
    ("127.0.0.2", None, "127.0.0.2", "127.0.0.2"),
    ("127.0.0.2", "127.0.0.1", "127.0.0.1", "127.0.0.1"),
])
def test_tutorials_use_spec_editor_host(tmp_path, spec_host, host_override, expected_bind, expected_browser_host):
    settings = {"public_host": "design.test"}
    if spec_host is not None:
        settings["spec_editor"] = {surface: {"host": spec_host} for surface in ("service", "ui")}
    path = tmp_path / "services.json"
    path.write_text(json.dumps(settings))
    launch = launcher.read_options(argparse.Namespace(services="tutorials", service_config=path, host=host_override))
    endpoint = launcher.LISTENERS["tutorials"].endpoint(launch.config)
    assert endpoint["host"] == expected_bind
    assert launcher.endpoint_url(endpoint, launch.config["public_host"]) == f"http://{expected_browser_host}:6018"


def test_range_skips_occupied_and_reserves_fixed_ports(tmp_path):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        occupied = listener.getsockname()[1]
        launch = launcher.read_options(argparse.Namespace(
            services="spec,circuit", host="127.0.0.1", spec_root=tmp_path,
            port_range=f"{occupied}-{occupied + 30}", circuit_ui_port=occupied + 1,
        ))
        config = launcher.assign_ports(launch, set())
        assigned = [launcher.LISTENERS[key].endpoint(config)["port"] for key in launch.selected]
        assert assigned[-1] == occupied + 1
        assert assigned[:-1] == sorted(set(assigned[:-1]))
        assert min(assigned[:-1]) > occupied + 1
        assert config["spec_editor"]["ui"]["port"] == config["spec_editor"]["service"]["port"]
        assert config["spec_catalog"]["ui"]["port"] == config["spec_catalog"]["service"]["port"]
        assert listener.fileno() >= 0


def test_exhausted_range_and_fixed_conflict():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        options = {"services": "tutorials", "host": "127.0.0.1"}
        dynamic = launcher.read_options(argparse.Namespace(**options, port_range=f"{port}-{port}"))
        with pytest.raises(RuntimeError, match="No available port for Tutorials"):
            launcher.assign_ports(dynamic, set())
        fixed = launcher.read_options(argparse.Namespace(**options, tutorials_port=port))
        with pytest.raises(RuntimeError, match="Tutorials: Cannot bind"):
            launcher.assign_ports(fixed, set())


def test_retries_with_a_fresh_snapshot_after_bind_race(tmp_path, monkeypatch):
    monkeypatch.setattr(launcher, "STATE", tmp_path)
    monkeypatch.setattr(launcher, "RECORD", tmp_path / "processes.json")
    original = launcher.wait_ready
    attempts = []

    def wait_ready(child, record, endpoint):
        attempts.append((child, record))
        if len(attempts) == 1:
            raise launcher.PortUnavailable(endpoint, OSError(errno.EADDRINUSE, "test bind race"))
        original(child, record, endpoint)

    monkeypatch.setattr(launcher, "wait_ready", wait_ready)
    launch = launcher.read_options(argparse.Namespace(services="tutorials", host="127.0.0.1", port_range="42000-42030"))
    try:
        launcher.start(launch)
        old, new = attempts
        assert old[0].poll() is not None
        assert old[1]["config"] != new[1]["config"]
        assert old[1]["port"] < new[1]["port"]
        with urlopen(new[1]["url"] + "/tutorials/", timeout=5) as response:
            assert response.status == 200
        assert launcher.status(launcher.read_records()) == 0
    finally:
        launcher.stop(launcher.read_records())


def test_dry_run_and_invalid_restart_have_no_side_effects(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(launcher, "STATE", tmp_path / "state")
    monkeypatch.setattr(launcher, "stop", lambda _: pytest.fail("must preserve running processes"))
    assert launcher.main(["start", "--services", "circuit", "--port-range", "42000-42030", "--dry-run"]) == 0
    assert "Added dependency: Spec Catalog" in capsys.readouterr().out
    assert not launcher.STATE.exists()
    with pytest.raises(ValueError, match="Invalid video release"):
        launcher.main(["restart", "--services", "tutorials", "--video-release", str(tmp_path)])


def test_tutorials_serve_written_guides_without_videos():
    from starlette.testclient import TestClient

    with TestClient(create_app()) as client:
        assert "No video release is configured." in client.get("/").text
        assert client.get("/tutorials/").status_code == 200
        assert client.get("/tutorials/assets/tutorials.css").status_code == 200
        assert client.get("/videos/").status_code == 404


def test_tutorial_release_media_ranges_and_scope(tmp_path):
    from starlette.testclient import TestClient

    release = tmp_path / "release"
    release.mkdir()
    for name in ("index.html", "watch.html", "styles.css", "manifest.json"):
        (release / name).write_text(name)
    media = release / "media/pilot"
    media.mkdir(parents=True)
    (media / "pilot.mp4").write_bytes(b"0123456789")
    (media / "pilot.vtt").write_text("WEBVTT")
    secret = tmp_path / "private.txt"
    secret.write_text("private")
    (release / "outside.txt").symlink_to(secret)
    with TestClient(create_app(release)) as client:
        assert 'href="/videos/"' in client.get("/").text
        assert client.get("/videos/").text == "index.html"
        assert client.get("/videos/watch.html?episode=pilot").text == "watch.html"
        assert client.get("/videos/tutorials/01-first-spec.html").status_code == 200
        url = "/videos/media/pilot/pilot.mp4"
        result = client.get(url, headers={"Range": "bytes=2-4"})
        assert result.status_code == 206
        assert result.content == b"234"
        assert result.headers["content-range"] == "bytes 2-4/10"
        assert client.head(url).headers["content-type"] == "video/mp4"
        assert client.get("/videos/media/pilot/pilot.vtt").headers["content-type"].startswith("text/vtt")
        for path in ("/README.md", "/videos/outside.txt", "/videos/%2e%2e/private.txt", "/videos/media/"):
            assert client.get(path).status_code == 404
