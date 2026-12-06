"""Launch selected spec2hw services with a shared configuration snapshot."""

from __future__ import annotations

import argparse
import errno
import fcntl
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
import tomllib
from contextlib import ExitStack, contextmanager
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from urllib.request import HTTPRedirectHandler, ProxyHandler, build_opener
from uuid import uuid4

from spec2gds_runtime.service_config import endpoint_url, primary_ipv4, resolve_config, validate_host, validate_port

if __package__:
    from .serve_tutorials import validate_video_release
else:
    from serve_tutorials import validate_video_release

ROOT = Path(__file__).resolve().parents[1]
STATE = ROOT / "temp" / "TEMP_serve-all"
RECORD = STATE / "processes.json"


def identity(pid: int, *, include_zombie: bool = False) -> str | None:
    """Linux start time prevents a reused PID from matching a saved process."""
    try:
        fields = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
        return None if fields[0] == "Z" and not include_zombie else fields[19]
    except (OSError, IndexError):
        return None


def members(group: int) -> list[dict]:
    result = []
    for entry in Path("/proc").iterdir():
        if entry.name.isdigit():
            pid = int(entry.name)
            try:
                if os.getpgid(pid) == group and (stamp := identity(pid)):
                    result.append({"pid": pid, "identity": stamp})
            except ProcessLookupError:
                pass
    return result


def tracked(record: dict) -> bool:
    for item in record["members"]:
        try:
            if item["identity"] and identity(item["pid"]) == item["identity"] and os.getpgid(item["pid"]) == record["pgid"]:
                return True
        except ProcessLookupError:
            pass
    return False


def save(records: list[dict]) -> None:
    temporary = RECORD.with_suffix(".new")
    temporary.write_text(json.dumps(records, indent=2) + "\n")
    temporary.replace(RECORD)


def stop(records: list[dict]) -> None:
    for record in reversed(records):
        if not tracked(record):
            continue
        current = members(record["pgid"])
        if not tracked(record):
            continue
        record = {**record, "members": current}
        try:
            os.killpg(record["pgid"], signal.SIGTERM)
        except ProcessLookupError:
            continue
        deadline = time.monotonic() + 5
        while tracked(record) and time.monotonic() < deadline:
            time.sleep(0.1)
        if tracked(record):
            try:
                os.killpg(record["pgid"], signal.SIGKILL)
            except ProcessLookupError:
                pass
        print(f"Stopped {record['name']}.")
    save([])


@dataclass(frozen=True)
class Listener:
    name: str
    service: str
    section: str
    surfaces: tuple[str, ...]
    checks: tuple[str, ...]
    command: tuple[str, ...]
    directory: str = "."

    def endpoint(self, config: dict) -> dict:
        return config[self.section][self.surfaces[0]]

    def browser_endpoint(self, config: dict) -> dict:
        return config[self.section][self.surfaces[-1]]


LISTENERS = {
    "catalog": Listener("Spec Catalog", "catalog", "spec_catalog", ("service", "ui"),
                        ("/api/spec-catalog/v1/health",),
                        ("uv", "run", "--package", "spec-catalog-service", "--no-sync", "spec2gds-catalog-service")),
    "spec": Listener("Spec Editor", "spec", "spec_editor", ("service", "ui"),
                     ("/health", "/catalog/capabilities"), ("uv", "run", "--no-sync", "spec2gds-server")),
    "circuit": Listener("Circuit service", "circuit", "circuit_designer", ("service",),
                        ("/api/circuit-designer/v1/health",), ("npm", "run", "service", "--"), "circuit-designer"),
    "circuit-ui": Listener("Circuit Designer", "circuit", "circuit_designer", ("ui",),
                           ("/api/circuit-designer/v1/health",), ("npm", "run", "dev:standalone", "--"), "circuit-designer"),
    "assistant": Listener("AI Assistant", "assistant", "ai_assistant", ("service", "ui"),
                          ("/readyz/launcher",), ("npm", "run", "dev", "--"), "ai-assistant"),
    "verification": Listener("Verification Planner", "verification", "verification_planner", ("service", "ui"),
                             ("/api/verification/v1/health",), ("uv", "run", "--no-sync", "verification-planner")),
    "logs": Listener("Log Viewer", "logs", "logging", ("viewer",),
                     ("/health",), ("uv", "run", "--no-sync", "spec2gds-log-viewer")),
    "tutorials": Listener("Tutorials", "tutorials", "tutorials", ("listener",),
                          ("/health",), (sys.executable, str(ROOT / "scripts/serve_tutorials.py"))),
}
SERVICES = tuple(key for key in LISTENERS if key != "circuit-ui")
DEFAULT_SERVICES = ("spec", "circuit", "assistant", "catalog")
CATALOG_CONSUMERS = {"spec", "circuit"}
CONFIG_PATH = ROOT / "config" / "serve-all.toml"
PATH_OPTIONS = ("service_config", "spec_root", "video_release")


