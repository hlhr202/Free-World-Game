# Phase 1 Runtime Implementation Contract

## Status And Authority

This is the normative Phase 1 contract for Track B. It locks runtime behavior
that has no implementation yet; it does not enable Forest content, modify the
Vegetation source schema, change Track A artifacts, or authorize later-phase
runtime work. The source facts below are grounded in the Track B baseline,
Track A handoff, `game-content` Vegetation V1 schema, and `game-terrain`
canonical encoding implementation.

The approved Phase 8 capacity amendment in
`phase-8-capacity-contract-amendment.md` supersedes only the RSS acceptance
scope described below. It does not alter the V1 encoding, capacity ceilings,
staging semantics, renderer path, or runtime admission behavior.

| Contract field          | Locked value                 | Source / implementation target                                                                                                                                                               |
| ----------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document schema         | `forest-runtime-contract-v1` | This document; Phase 2 must parse the normative JSON block below.                                                                                                                            |
| Contract version        | `1`                          | A behavior or encoding change requires a new version and builder revision.                                                                                                                   |
| Forest builder revision | `forest-builder-v1`          | New pure `game-vegetation` planner; ASCII bytes through canonical encoder.                                                                                                                   |
| Canonical encoder       | `canonical-encoder-v1`       | Exact `game-terrain::CanonicalEncoder` wire rules in `recipe_build.rs:857-925`; Phase 2 reimplements the pure algorithm without making `game-vegetation` depend on authoring/runtime crates. |
| Plan domain             | `forest.plan.v1`             | Canonical plan bytes and hash.                                                                                                                                                               |
| Generation-key domain   | `forest.generation.v1`       | Canonical generation-key bytes and hash.                                                                                                                                                     |
| Digest                  | `StableHash`                 | The existing four-lane FNV-style `finish_hash()` algorithm in `recipe_build.rs:903-925`, displayed as 64 lowercase hex digits.                                                               |

`CanonicalEncoder` is byte-authoritative: `u16`, `u32`, `u64`, and `i64` are
little-endian; strings are an unsigned little-endian `u64` byte length followed
by UTF-8 bytes; a hash is its 32 raw bytes written as four little-endian `u64`
lanes; and `f32` must be finite, normalizes `-0.0` to `+0.0`, then writes its
IEEE-754 bit pattern as little-endian `u32`. IDs accepted from Vegetation V1
remain lowercase ASCII source identities. Maps sort by those raw UTF-8 bytes;
no platform float formatting, map iteration order, pointer, Entity ID, or
noncanonical platform-formatted RON text may enter a Forest hash.

## Canonical Plan And Generation Encoding

`accepted_vegetation_source_hash` is computed in the `game-world` source
adapter, before the pure planner, as:

```text
StableHash(CanonicalEncoder("forest.accepted-vegetation-source.v1")(
    selected_profile_id,
    utf8(normalized_vegetation_source_v1(catalog))
))
```

`normalized_vegetation_source_v1` is the existing valid catalog serialization
from `game-content`. `utf8(...)` requires a successful UTF-8 decode and writes
the resulting string through `CanonicalEncoder::write_str`; the pure planner
receives only this 32-byte identity and the adapted pure request. This binds the
accepted source without introducing an authoring-schema dependency into
`game-vegetation`.

The plan encoder writes the following required fields in exactly this order:

| Order | Type                     | Field                           | Rule                                                                              |
| ----: | ------------------------ | ------------------------------- | --------------------------------------------------------------------------------- |
|     1 | string                   | domain                          | Literal `forest.plan.v1`.                                                         |
|     2 | u16                      | schema_version                  | Literal `1`.                                                                      |
|     3 | string                   | builder_revision                | Literal `forest-builder-v1`.                                                      |
|     4 | hash32                   | terrain_visual_snapshot_hash    | `FullMapTerrainSnapshot.visual.snapshot_hash`; the only scatter authority.        |
|     5 | u64                      | accepted_vegetation_revision    | Accepted Vegetation `DomainRevision` sequence.                                    |
|     6 | hash32                   | accepted_vegetation_source_hash | Defined above.                                                                    |
|     7 | u32                      | defined_cap                     | Literal `8192`.                                                                   |
|     8 | f32                      | chunk_size_m                    | Literal `64.0`; a different source value is rejected by this V1 runtime contract. |
|     9 | u64                      | placement_count                 | Must be `<= 8192`.                                                                |
|    10 | placement record × count | placements                      | Records use the field order below and are already in canonical order.             |

