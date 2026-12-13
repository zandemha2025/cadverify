# Assembly and STEP verification

The AS1 test measures parts in their assembled positions. The NIST tests compare individual STEP files with reference solids. Each result below belongs to the revision that produced it.

## AS1 measurements

The [Gmsh fixture](../../backend/tests/cad_fixtures.py) pins the SHA-256 digest of `as1-tu-203.stp`. An earlier Linux image omitted that example. The [image repair and smoke test](local-linux.md#run-from-a-commit) established that the assembly and bill of materials loaded.

The signed browser run at `9184ad48` recorded 18 positioned parts across five designs in `assembly/measurements.json`. All 18 returned results. The [pair search](../../backend/src/services/assembly_analysis_service.py) selected 44 candidates by their bounding boxes. It checked all 44 without reaching the time or pair limit.

| Result | Pairs | Meaning |
| --- | ---: | --- |
| Overlap | 22 | The mesh intersection had positive volume. |
| Contact | 10 | The meshes had no measured overlap. The gap was within the contact threshold. |
| Outside the threshold | 12 | The search checked the pair and reported no contact or overlap. |
| Unresolved | 0 | Every candidate returned a measurement. |

The [earlier performance table](../BIG_FILES.md) groups all 32 reported pairs as contacts. The signed result distinguishes overlaps from contacts. The threshold for AS1 was 0.5275 mm. The search uses the larger of 0.25 mm and 0.2% of the assembly diagonal. This threshold screens nearby surfaces. The drawing controls the allowed clearance.

The [intersection calculation](../../backend/src/services/assembly_interference.py) uses the enclosed volumes of two positioned meshes. In the [crossed ribs test](../../backend/tests/test_assembly_geometry.py), the solids overlap by 1 mm³ even though neither contains a vertex of the other. The old vertex check missed this pair. A threaded joint can also have intentional overlap. Engineers still need to review the mating faces, tolerances, and intended fit.

## Browser evidence

The `9184ad48` run passed its 74 assembly assertions. The [current contract](../../scripts/enterprise/browser_contracts.json) requires at least 75 for `assembly`. Revision `9ad8e43c` added a check that the earlier workspace shows the priced rod’s grade, process verdict, and rate card. The older receipt cannot establish that result.

The separate `basis` exercise requires at least 34 assertions. An earlier run accepted **Steel** during upload but returned aluminum. Revision `aa1dd7f9` changed how the analysis receives that choice. Both journeys need a [signed browser run](../../.cursor/skills/verify-scalecad/features/assembly.md) on the candidate revision. Supplier prices and shop performance require independent records.

## NIST geometry evidence

At parser revision `ecbea05a`, the macOS Arm64 recovery run passed the [12 cases in the reference manifest](../../backend/tests/reference-corpus/manifest.json). Four cases used NIST FTC 06 and FTC 07 in AP203 and AP242. All four returned watertight meshes. FTC 06 AP242 hit the first CPU limit. FTC 07 AP242 raised a mesher exception on its first attempt. Both retries succeeded.

The report recorded zero native exits, unreviewed annotations, and zero qualified estimates. The [reference procedure](evidence.md#e01-and-e02) checks the archive, drawings, geometry, and recovery after each STEP input. The [NIST MTC native SolidWorks assembly](../../scripts/prehuman/real_cad_corpus.py) is a separate rejection test. It expects `UNSUPPORTED_SUFFIX`. These results establish neither native SolidWorks assembly support nor approval of a manufacturing route.