@dataclass
class Launch:
    requested: tuple[str, ...]
    selected: tuple[str, ...]
    config: dict
    fixed: dict[str, int]
    port_range: range | None
    video_release: Path | None
    require_designer_approval: bool
    assistant_bind_host: str | None

    def bind_endpoint(self, key: str, config: dict) -> dict:
        endpoint = LISTENERS[key].endpoint(config)
        if key == "assistant" and self.assistant_bind_host is not None:
            return {**endpoint, "host": self.assistant_bind_host}
        return endpoint


def select_services(values: str | list[str] | tuple[str, ...]) -> tuple[str, ...]:
    if isinstance(values, str):
        values = values.split(",")
    if not isinstance(values, (list, tuple)) or not values or any(not isinstance(item, str) for item in values):
        raise ValueError("Select at least one service.")
    selected = tuple(dict.fromkeys(item.strip() for item in values))
    if selected == ("all",):
        return SERVICES
    if invalid := set(selected).difference(SERVICES):
        raise ValueError(f"Unknown services: {', '.join(sorted(invalid))}. Choose from {', '.join(SERVICES)}, or use all.")
    return selected


def parse_port_range(value: str | None) -> range | None:
    if value is None:
        return None
    try:
        first, last = map(int, value.split("-"))
        validate_port(first)
        validate_port(last)
        if first <= last:
            return range(first, last + 1)
    except (AttributeError, ValueError):
        pass
    raise ValueError("Use a port range such as 6100-6120 with ascending bounds between 1 and 65535.")


def read_options(args: argparse.Namespace) -> Launch:
    explicit = vars(args)
    path = explicit.get("launcher_config")
    source = path.expanduser().resolve() if path is not None else CONFIG_PATH
    settings = tomllib.loads(source.read_text(encoding="utf-8")) if path is not None or source.exists() else {}
    supported = {"services", "port_range", "ports", "host", "public_host", "require_designer_approval", *PATH_OPTIONS}
    if unknown := settings.keys() - supported:
        raise ValueError(f"Unknown launcher settings in {source}: {', '.join(sorted(unknown))}.")

    def option(key: str, default=None):
        return explicit[key] if explicit.get(key) is not None else settings.get(key, default)

    def file_option(key: str) -> Path | None:
        value = option(key)
        if value is None:
            return None
        if not isinstance(value, (str, Path)) or not str(value).strip():
            raise ValueError(f"{key} must be a path.")
        parent = Path.cwd() if explicit.get(key) is not None else source.parent
        return (parent / Path(value).expanduser()).resolve()

    requested = select_services(option("services", DEFAULT_SERVICES))
    selected_services = set(requested)
    if CATALOG_CONSUMERS & selected_services:
        selected_services.add("catalog")
    selected = tuple(key for key, listener in LISTENERS.items() if listener.service in selected_services)
    port_range = parse_port_range(option("port_range"))
    fixed = settings.get("ports", {})
    if not isinstance(fixed, dict) or fixed.keys() - LISTENERS.keys():
        raise ValueError("ports must be a table with listener IDs from --help.")
    fixed = dict(fixed)
    for key in LISTENERS:
        if (value := explicit.get(key.replace("-", "_") + "_port")) is not None:
            fixed[key] = value
    for port in fixed.values():
        validate_port(port)
    if port_range is not None:
        pinned = {port for key, port in fixed.items() if key in selected and port in port_range}
        if len(port_range) - len(pinned) < len(set(selected) - fixed.keys()):
            raise ValueError("Port range is too small for the selected listeners and fixed ports.")

    host = option("host")
    if host is not None:
        host = validate_host(host, "host")
    public_host = option("public_host")
    overrides = {"public_host": public_host} if public_host is not None else {}
    for key, listener in LISTENERS.items():
        fields = {name: value for name, value in (("host", host), ("port", fixed.get(key))) if value is not None}
        for surface in listener.surfaces:
            overrides.setdefault(listener.section, {})[surface] = fields.copy()
    spec_root = file_option("spec_root")
    if spec_root is not None:
        overrides["spec_editor"]["spec_root"] = str(spec_root)
    service_config = file_option("service_config")
    if "verification" in selected and service_config is None and host is None:
        for surface in LISTENERS["verification"].surfaces:
            overrides["verification_planner"][surface]["host"] = "0.0.0.0"
    config = resolve_config(service_config, overrides=overrides)
    config["tutorials"]["listener"] = {
        "scheme": "http",
        "base_path": "",
        "host": config["spec_editor"]["service"]["host"],
        "port": fixed.get("tutorials", 6018),
    }
    root = Path(config["spec_editor"]["spec_root"])
    if ("spec" in selected or spec_root is not None and "assistant" in selected) and not root.is_dir():
        if spec_root is not None or root.name != "specs" or root.exists():
            raise ValueError(f"Spec root must be an existing directory: {root}.")
    video_release = file_option("video_release")
    if "tutorials" in selected:
        validate_video_release(video_release)
    approval = option("require_designer_approval", False)
    if type(approval) is not bool:
        raise ValueError("require_designer_approval must be true or false.")
    assistant_bind_host = None
    if "assistant" in selected and LISTENERS["assistant"].endpoint(config)["host"] in ("0.0.0.0", "::"):
        assistant_bind_host = primary_ipv4()
    launch = Launch(requested, selected, config, fixed, port_range, video_release, approval, assistant_bind_host)
    validate_addresses(launch)
    return launch


