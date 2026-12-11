"""Versioned hierarchy manifest schema for Functional Components and uArch Implementations."""

from __future__ import annotations

import re
from typing import Literal

import pydantic

from spec2gds.spec.spec_format.models import StrictModel
from spec_catalog_service.catalog.schemas import (
    HIERARCHY_CATEGORIES,
    ID_REGEX,
    VERSION_REGEX,
    TimingInfo,
)

HIERARCHY_SCHEMA_VERSION = 1
SHA256_RE = re.compile(r"^sha256:[a-f0-9]{64}$")
KEY_RE = re.compile(r"^[a-f0-9]{64}$")


class ContractParameter(StrictModel):
    """Structured parameter specification inside a Functional Component contract."""

    name: str
    rtl_type: str
    default_value: str
    min_value: int | None = None
    max_value: int | None = None
    constraint: str | None = None
    description: str


class ContractPort(StrictModel):
    """Structured port specification inside a Functional Component contract."""

    name: str
    direction: Literal["in", "out", "inout"]
    width_expr: str | None = None
    description: str


class ContractSpec(StrictModel):
    """Normative interface and timing contract shared by all uArch Implementations."""

    protocol: str
    timing: TimingInfo
    parameters: list[ContractParameter]
    ports: list[ContractPort]


class ReleasePin(StrictModel):
    """Exact immutable release pointer pinned by key, version, and package digest."""

    id: str
    category: str
    key: str
    version: str
    package_sha256: str

    @pydantic.field_validator("id")
    @classmethod
    def _validate_id(cls, value: str) -> str:
        if not ID_REGEX.match(value):
            raise ValueError(f"Invalid release id: {value!r}")
        return value

    @pydantic.field_validator("category")
    @classmethod
    def _validate_category(cls, value: str) -> str:
        if value not in HIERARCHY_CATEGORIES:
            raise ValueError(f"Unknown hierarchy category: {value!r}")
        return value

    @pydantic.field_validator("key")
    @classmethod
    def _validate_key(cls, value: str) -> str:
        if not KEY_RE.match(value):
            raise ValueError(f"Invalid release key: {value!r}")
        return value

    @pydantic.field_validator("version")
    @classmethod
    def _validate_version(cls, value: str) -> str:
        if not VERSION_REGEX.match(value):
            raise ValueError(f"Invalid semantic version: {value!r}")
        return value

    @pydantic.field_validator("package_sha256")
    @classmethod
    def _validate_sha256(cls, value: str) -> str:
        if not SHA256_RE.match(value):
            raise ValueError(f"Invalid package digest: {value!r}")
        return value


class UArchImplementationEntry(StrictModel):
    """Second-level uArch Implementation entry pinned to an exact release."""

    id: str
    name: str
    notes: str
    release: ReleasePin

    @pydantic.field_validator("id")
    @classmethod
    def _validate_id(cls, value: str) -> str:
        if not ID_REGEX.match(value):
            raise ValueError(f"Invalid implementation id: {value!r}")
        return value


class FunctionalComponentEntry(StrictModel):
    """Top-level Functional Component entry sharing one Narrative and contract."""

    id: str
    name: str
    category: str
    summary: str
    contract_version: str
    narrative: str
    contract: ContractSpec
    default_implementation_id: str
    implementations: list[UArchImplementationEntry]

    @pydantic.field_validator("id")
    @classmethod
    def _validate_id(cls, value: str) -> str:
        if not ID_REGEX.match(value):
            raise ValueError(f"Invalid functional component id: {value!r}")
        return value

    @pydantic.field_validator("category")
    @classmethod
    def _validate_category(cls, value: str) -> str:
        if value not in HIERARCHY_CATEGORIES:
            raise ValueError(f"Unknown hierarchy category: {value!r}")
        return value

    @pydantic.field_validator("contract_version")
    @classmethod
    def _validate_contract_version(cls, value: str) -> str:
        if not VERSION_REGEX.match(value):
            raise ValueError(f"Invalid contract version: {value!r}")
        return value

    @pydantic.model_validator(mode="after")
    def _validate_implementations(self) -> "FunctionalComponentEntry":
        if not self.implementations:
            raise ValueError(f"Functional Component {self.id} must define at least one implementation.")
        seen_impl_ids: set[str] = set()
        for impl in self.implementations:
            if impl.id in seen_impl_ids:
                raise ValueError(f"Duplicate implementation id {impl.id!r} in {self.id}")
            seen_impl_ids.add(impl.id)
        if self.default_implementation_id not in seen_impl_ids:
            raise ValueError(
                f"Default implementation {self.default_implementation_id!r} not found in {self.id}"
            )
        return self


class HierarchyManifestV1(StrictModel):
    """Versioned hierarchy manifest mapping Functional Components to pinned releases."""

    schema_version: Literal[1]
    manifest_version: str
    categories: list[str]
    functional_components: list[FunctionalComponentEntry]

    @pydantic.field_validator("manifest_version")
    @classmethod
    def _validate_manifest_version(cls, value: str) -> str:
        if not VERSION_REGEX.match(value):
            raise ValueError(f"Invalid manifest version: {value!r}")
        return value

    @pydantic.model_validator(mode="after")
    def _validate_uniqueness(self) -> "HierarchyManifestV1":
        for cat in self.categories:
            if cat not in HIERARCHY_CATEGORIES:
                raise ValueError(f"Unsupported category in manifest: {cat!r}")
        seen_fc_ids: set[str] = set()
        seen_impl_ids: set[str] = set()
        seen_release_pins: set[tuple[str, str]] = set()
        for fc in self.functional_components:
            if fc.id in seen_fc_ids:
                raise ValueError(f"Duplicate Functional Component id: {fc.id!r}")
            seen_fc_ids.add(fc.id)
            if fc.category not in self.categories:
                raise ValueError(f"Functional Component {fc.id} category {fc.category!r} missing from manifest categories")
            for impl in fc.implementations:
                if impl.id in seen_impl_ids:
                    raise ValueError(f"Duplicate uArch Implementation id across manifest: {impl.id!r}")
                seen_impl_ids.add(impl.id)
                pin_key = (impl.release.id, impl.release.version)
                if pin_key in seen_release_pins:
                    raise ValueError(f"Duplicate release pin across manifest: {pin_key}")
                seen_release_pins.add(pin_key)
        return self
