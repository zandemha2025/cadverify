# Portable part analysis on Linux ARM64

Use the [offline comparison](../../scripts/enterprise/portable_analysis.py) to check a change to the geometry engine without a customer file. It reads one [synthetic 1 mm wall bushing](../../backend/tests/assets/bushing-1mm-wall.step). The file is 9,310 bytes. Its SHA-256 is `c6c45b989fed0c347f45a7ff03338cf6626325f163e812e5f1f70d8fbf5270fa`.

## What the example checks

| Scope | Observed result | Limit |
| --- | --- | --- |
| E01 · Geometry | The Linux mesh had 202,850 triangles. The largest observed inscribed diameter was 1.00035 mm. | The 1 mm nominal wall comes from the fixture. Sampling cannot establish the wall at every point. |
| E02 · Repeatability | All ten workers produced the same wall map and serialized analysis and pricing response. | Meshes and hashes can differ across toolchains. |
| E03 · Price coverage | The estimate included 21 process scores and 27 price rows across quantities 1, 100 and 10,000. | The rates are assumptions. Matching responses give no independent evidence about supplier prices or physical feasibility. |

The [reach check](../../backend/src/analysis/processes/checks.py) asks whether a facet has an intersection in each of four directions. A single miss rules out that facet. The current implementation tests the remaining directions only for facets that still qualify. It limits the number of rays per call on the portable engine.

The comparison computes all four directions in groups of 64 on the same fixture. The original unbounded call exceeded 8 GiB of resident memory on a separate Mac run. We stopped that run. The table compares only the two completed methods.

## Repeat the comparison

Use a native ARM64 Docker host and Python 3.12. Prepare the [local Linux image](local-linux.md) with the backend dependencies, Gmsh and trimesh's portable ray engine. The script uses no network and never pulls an image.

Set `WORKER_IMAGE` to the local image name or ID. Run the command at the repository root. Choose a revision that contains the bounded reach check.

```sh
proof=$(mktemp -d /tmp/scalecad-portable.XXXXXXXX)
probe_status=0
python3 scripts/enterprise/portable_analysis.py \
  --image "$WORKER_IMAGE" --revision de97b8bf5c21cacfeb54d6bb28dbbb57bce463f9 \
  > "$proof/results.json" || probe_status=$?
printf 'exit %s, report %s\n' "$probe_status" "$proof/results.json"
test "$probe_status" -eq 0
```

The script archives the committed backend and fixture. It runs five alternating pairs of fresh containers, each limited to four CPUs and 4 GiB. OpenBLAS and OpenMP use one thread each. Each worker has 180 seconds to finish. The report records the image ID, source revision, exit codes and individual readings. It includes hashes for the fixture, wall map and full response.

The recorded command and all ten workers exited with status 0. The outputs matched. A control run on an older revision without bounded facet checks exited with status 1 before parsing. A failed worker, missing measurement or changed response stops the comparison without a timing summary.

The [CPU checks](../../backend/tests/test_part_time_bounds.py) and [catalogue test](../../backend/tests/test_catalog_run_e2e.py) apply their own limits.

## Local measurements

The reference environment used Python 3.12.16, Gmsh 4.15.2, NumPy 2.5.3 and trimesh 5.1.0. Each worker used the portable triangle intersector.

The table shows the median followed by the range for five runs of each method. The two CPU columns exclude parsing. Peak resident memory includes imports, parsing, analysis and pricing.

| Method | Analysis CPU seconds | Pricing CPU seconds | Peak resident MiB |
| --- | ---: | ---: | ---: |
| All four directions | 38.70 · 37.52 to 45.41 | 4.58 · 4.49 to 5.41 | 1056.47 · 1056.11 to 1059.27 |
| Stop after a miss | 17.29 · 16.30 to 19.49 | 4.53 · 4.48 to 5.06 | 1058.82 · 1055.91 to 1060.38 |

Analysis used less CPU on this fixture. A separate five-pair run measured median analysis times of 40.57 seconds for all directions and 17.04 seconds for early exit. Pricing time and peak memory ranges overlapped. These results apply to the local example. They provide no deployed latency, capacity, supplier validation or engineering certification.

For the coordinate and import checks, see the [dimensional study](evidence.md#run-a-dimensional-study-without-supplier-files). For a cost breakdown, see [operation coverage](calculation-coverage.md#check-the-setup-assumptions-on-a-part).