A placement record is encoded as `placement_id` (hash32), `priority` (u64),
`layer_id` (string), `species_id` (string), `variant_id` (string),
`lattice_cell_x` (i64), `lattice_cell_z` (i64), `slot` (u32), `position_x_m`
(f32), `position_y_m` (f32), `position_z_m` (f32), `yaw_radians` (f32),
`radial_xz_scale` (f32), `height_scale` (f32), `base_mesh_tag` (u32),
`chunk_x` (i64), then `chunk_z` (i64). `base_mesh_tag` has its incoming bit
clear and is produced by `TreeInstanceVariationV1::encode()` rather than local
bit packing. The records sort by `priority` descending and then the raw
32-byte `placement_id` ascending. The plan has no camera, quality, frame
budget, worker partition, scheduling, LOD, shadow, Entity ID, residency,
transition, staging, or collider field.

Chunk membership is derived once from the full-map visual origin. For a point
inside the closed visual domain, each axis is
`min(floor((position - origin) / 64.0), ceil(extent / 64.0) - 1)`. This assigns
the inclusive maximum edge to the final chunk and makes chunks partition and
scheduling metadata, never a second placement authority.

The generation-key encoder writes: domain `forest.generation.v1`, schema
version `1` (u16), builder revision (string), runtime terrain generation
(u64), `FullMapTerrainSnapshot.generation_hash` (hash32), accepted Vegetation
revision (u64), qualified family species ID (string), qualified family
fingerprint (hash32), validated family manifest SHA-256 (hash32), and plan hash
(hash32). Its `StableHash` is the `ForestGenerationKey`. A completion with any
different field is stale or incompatible and cannot activate.

## Stable Diagnostics

Codes are stable, lowercase ASCII literals. A diagnostic contains a code, a
bounded subject/path, and non-identity human text. Producers sort diagnostics
by `(code bytes, subject bytes)`; `ForestRuntimeDiagnostics.first_code` is the
first resulting code. Later phases may add codes but may not rename, reuse, or
change the condition of a listed code without versioned change control.

| Code                                          | Condition                                                                                                                                                                                                    | Blocking behavior                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| `forest.plan.input_invalid`                   | A required pure plan input is malformed, non-finite, or violates the V1 encoding precondition.                                                                                                               | Reject candidate.                                    |
| `forest.plan.terrain_unavailable`             | No full-map visual snapshot is installed.                                                                                                                                                                    | Forest unavailable; Level/gameplay continue.         |
| `forest.plan.terrain_domain_rejected`         | A sampler request is outside the visual domain before any clamping sampler is called.                                                                                                                        | Reject that candidate/request.                       |
| `forest.plan.chunk_size_unsupported`          | Accepted source chunk size is not exactly `64.0`.                                                                                                                                                            | Reject candidate.                                    |
| `forest.plan.defined_cap_saturated`           | Eligible placements exceed the `8192` defined prefix.                                                                                                                                                        | Non-blocking; expose saturation.                     |
| `forest.plan.stale_completion`                | A completed plan no longer matches its requested input identity.                                                                                                                                             | Discard completion.                                  |
| `forest.runtime.family_unavailable`           | No qualified Tree Family typed payload is installed.                                                                                                                                                         | Forest unavailable; Level/gameplay continue.         |
| `forest.runtime.generation_stale`             | A completion differs from the latest desired generation key.                                                                                                                                                 | Discard completion.                                  |
| `forest.runtime.terrain_incompatible`         | Active/staging Forest and installed terrain generation/hash differ.                                                                                                                                          | Do not activate or display incompatible Forest.      |
| `forest.runtime.capacity_exceeded`            | A requested resident/primitive state exceeds a locked ceiling.                                                                                                                                               | Reject work; retain compatible LKG.                  |
| `forest.runtime.staging_incomplete`           | A candidate has not completed plan, prototypes, and target residents.                                                                                                                                        | Keep staging hidden; no mixed activation.            |
| `forest.runtime.staging_rejected`             | Staging fails validation, loading, capacity, or compatibility.                                                                                                                                               | Discard all staging; retain compatible LKG.          |
| `forest.runtime.lkg_retained`                 | A failed candidate leaves a compatible active Forest intact.                                                                                                                                                 | Informational LKG state.                             |
| `forest.runtime.reclamation_pending`          | Retired generation work remains queued under its frame budget.                                                                                                                                               | Informational; continue bounded reclamation.         |
| `forest.runtime.staging_contract_infeasible`  | The required complete hidden-staging/atomic-swap capacity matrix cannot pass within this contract.                                                                                                           | Stop Track B implementation and open change control. |
| `forest.runtime.memory_contract_infeasible`   | The deterministic production-QHD-policy mixed `3x` capacity layout exceeds the locked Forest target-process RSS ceiling. An all-geometry characterization RSS overrun alone does not satisfy this condition. | Stop Track B implementation and open change control. |
| `forest.runtime.renderer_contract_infeasible` | Standard Bevy renderer cannot pass required actual-load/native-render validation while remaining in this contract.                                                                                           | Stop Track B implementation and open change control. |
| `forest.collision.proxy_invalid`              | Manifest-derived trunk proxy or transformed scale is invalid.                                                                                                                                                | Do not create that collider.                         |
| `forest.collision.gameplay_authority_denied`  | Placement is outside `has_gameplay_authority_at`.                                                                                                                                                            | Do not create collider.                              |
| `forest.collision.capacity_saturated`         | More than 64 valid collider candidates are requested.                                                                                                                                                        | Keep deterministic selected prefix only.             |
| `forest.collision.budget_deferred`            | Valid collider change exceeds this frame's apply budget.                                                                                                                                                     | Queue for a later frame.                             |
| `forest.collision.generation_incompatible`    | Collider belongs to non-active or incompatible generation.                                                                                                                                                   | Remove or refuse collider.                           |

