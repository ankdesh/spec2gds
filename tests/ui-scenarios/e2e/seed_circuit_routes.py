"""Create a wired Spec with fixed geometry for timing and reopen checks."""

import argparse

from spec2gds.spec.spec_format.archive import SpecPackage
from spec2gds.spec.spec_format.circuit_layouts import DesignCircuitLayoutV1, upsert_design_layout
from spec2gds.spec.spec_format.circuit_timings import DesignCircuitTimingV1, upsert_design_timing
from spec2gds.spec.spec_format.ir import ConnectionIR, InstanceIR, PortEndpointIR, SpecRevision
from spec2gds.spec.spec_format.transactions import (
    CreateHardware,
    InitialComponentPort,
    SpecEditTransaction,
    UpsertConnection,
    UpsertInstance,
    WirePortInput,
)


def apply(revision, *operations):
    result = SpecEditTransaction(revision.source_revision_hash, operations, "authoring").apply(revision)
    assert result.revision is not None, result.diagnostics
    return result.revision


def port(name, direction):
    return InitialComponentPort(name, WirePortInput(direction, "7:0"))


def seed(path, stale):
    revision = SpecRevision.from_package(SpecPackage.create("route_reports", "Route reports"))
    revision = apply(revision,
        CreateHardware("component", "Driver", ports=(port("data", "out"), port("status", "out"))),
        CreateHardware("component", "Receiver", ports=(port("new_pin", "in"), port("old_pin", "in"), port("status", "in"))),
        CreateHardware("design", "Top"))
    design = revision.designs[0].ref
    driver, receiver = revision.components
    revision = apply(revision,
        UpsertInstance(design, InstanceIR("u_driver", driver.vlnv)),
        UpsertInstance(design, InstanceIR("u_receiver", receiver.vlnv)),
        UpsertInstance(design, InstanceIR("u_forward", receiver.vlnv)),
        UpsertConnection(design, ConnectionIR("net_1", "ad_hoc", port_endpoints=(
            PortEndpointIR("u_driver", "data"), PortEndpointIR("u_receiver", "new_pin"), PortEndpointIR("u_forward", "new_pin"),
        ))),
        UpsertConnection(design, ConnectionIR("net_2", "ad_hoc", port_endpoints=(
            PortEndpointIR("u_driver", "status"), PortEndpointIR("u_receiver", "status"),
        ))))

    def route(driver_port, receiver_port):
        return {
            "vertices": [
                {"id": "driver", "kind": "endpoint", "terminal_id": f"instance:u_driver/port:{driver_port}", "point": {"x": 480, "y": 160}},
                {"id": "receiver", "kind": "endpoint", "terminal_id": f"instance:u_receiver/port:{receiver_port}", "point": {"x": 280, "y": 160}},
            ],
            "segments": [{"id": "wire", "from_vertex": "driver", "to_vertex": "receiver", "locked": True}],
        }

    routes = {"net_2": route("status", "status")}
    if stale:
        # Older releases accepted a route left behind by a connection edit.
        routes["net_1"] = route("data", "old_pin")
    package = revision.to_package()
    upsert_design_layout(package, DesignCircuitLayoutV1(
        design=design,
        instance_geometry={
            name: {"x": x, "y": 100, "width": 180, "height": 140, "pinned": True}
            for name, x in (("u_receiver", 100), ("u_driver", 480), ("u_forward", 860))
        },
        terminal_placements={
            "instance:u_driver/port:status": {"side": "WEST", "order": 0, "locked": True},
            "instance:u_receiver/port:status": {"side": "EAST", "order": 0, "locked": True},
        },
        net_routes=routes,
    ))
    # Timing analysis requires an explicit cycle edge.
    upsert_design_timing(package, DesignCircuitTimingV1(
        design=design, cycle_edges=({"id": "edge_1", "x": 360},),
    ))
    package.save(path)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("path")
    parser.add_argument("--stale", action="store_true")
    args = parser.parse_args()
    seed(args.path, args.stale)
