# Reproduce the Linux checks on an ARM64 Mac

Use this lab to run the backend, PostgreSQL restore drill and Fusion contract tests on native Linux ARM64. It needs Docker, Git, Bash, OpenSSL, Python 3.12 and access to the dependency sources at build time. Allow the container 5,000 MiB of RAM and four CPUs. Leave memory for the database, Redis and Docker itself. Run one suite at a time.

The [image](../../scripts/enterprise/linux/Dockerfile) contains tools and dependencies. The [test runner](../../scripts/enterprise/linux/suite.sh) sends it the tracked files at the requested commit. Your local configuration, running services and uncommitted edits stay out. This lab gives a separate result from the hosted x86-64 job and from the deployed service.

## Build the tools

From the repository root, choose a fresh temporary directory. Building may take several minutes. Keep the image on the test machine.

```sh
work=$(mktemp -d /tmp/sc-linux.XXXXXXXX)
curl --proto '=https' --proto-redir '=https' -fsSL --retry 2 --max-filesize 32000000 \
  https://gmsh.info/src/gmsh-4.15.2-source.tgz -o "$work/gmsh.tgz"
python3 scripts/enterprise/linux/prepare.py "$work/build" "$work/gmsh.tgz"
docker build --platform linux/arm64 --tag scalecad-local-qa:arm64 "$work/build"
docker pull postgres:16@sha256:ca0bd484cb98bf4b24eb1010e73fb3fcbd6714d240fbc1a10eea5b7dbecb641d
docker pull redis:7-alpine@sha256:ff02b58f971e7d7d156a1267e283fcbbeee91773b6aa36c49dac28ecfe28eadf
export WORKER_IMAGE=scalecad-local-qa:arm64
```

The [preparation script](../../scripts/enterprise/linux/prepare.py) checks the archive digest before creating a five-file build context. The original production lock stays unchanged. The derived lock adds exactly five [platform wheel hashes](../../scripts/enterprise/linux/arm64-wheels.json). Each entry names the corresponding Python Package Index release, filename and SHA-256 digest. The image installs these dependencies with hash checking, followed by the same separate test requirements as CI. The derived lock digest and the test requirements must still match the archived checkout when the suite runs. Review platform changes before updating the digest.

Two packages differ by platform. This build uses [Gmsh 4.15.2](https://gmsh.info/doc/texinfo/gmsh.html) from source with OpenCASCADE and no graphical viewer. It checks that the kernel can make a solid. The build copies the dependency's original AS1 assembly into the location the wheel normally supplies and checks its hash against [the test fixture](../../backend/tests/cad_fixtures.py). An earlier build omitted this file. The assembly, fastener and bill-of-material tests failed before measuring the part. Leave that failure visible if the file changes.

On ARM64 the geometry engine uses the portable ray implementation instead of Embree. The numerical libraries start with one thread per process. The tests retain the same process, time and memory checks. Debian packages and the test-only installation may evolve, so record the resulting image ID when comparing runs.

## Run from a commit

```sh
revision=$(git rev-parse HEAD)
scripts/enterprise/linux/suite.sh "$work/smoke" "$revision" --smoke
scripts/enterprise/linux/suite.sh "$work/full" "$revision"
```

The runner starts private PostgreSQL 16 and Redis 7 processes inside a network namespace with only loopback access. It streams the Git archive to an unprivileged test container. It applies every migration, reverses the chain, applies it again, dumps the database and restores a separate copy. A restore passes when the dump contains data and both the public tables and the migration marker are present. The smoke run then reads the AS1 assembly and checks the bill of materials. At `27d53a6c` that run found 85 public tables, one migration marker and passed 15 tests.

For a full run, check the exit code, `test.log`, `sha`, `platform` and `passed` in the new folder. The success marker contains `full` only after the backend and Fusion suites succeed under the strict skip policy. A smoke result cannot satisfy this check. The runner stops its containers when it exits. Keep logs private. A restore of this disposable database cannot establish customer recovery time, data residency or deletion.

## Check one disagreement

At `1c750f38` the generated two-hole plate had 2,560 outward triangles on each end in STL and 41,582 per end after STEP import. The second mesh exceeded the portable limit of 5,000 rays per direction. Only the STEP result said the mold check was incomplete.

At `5bc97375` the [geometry check](../../backend/src/analysis/context.py) resolves an outward face analytically when all three vertices lie exactly on the uppermost or lowermost plane. Anything in a recess still needs a trace. If too many faces remain or a ray fails, the answer stays unknown. The [regressions](../../backend/tests/test_undercut_release.py) cover both signs of elevation, obstructed opposing faces and a recess smaller than the ray offset. Three new checks failed on the old code. All 26 selected release, preview and feature-resolution checks passed on both the Mac and the ARM64 lab after the change.

For time and memory measurements use the [paired portable analysis study](portable-analysis.md). Interpret its results only for the recorded hardware, fixture and image.