## Capacity And Representation Ceilings

These are hard admission ceilings, not targets. A saturated request keeps the
stable selected prefix, reports the corresponding diagnostic, and must not
allocate beyond the table to "catch up." `resident_budget` and
`transition_resident_budget` already validate independently as `1..=6,144` in
`game-content`; a transition is a second representation of the same resident
placement, not a second 6,144-resident logical population.

| Contract ID                                    | Locked limit | Meaning / enforcement                                                                                                                                         |
| ---------------------------------------------- | -----------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defined_placements`                           |      `8,192` | Maximum records in the canonical plan after stable progressive-prefix selection. `forest.plan.defined_cap_saturated` is observable and non-blocking.          |
| `logical_residents`                            |      `6,144` | Maximum distinct active `TreePlacementId`s in `ForestResidentIndex`; includes source/target transitions once each logically.                                  |
| `chunk_size_m`                                 |       `64.0` | Full-map-origin-aligned square chunks. This V1 runtime rejects an accepted Forest source with another size rather than silently changing partition semantics. |
| `primitive_per_geometry_resident`              |          `2` | Track A LOD0/1/2 trunk plus foliage representation at most.                                                                                                   |
| `primitive_per_impostor_resident`              |          `1` | Track A Octahedral8x8 one-primitive representation at most; it cannot be represented as an empty trunk/foliage pair.                                          |
| `active_primitives_1x`                         |     `12,288` | `6,144 × 2`; all active render primitive entities across geometry/impostor mix must stay at or below this conservative ceiling.                               |
| `transition_primitives_2x`                     |     `24,576` | At most active plus one target representation per logical resident. No third transition representation.                                                       |
| `transition_plus_hidden_staging_primitives_3x` |     `36,864` | At most active/transition plus one complete hidden staging generation. Staging remains hidden until the atomic swap.                                          |

The multipliers mean generation/representation copies, not permission to create
more logical placements: `1x` is active, `2x` is active whole-instance
transition, and `3x` adds exactly one complete hidden staging generation. They
are derived from Track A's accepted scale contract and its all-LOD2 conservative
matrix. Track A also fixes the source primitive ceilings to LOD0 `2`, LOD1 `2`,
LOD2 `2`, impostor `1`, with triangle ceilings `20,000 / 6,000 / 1,500 / 8`;
the runtime must reject an over-budget qualified manifest rather than rebase
these limits.

## Capacity RSS Gate And Conservative Characterization

The `1,551,548,416`-byte target-process RSS threshold is a hard gate only for
the deterministic production-QHD-policy mixed `3x` layout. Its target
derivation is fixed:

- policy name: `production_qhd_gameplay_v1`;
- output: QHD `2560x1440` with a 60-degree vertical FOV;
- outward exits: `72/160/432m`; shared hysteresis: `18m`;
- representative camera: `(0, 2, -30)m`;
- resident selection: rank by terrain-sampled camera-to-placement squared
  Euclidean distance, then raw `TreePlacementId` bytes, retaining at most
  `6,144`; and
- representation selection: use the locked policy distances and hysteresis,
  never an index-cycle or round-robin LOD/impostor assignment.

The bounded source-plus-target transition state and one complete hidden
replacement generation remain subject to every `1x/2x/3x` primitive ceiling.
The production-mixed hard gate retains the production runtime's `256` active
handoff and `1,024` FIFO-waiter limits; this evidence exercise does not raise
either limit.

All-geometry `3x` remains a required conservative characterization: every
active, source-plus-target, and hidden replacement resident uses a geometry
representation. It must report maximum RSS and still pass primitive ceilings,
shared-handle accounting, bounded queues, bounded reclamation, GPU validation,
no-OOM, and no-device-loss checks. Its RSS alone is not compared as a pass/fail
condition to the production-mixed threshold. The observed pre-amendment
all-geometry RSS of `1,558,331,392` bytes is retained as evidence, not erased
or relabeled as a mixed-layout result.

## Generation-bound Near-field Collision

`ForestCollisionPolicyV1::ManifestProxyNearField { max_distance_m }` remains
authoring source vocabulary, but V1 runtime interpretation is fixed: the value
must be exactly `28.0` metres and is the **exit ceiling**, not the enter range.
The selection state for a valid active-generation placement is:

| Current state | Distance to player   | Next state                                |
| ------------- | -------------------- | ----------------------------------------- |
| Inactive      | `distance_m <= 20.0` | Active if selected within the 64 ceiling. |
| Inactive      | `distance_m > 20.0`  | Inactive.                                 |
| Active        | `distance_m <= 28.0` | Active.                                   |
| Active        | `distance_m > 28.0`  | Inactive and queued for removal.          |

A candidate additionally requires: its `TreePlacementId` belongs to the active
terrain-compatible Forest generation; its world position passes
`RuntimeTerrainSurface::has_gameplay_authority_at`; its manifest-derived trunk
cylinder and transformed scale are finite and valid; and it is not a Prefab
Hero Tree. The generated blocker uses
`StaticBlockerColliderParts::cylinder`. A generation swap removes/refuses old
generation blockers before any new generation blocker can become active; Forest
unavailable, staging discard, placement removal, Level reset, and teardown all
queue removal.

At most `64` Forest colliders may be active. If more valid candidates exist,
convert non-negative distance to millimetres with `round_ties_away_from_zero(
distance_m * 1000.0)`, sort by `(quantized_distance_mm ascending,
placement_id raw bytes ascending)`, and retain the first 64. The same sort is
used for add requests; removals are ordered by placement ID bytes. This rule is
independent of map iteration, ECS Entity IDs, frame budget, and render LOD.

## Per-frame Work Budgets

Every queue is finite, reports its pending length and work applied, and performs
no more than the relevant count per update. The counts below are maxima, not
work reservations: an unavailable prototype, invalid input, stale request, or
empty queue performs no mutation. `ForestRuntimeDiagnostics` must also report
aggregate Forest application time; the Track B performance gate remains
`<= 4.0 ms` per frame. The count limits bound work before that later integrated
time measurement exists.

| Queue / budget ID                 | Maximum per frame | Unit and required ordering                                                                                                                              |
| --------------------------------- | ----------------: | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plan_candidate_evaluations`      |           `1,024` | Pure candidate sampling/eligibility evaluations, consumed in stable lattice/slot order.                                                                 |
| `plan_record_appends`             |             `128` | Eligible canonical plan records appended after evaluation, in final priority/placement-ID order; plan publication waits for all records and final hash. |
| `residency_primitive_mutations`   |              `64` | Active-generation render primitive creates or removals. Target ranking is observer-dependent but ties sort by placement ID bytes.                       |
| `transition_primitive_mutations`  |              `64` | Source/target whole-instance primitive creates or removals; both copies count before application.                                                       |
| `staging_primitive_mutations`     |              `64` | Hidden candidate-generation primitive creates only; never makes staging visible or creates staging colliders.                                           |
| `reclamation_primitive_mutations` |              `64` | Retired-generation primitive removals; release a shared generation handle set only after its final dependent primitive is gone.                         |
| `collider_mutations`              |               `8` | Total `StaticBlockerColliderParts::cylinder` creates plus removals, after the deterministic selection order.                                            |

