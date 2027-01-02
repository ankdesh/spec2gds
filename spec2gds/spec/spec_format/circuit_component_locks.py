"""Persist explicit Circuit definition locks by Spec Component ID."""

from .models import AnnotationSchemaEntry, EntityRef

_NAMESPACE = "circuit-component-locks"
_ROOT = f"annotations/{_NAMESPACE}"
_LOCKED = b'{"locked":true}\n'


def _path(component_id: str) -> str:
    return f"{_ROOT}/{component_id}.json"


def locked_components(revision) -> set[str]:
    paths = {annotation.path for annotation in revision.annotations}
    return {component.ref.entity_id for component in revision.components if _path(component.ref.entity_id) in paths}


def set_component_lock(package, component: EntityRef, locked: bool) -> None:
    path = _path(component.entity_id)
    if locked:
        package.files[path] = _LOCKED
    else:
        package.files.pop(path, None)
    schemas = [schema for schema in package.manifest.annotation_schemas if schema.namespace != _NAMESPACE]
    if any(path.startswith(f"{_ROOT}/") for path in package.files):
        schemas.append(AnnotationSchemaEntry(namespace=_NAMESPACE, version=1, path_prefix=_ROOT))
    package.manifest = package.manifest.model_copy(update={"annotation_schemas": schemas})


def validate_component_locks(manifest, files) -> None:
    paths = {_path(entry.entity_id) for entry in manifest.documents if entry.kind == "component"}
    for path, data in files.items():
        if path.startswith(f"{_ROOT}/") and (path not in paths or data != _LOCKED):
            raise ValueError(f"Invalid Circuit Component lock at {path}.")