def bind_addresses(endpoint: dict) -> set:
    host, port = endpoint["host"], endpoint["port"]
    try:
        addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as error:
        raise ValueError(f"Cannot resolve listener host {host}: {error}.") from error
    return {(family, address) for family, _, _, _, address in addresses}


def validate_addresses(launch: Launch) -> None:
    seen = set()
    for key in launch.selected:
        listener = LISTENERS[key]
        addresses = bind_addresses(launch.bind_endpoint(key, launch.config))
        if launch.port_range is not None and key not in launch.fixed:
            continue
        for family, address in addresses:
            any_host = "0.0.0.0" if family == socket.AF_INET else "::"
            if any(family == other_family and address[1] == other[1]
                   and (address == other or any_host in (address[0], other[0]))
                   for other_family, other in seen):
                raise ValueError(f"Two listeners use {address[0]}:{address[1]} ({listener.name}).")
        seen.update(addresses)


def lsof(port: int, *, fields: bool = False) -> str:
    try:
        return subprocess.run(
            ["lsof", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", *(["-Fp"] if fields else [])],
            capture_output=True, text=True, timeout=5,
        ).stdout
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return ""


class PortUnavailable(RuntimeError):
    """A listener holds the requested port."""

    def __init__(self, endpoint: dict, cause: OSError):
        self.port = endpoint["port"]
        super().__init__(f"Cannot bind {endpoint['host']}:{self.port}: {cause}.")

    def __str__(self) -> str:
        report = lsof(self.port)
        return f"{super().__str__()}\n{report.rstrip()}" if report else super().__str__()


@contextmanager
def reserve_port(endpoint: dict):
    with ExitStack() as sockets:
        try:
            for family, address in bind_addresses(endpoint):
                probe = sockets.enter_context(socket.socket(family, socket.SOCK_STREAM))
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                if family == socket.AF_INET6:
                    probe.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
                probe.bind(address)
                probe.listen()
        except OSError as error:
            if error.errno == errno.EADDRINUSE:
                raise PortUnavailable(endpoint, error) from error
            raise RuntimeError(f"Cannot bind {endpoint['host']}:{endpoint['port']}: {error}") from error
        yield


def check_port(endpoint: dict) -> None:
    with reserve_port(endpoint):
        pass


def assign_ports(launch: Launch, excluded: set[int]) -> dict:
    config = deepcopy(launch.config)
    with ExitStack() as reservations:
        pinned = {key for key in launch.selected if launch.port_range is None or key in launch.fixed}
        for key in launch.selected:
            if key in pinned:
                listener = LISTENERS[key]
                try:
                    reservations.enter_context(reserve_port(launch.bind_endpoint(key, config)))
                except RuntimeError as error:
                    raise RuntimeError(f"{listener.name}: {error}") from error
        if launch.port_range is None:
            return config
        unavailable = excluded | {launch.fixed[key] for key in pinned}
        candidates = (port for port in launch.port_range if port not in unavailable)
        for key in launch.selected:
            if key in pinned:
                continue
            listener = LISTENERS[key]
            for port in candidates:
                endpoint = {**launch.bind_endpoint(key, config), "port": port}
                try:
                    reservations.enter_context(reserve_port(endpoint))
                except PortUnavailable:
                    continue
                except RuntimeError as error:
                    raise RuntimeError(f"{listener.name}: {error}") from error
                for surface in listener.surfaces:
                    config[listener.section][surface]["port"] = port
                break
            else:
                interval = launch.port_range
                raise RuntimeError(f"No available port for {listener.name} in {interval.start}-{interval.stop - 1}.")
    return config


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


OPENER = build_opener(ProxyHandler({}), NoRedirect())


def pending_check(urls: list[str]) -> str | None:
    for url in urls:
        try:
            with OPENER.open(url, timeout=1) as response:
                if response.status == 200:
                    continue
        except OSError:
            pass
        return url
    return None


def listener_pids(port: int) -> set[int]:
    return {int(line[1:]) for line in lsof(port, fields=True).splitlines()
            if line.startswith("p") and line[1:].isdigit()}


def read_records() -> list[dict]:
    return json.loads(RECORD.read_text()) if RECORD.exists() else []


def status(records: list[dict]) -> int:
    if not records:
        print("No recorded services.")
        return 1
    healthy = True
    for record in records:
        if not tracked(record):
            state = "stopped"
        elif "checks" not in record:
            state = "running (health unavailable in this record)"
        elif not listener_pids(record["port"]).intersection(item["pid"] for item in members(record["pgid"])):
            state = "unhealthy (listener missing)"
        elif failed := pending_check(record["checks"]):
            state = f"unhealthy ({failed})"
        else:
            state = "ready"
        healthy &= state == "ready"
        address = f" {record['url']}" if record.get("url") else ""
        print(f"{record['name']}: {state}{address}")
        if record.get("log"):
            print(f"  Log: {record['log']}")
    return 0 if healthy else 1


def command_for(key: str, launch: Launch, endpoint: dict, snapshot: Path) -> list[str]:
    listener = LISTENERS[key]
    if key == "tutorials":
        options = ["--host", endpoint["host"], "--port", str(endpoint["port"])]
        if launch.video_release is not None:
            options.extend(["--video-release", str(launch.video_release)])
        return [*listener.command, *options]
    command = [*listener.command, "--service-config", str(snapshot)]
    if key == "assistant" and launch.assistant_bind_host is not None:
        command.extend(("--host", endpoint["host"]))
    if key in ("assistant", "logs"):
        command.append("--no-open")
    if key == "spec" and launch.require_designer_approval:
        command.append("--require-designer-approval")
    return command


def wait_ready(child: subprocess.Popen, record: dict, endpoint: dict) -> None:
    deadline = time.monotonic() + 60
    while True:
        current = members(child.pid)
        if current and current != record["members"]:
            record["members"] = current
        if child.poll() is not None:
            log = Path(record["log"]).read_text(errors="replace")
            if "address already in use" in log.lower() or "eaddrinuse" in log.lower():
                raise PortUnavailable(endpoint, OSError(errno.EADDRINUSE, os.strerror(errno.EADDRINUSE)))
            if not listener_pids(endpoint["port"]).intersection(item["pid"] for item in current):
                check_port(endpoint)
            raise RuntimeError(f"Process exited with status {child.returncode}.")
        failed = pending_check(record["checks"])
        if failed is None:
            pids = listener_pids(endpoint["port"])
            if pids.intersection(item["pid"] for item in current):
                return
            if pids:
                check_port(endpoint)
        if time.monotonic() >= deadline:
            if not listener_pids(endpoint["port"]).intersection(item["pid"] for item in current):
                check_port(endpoint)
            raise RuntimeError(f"Startup timed out waiting for {failed or record['url']}.")
        time.sleep(0.1)


def launch_once(launch: Launch, config: dict) -> None:
    run = STATE / f"run_{uuid4().hex}"
    run.mkdir()
    snapshot = run / "services.json"
    snapshot.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
    records, children = [], []
    try:
        for key in launch.selected:
            listener = LISTENERS[key]
            endpoint = launch.bind_endpoint(key, config)
            url = endpoint_url(listener.browser_endpoint(config), config["public_host"])
            origin = endpoint_url(endpoint, config["public_host"], local=True, origin=True)
            log = run / f"{key}.log"
            command = command_for(key, launch, endpoint, snapshot)
            print(f"Starting {listener.name}: {url}", flush=True)
            try:
                check_port(endpoint)
                with log.open("w") as output:
                    child = subprocess.Popen(
                        command, cwd=ROOT / listener.directory, stdout=output, stderr=subprocess.STDOUT,
                        stdin=subprocess.DEVNULL, start_new_session=True,
                    )
                children.append(child)
                stamp = identity(child.pid, include_zombie=True)
                record = {"name": listener.name, "pid": child.pid, "pgid": child.pid, "command": command,
                          "members": [{"pid": child.pid, "identity": stamp}], "log": str(log),
                          "config": str(snapshot), "port": endpoint["port"], "url": url,
                          "checks": [origin + path for path in listener.checks]}
                records.append(record)
                save(records)
                wait_ready(child, record, endpoint)
                save(records)
            except PortUnavailable as error:
                if launch.port_range is not None and key not in launch.fixed:
                    error.add_note(f"{listener.name} at {url}. Startup log: {log}")
                    raise
                raise RuntimeError(f"{listener.name} at {url}: {error}. Startup log: {log}") from error
            except (OSError, RuntimeError) as error:
                raise RuntimeError(f"{listener.name} at {url}: {error} Startup log: {log}") from error
        for child, record in zip(children, records):
            if child.poll() is not None:
                raise RuntimeError(f"{record['name']} at {record['url']} stopped during startup. See {record['log']}.")
    except BaseException:
        stop(records)
        for child in children:
            child.wait()
        raise
    for record in records:
        print(f"{record['name']}: {record['url']}")
    print(f"Run records and logs: {run}")


def start(launch: Launch) -> None:
    excluded = set()
    while True:
        config = assign_ports(launch, excluded)
        if "spec" in launch.selected:
            root = Path(config["spec_editor"]["spec_root"])
            root.mkdir(parents=True, exist_ok=True)
            print(f"Spec root: {root}")
        try:
            launch_once(launch, config)
            return
        except PortUnavailable as error:
            excluded.add(error.port)
            print(f"{error}\n{error.__notes__[0]}\nRetrying port assignment.", file=sys.stderr)


def preview(launch: Launch) -> None:
    config = assign_ports(launch, set())
    print(f"Requested services: {', '.join(launch.requested)}")
    if "catalog" not in launch.requested and "catalog" in launch.selected:
        print("Added dependency: Spec Catalog")
    for key in launch.selected:
        listener = LISTENERS[key]
        endpoint = launch.bind_endpoint(key, config)
        print(f"{listener.name}: {endpoint_url(listener.browser_endpoint(config), config['public_host'])}"
              f" (bind {endpoint['host']} port {endpoint['port']})")


def interrupt_startup(*_) -> None:
    raise KeyboardInterrupt


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Launch selected spec2hw services. CLI settings override TOML and JSON.")
    parser.add_argument("command", choices=("start", "stop", "restart", "status"))
    parser.add_argument("--services", help=f"Comma-separated IDs: {', '.join(SERVICES)}, or all.")
    parser.add_argument("--port-range", metavar="START-END", help="Assign available ports from this inclusive range.")
    parser.add_argument("--launcher-config", type=Path, help="Launcher TOML file. Default: config/serve-all.toml.")
    parser.add_argument("--service-config", type=Path, help="Detailed shared JSON configuration.")
    parser.add_argument("--host")
    parser.add_argument("--spec-root", type=Path)
    parser.add_argument("--public-host")
    parser.add_argument("--video-release", type=Path)
    parser.add_argument("--dry-run", action="store_true", help="Show the start plan and check candidate ports.")
    for name in LISTENERS:
        parser.add_argument(f"--{name}-port", type=int)
    parser.add_argument("--require-designer-approval", action=argparse.BooleanOptionalAction)
    args = parser.parse_args(argv)
    if args.dry_run and args.command != "start":
        parser.error("--dry-run is available with start.")
    launch = read_options(args) if args.command in ("start", "restart") else None
    if args.dry_run:
        preview(launch)
        return 0
    if launch is not None:
        tools = {"lsof", *(LISTENERS[key].command[0] for key in launch.selected)}
        if missing := sorted(tool for tool in tools if not shutil.which(tool)):
            raise RuntimeError(f"Required launch tools are unavailable: {', '.join(missing)}.")
    if args.command == "status" and not STATE.exists():
        return status([])
    signal.signal(signal.SIGTERM, interrupt_startup)
    STATE.mkdir(parents=True, exist_ok=True)
    with (STATE / "launcher.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_SH if args.command == "status" else fcntl.LOCK_EX)
        records = read_records()
        if args.command == "status":
            return status(records)
        if args.command in ("stop", "restart"):
            stop(records)
        if launch is not None:
            if args.command == "start" and any(tracked(record) for record in records):
                raise RuntimeError("Tracked services are running. Use restart to apply configuration changes.")
            start(launch)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, RuntimeError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        sys.exit(130)