The four render-primitive mutation queues have an aggregate ceiling of `256`
primitive mutations per frame (`64 + 64 + 64 + 64`), independently of their
queue lengths. Each operation must pass the relevant capacity check before it
is created; queues cannot temporarily exceed the `1x/2x/3x` ceilings. Queue
order can change completion latency but must not enter `TreePlacementId`, plan
bytes/hash, or generation-key bytes/hash. A restart, stale completion, or
generation rejection clears only the affected desired/staging queue and then
uses the bounded reclamation queue for already-created objects.

## LOD Characterization Boundary

`[40.0, 70.0, 100.0]` metres is **Track A characterization input only**. It
was measured in a fixed 1280×720 Metal forest-edge harness with a 400 m far
plane, structural-only shadows, and the promoted family; it is neither a
default Forest source value nor an approved production LOD policy. It must not
be copied into `profiles.ron`, used as a fallback, or treated as an acceptance
threshold.

Phase 7 locked the final production values in
`phase-7-lod-visual-contract.md`: `production_qhd_gameplay_v1`, QHD
`2560x1440`, 60-degree vertical FOV, outward exits `72/160/432m`, and `18m`
hysteresis. The policy is retained while default content remains `forest: None`.
The Phase 8 production-mixed RSS gate must use that exact policy and its fixed
camera/resident derivation; it may not substitute the Track A characterization
values or a round-robin representation assignment.

## Infeasibility Stop And Change Control

The following conditions are hard stops, not opportunities to substitute an
unapproved implementation. Primitive, handle, queue, reclamation, and renderer
invariants apply to every required capacity layout. The RSS stop applies only to
the production-mixed layout defined above. Each hard-gate capture uses the
locked six-variant family, `6144` logical residents, the relevant `1x/2x/3x`
state, and the final terrain-compatible candidate after its defined
warm-up/readiness rule:

| Stop code                                     | Exact trigger                                                                                                                                                                                                                                                                                        | Required immediate state                                                                                                      |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `forest.runtime.staging_contract_infeasible`  | After at most two conforming implementation fixes, complete hidden staging cannot construct the whole plan, qualified prototypes, and target residents within `36,864` primitives and then perform one terrain-compatible atomic visibility swap.                                                    | Discard staging, retain only compatible LKG, keep Forest unavailable if none exists, and stop further Track B implementation. |
| `forest.runtime.memory_contract_infeasible`   | The deterministic `production_qhd_policy_mixed_3x` layout records target-process peak RSS greater than `1,551,548,416` bytes. The policy is `production_qhd_gameplay_v1` with `72/160/432m` exits, `18m` hysteresis, and fixed representative camera/resident derivation.                            | Discard staging/retain compatible LKG and stop; do not raise the threshold locally.                                           |
| `forest.runtime.renderer_contract_infeasible` | After at most two conforming implementation fixes, production registration/load/native smoke cannot render the qualified family through Bevy `0.19.0` default wgpu renderer, public `MaterialExtension`, automatic instancing, and shared handles without GPU validation error, device loss, or OOM. | Stop; leave the production Forest disabled rather than introducing another renderer path.                                     |

On any stop, record the code, generation key, plan hash, terrain/family/source
identities, binary and Git revision, platform/backend, full capacity counts,
queue counts, RSS, validation/device result, and the two attempted conforming
fixes in a fail-closed evidence report. Then create a separate Architect
contract-change proposal. It must compare the measured result to every locked
limit, state the user-facing/regression impact, and receive explicit approval
before implementation resumes.

The all-geometry `3x` characterization remains required and records the same
provenance. A result above `1,551,548,416` bytes alone is not a stop and must
not be converted into `forest.runtime.memory_contract_infeasible`. It is still
failing evidence if it exceeds a primitive ceiling, allocates resident-specific
handles, violates bounded queues or reclamation, or encounters GPU validation
error, OOM, or device loss; the latter failures continue to use their existing
capacity or renderer change-control path.

The following are forbidden as silent remedies: chunk-by-chunk or mixed
generation activation, partial staging acceptance, raising the defined/resident/
primitive/RSS caps, unbounded queues, chunk-combined meshes, renderer fork,
direct-wgpu framework, rebaking/replacing Track A artifacts, or a default/
placeholder tree. Before Phase 11 approval, the checked-in default remains
`forest: None`; a stopped Forest must remain fail-open to Level and gameplay
but fail-closed to Forest visibility/collision.

## Normative JSON

The following sole JSON object is part of this document and is machine-readable.
Phase 2 contract tests must extract this `json` block, parse it as JSON, and
assert its schema/version and every locked field before adding planner code.

```json
{
  "schema": "forest-runtime-contract-v1",
  "contract_version": 1,
  "builder_revision": "forest-builder-v1",
  "encoder": {
    "name": "canonical-encoder-v1",
    "hash": "stable-hash-four-lane-fnv1a-v1",
    "integer_endianness": "little",
    "string_length": "u64-little",
    "float": "finite-f32-ieee754-little-negative-zero-normalized"
  },
  "plan": {
    "domain": "forest.plan.v1",
    "schema_version": 1,
    "terrain_scatter_authority": "full_map_snapshot.visual.snapshot_hash",
    "accepted_vegetation_source_hash": {
      "domain": "forest.accepted-vegetation-source.v1",
      "fields": ["selected_profile_id", "utf8(normalized_vegetation_source_v1(catalog))"]
    },
    "field_order": [
      "domain",
      "schema_version",
      "builder_revision",
      "terrain_visual_snapshot_hash",
      "accepted_vegetation_revision",
      "accepted_vegetation_source_hash",
      "defined_cap",
      "chunk_size_m",
      "placement_count",
      "placements"
    ],
    "defined_cap": 8192,
    "chunk_size_m": 64.0,
    "placement_id_bytes": 32,
    "placement_record_field_order": [
      "placement_id",
      "priority",
      "layer_id",
      "species_id",
      "variant_id",
      "lattice_cell_x",
      "lattice_cell_z",
      "slot",
      "position_x_m",
      "position_y_m",
      "position_z_m",
      "yaw_radians",
      "radial_xz_scale",
      "height_scale",
      "base_mesh_tag",
      "chunk_x",
      "chunk_z"
    ],
    "placement_order": ["priority_descending", "placement_id_bytes_ascending"],
    "chunk_assignment": "min(floor((position-origin)/64.0),ceil(extent/64.0)-1)",
    "forbidden_identity_inputs": [
      "camera",
      "quality",
      "frame_budget",
      "worker_partition",
      "scheduling",
      "entity_id",
      "lod",
      "shadow",
      "residency",
      "transition",
      "staging",
      "collider"
    ]
  },
  "capacity": {
    "defined_placements": 8192,
    "logical_residents": 6144,
    "chunk_size_m": 64.0,
    "max_primitives_per_geometry_resident": 2,
    "max_primitives_per_impostor_resident": 1,
    "active_primitives_1x": 12288,
    "transition_primitives_2x": 24576,
    "transition_plus_hidden_staging_primitives_3x": 36864,
    "source_triangle_ceilings": {
      "lod0": 20000,
      "lod1": 6000,
      "lod2": 1500,
      "impostor": 8
    }
  },
  "collision": {
    "source_policy": "ManifestProxyNearField",
    "max_distance_m_exit_ceiling": 28.0,
    "enter_distance_m": 20.0,
    "active_collider_cap": 64,
    "require_gameplay_authority": true,
    "distance_quantization": "round_ties_away_from_zero(distance_m * 1000.0)",
    "overflow_order": ["quantized_distance_mm_ascending", "placement_id_bytes_ascending"],
    "factory": "StaticBlockerColliderParts::cylinder"
  },
  "per_frame_budgets": {
    "plan_candidate_evaluations": 1024,
    "plan_record_appends": 128,
    "residency_primitive_mutations": 64,
    "transition_primitive_mutations": 64,
    "staging_primitive_mutations": 64,
    "reclamation_primitive_mutations": 64,
    "collider_mutations": 8,
    "aggregate_render_primitive_mutations": 256,
    "forest_application_time_target_ms": 4.0
  },
  "lod_policy": {
    "track_a_characterization_distances_m": [40.0, 70.0, 100.0],
    "characterization_only": true,
    "production_policy_status": "locked_phase_7_production_qhd_gameplay_v1",
    "production_policy_name": "production_qhd_gameplay_v1",
    "production_output_resolution_px": [2560, 1440],
    "production_vertical_fov_degrees": 60.0,
    "production_exits_m": [72.0, 160.0, 352.0],
    "production_hysteresis_m": 18.0,
    "production_handoff_duration_ms": 250,
    "production_max_active_transitions": 256,
    "production_max_queued_transitions": 1024,
    "required_phase_7_evidence": [
      "final_camera_fov",
      "resolution",
      "terrain_elevation",
      "motion",
      "ground_edge_backlit_aerial_views",
      "lod2_to_impostor_projected_height_px"
    ]
  },
  "infeasibility_stop_conditions": {
    "max_conforming_fix_cycles": 2,
    "required_capacity_matrix": ["6144_logical_residents", "1x", "2x", "3x"],
    "production_mixed_3x_rss_gate": {
      "layout": "production_qhd_policy_mixed_3x",
      "max_target_process_rss_bytes": 1551548416,
      "lod_policy_name": "production_qhd_gameplay_v1",
      "lod_exits_m": [72.0, 160.0, 352.0],
      "lod_hysteresis_m": 18.0,
      "max_active_transition_pairs": 256,
      "max_queued_transition_pairs": 1024,
      "camera_distance": "terrain_sampled_camera_to_placement_euclidean",
      "resident_target_derivation": "fixed_production_representative_camera_v1",
      "resident_target_camera_position_m": [0.0, 2.0, -30.0],
      "resident_target_count": 6144,
      "resident_selection_order": ["distance_squared_ascending", "placement_id_bytes_ascending"],
      "representation_derivation": "outward_exits_with_locked_hysteresis_transition_probes",
      "round_robin_layout_forbidden": true
    },
    "all_geometry_3x_characterization": {
      "layout": "all_geometry_conservative",
      "required": true,
      "rss_threshold_is_non_blocking": true,
      "observed_target_process_rss_bytes": 1558331392,
      "required_invariants": [
        "primitive_ceilings",
        "shared_handle_accounting",
        "bounded_queues",
        "bounded_reclamation",
        "no_gpu_validation_error",
        "no_oom",
        "no_device_loss"
      ]
    },
    "staging": "complete_hidden_plan_prototypes_and_target_residents_then_one_terrain_compatible_atomic_swap",
    "renderer": "bevy_0_19_default_wgpu_public_material_extension_automatic_instancing_shared_handles_no_gpu_validation_error_device_loss_or_oom",
    "forbidden_silent_remedies": [
      "mixed_generation_activation",
      "partial_staging_acceptance",
      "raise_capacity_or_rss_caps",
      "unbounded_queues",
      "chunk_combined_meshes",
      "renderer_fork",
      "direct_wgpu_framework",
      "track_a_artifact_rebake_or_replacement",
      "default_or_placeholder_tree"
    ]
  },
  "generation": {
    "domain": "forest.generation.v1",
    "schema_version": 1,
    "field_order": [
      "domain",
      "schema_version",
      "builder_revision",
      "runtime_terrain_generation",
      "full_map_snapshot.generation_hash",
      "accepted_vegetation_revision",
      "qualified_family_species_id",
      "qualified_family_fingerprint",
      "validated_family_manifest_sha256",
      "plan_hash"
    ]
  },
  "diagnostic_codes": [
    "forest.plan.input_invalid",
    "forest.plan.terrain_unavailable",
    "forest.plan.terrain_domain_rejected",
    "forest.plan.chunk_size_unsupported",
    "forest.plan.defined_cap_saturated",
    "forest.plan.stale_completion",
    "forest.runtime.family_unavailable",
    "forest.runtime.generation_stale",
    "forest.runtime.terrain_incompatible",
    "forest.runtime.capacity_exceeded",
    "forest.runtime.staging_incomplete",
    "forest.runtime.staging_rejected",
    "forest.runtime.lkg_retained",
    "forest.runtime.reclamation_pending",
    "forest.runtime.staging_contract_infeasible",
    "forest.runtime.memory_contract_infeasible",
    "forest.runtime.renderer_contract_infeasible",
    "forest.collision.proxy_invalid",
    "forest.collision.gameplay_authority_denied",
    "forest.collision.capacity_saturated",
    "forest.collision.budget_deferred",
    "forest.collision.generation_incompatible"
  ]
}
```
